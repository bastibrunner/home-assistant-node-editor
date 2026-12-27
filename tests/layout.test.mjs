import assert from "node:assert/strict";
import { test } from "node:test";
import { arrange, connectedNodes, matchesText, visibleNodes } from "../custom_components/node_editor/frontend/layout.js";

const wire = (uid, from, to) => ({ uid, from: { node: from }, to: { node: to } });
const flow = (uid, button, light) => [
  wire(uid, `entity:${button}`, `automation:${uid}`), wire(uid, `automation:${uid}`, `entity:${light}`),
];
const HEIGHT = 100;
const options = { sizeOf: () => HEIGHT, groupOf: () => "Flur" };

function assertNoOverlap(positions) {
  const places = [...positions];
  for (const [a, one] of places) {
    for (const [b, two] of places) {
      if (a < b) assert.ok(Math.abs(one.x - two.x) >= 230 || Math.abs(one.y - two.y) >= HEIGHT, `${a} und ${b}`);
    }
  }
}

test("words have to match together, commas separate alternatives", () => {
  assert.ok(matchesText("licht FLUR", "Flur Licht"));
  assert.ok(!matchesText("licht bad", "Flur Licht"));
  assert.ok(matchesText("bad, flur", "Flur Licht"));
  assert.ok(matchesText(" , ", "Flur Licht"));
});

test("one matching entity shows its whole flow, but not the next one", () => {
  const wires = [
    ...flow("1", "event.a", "light.a"), wire("1", "entity:input_boolean.nacht", "automation:1"),
    ...flow("2", "event.b", "light.b"), wire("2", "entity:input_boolean.nacht", "automation:2"),
  ];
  assert.deepEqual([...visibleNodes(new Set(["entity:light.a"]), wires)].sort(), [
    "automation:1", "entity:event.a", "entity:input_boolean.nacht", "entity:light.a",
  ]);
  assert.equal(visibleNodes(new Set(["entity:input_boolean.nacht"]), wires).size, 7);
  assert.deepEqual([...visibleNodes(new Set(["entity:sensor.x"]), wires)], ["entity:sensor.x"]);
});

test("inputs are left of the automation, outputs right, nothing overlaps", () => {
  const wires = [];
  const nodes = new Set();
  for (let i = 0; i < 120; i++) {
    wires.push(...flow(String(i), `event.${i}`, `light.${i % 50}`), wire(String(i), "entity:input_boolean.nacht", `automation:${i}`));
  }
  for (const { from, to } of wires) nodes.add(from.node).add(to.node);
  for (let i = 0; i < 300; i++) nodes.add(`entity:sensor.${i}`);
  const { positions, labels } = arrange([...nodes], wires, options);
  assert.equal(positions.size, nodes.size);
  assertNoOverlap(positions);
  assert.ok(positions.get("entity:event.7").x < positions.get("automation:7").x);
  assert.ok(positions.get("automation:7").x < positions.get("entity:light.7").x);
  assert.deepEqual(labels.map(({ text }) => text), ["Flur"]);
});

test("moved nodes keep their place and the rest of their flow comes to them", () => {
  const wires = flow("1", "event.a", "light.a");
  const nodes = ["entity:event.a", "automation:1", "entity:light.a", "entity:sensor.x"];
  const { positions } = arrange(nodes, wires, { ...options, places: { "automation:1": { x: 5000, y: 700 } } });
  assert.deepEqual(positions.get("automation:1"), { x: 5000, y: 700 });
  assert.deepEqual(positions.get("entity:event.a"), { x: 4670, y: 700 });
  assert.deepEqual(positions.get("entity:light.a"), { x: 5330, y: 700 });
  assertNoOverlap(positions);
});

test("direct wires need no automation node", () => {
  const { positions } = arrange(["entity:switch.a", "entity:light.a"], [wire("1", "entity:switch.a", "entity:light.a")], options);
  assert.equal(positions.size, 2);
  assert.ok(positions.get("entity:switch.a").x < positions.get("entity:light.a").x);
});

test("a new flow next to placed ones stays in one row", () => {
  const night = (uid) => wire(uid, "entity:input_boolean.nacht", `automation:${uid}`);
  const old = [...flow("1", "event.a", "light.a"), night("1")];
  const nodes = [...connectedNodes(["automation:1"], old)];
  const { positions: places } = arrange(nodes, old, options);
  const wires = [...old, ...flow("2", "event.b", "light.b"), night("2"), ...flow("3", "event.c", "light.c"), night("3")];
  const { positions } = arrange([...connectedNodes(["automation:1"], wires)], wires, { ...options, places: Object.fromEntries(places) });
  assertNoOverlap(positions);
  for (const [node, place] of places) assert.deepEqual(positions.get(node), place);
  for (const [uid, name] of [["2", "b"], ["3", "c"]]) {
    const { y } = positions.get(`automation:${uid}`);
    assert.equal(positions.get(`entity:event.${name}`).y, y);
    assert.equal(positions.get(`entity:light.${name}`).y, y);
  }
});

test("connected nodes are found through shared entities and direct wires", () => {
  const wires = [...flow("1", "event.a", "light.a"), wire("2", "entity:light.a", "entity:light.b"), ...flow("3", "event.c", "light.c")];
  const found = [...connectedNodes(["entity:event.a"], wires)].filter((node) => node.startsWith("entity:"));
  assert.deepEqual(found.sort(), ["entity:event.a", "entity:light.a", "entity:light.b"]);
});
