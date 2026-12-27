import assert from "node:assert/strict";
import { test } from "node:test";
import { pathOf, simpleRoute } from "../custom_components/node_editor/frontend/layers.js";
import { arrange, connectedNodes, matchesText, visibleNodes } from "../custom_components/node_editor/frontend/layout.js";
import { exampleHouse, measure, nodesOf, portOf, sizeOf } from "./example_house.mjs";

const wire = (uid, from, to, [fromName, toName] = ["entity", "entity"]) => ({
  id: `${uid}|${from}|${to}`, uid, from: { node: from, side: "out", name: fromName }, to: { node: to, side: "in", name: toName },
});
const flow = (uid, button, light) => [
  wire(uid, `entity:${button}`, `automation:${uid}`, ["entity", "buttons"]),
  wire(uid, `automation:${uid}`, `entity:${light}`, ["light", "entity"]),
];
const options = { sizeOf, portOf, groupOf: () => "Flur" };
const run = (wires, places, nodes = nodesOf(wires)) => arrange(nodes, wires, { ...options, places });

function assertReadable(result, wires) {
  const { overlaps, throughNodes, shared } = measure(result, wires);
  assert.deepEqual({ overlaps, throughNodes, shared }, { overlaps: 0, throughNodes: 0, shared: 0 });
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

test("a whole house is readable", () => {
  const wires = exampleHouse();
  const result = run(wires);
  assert.equal(result.positions.size, nodesOf(wires).length);
  assertReadable(result, wires);
  const { crossings, straight } = measure(result, wires);
  assert.ok(crossings <= 60, `${crossings} Kreuzungen`);
  assert.ok(straight >= 30, `${straight} gerade Linien`);
  assert.deepEqual(run(wires), result, "same result every time");
});

test("signals run from left to right, a single flow is straight", () => {
  const wires = flow("1", "event.a", "light.a");
  const { positions, routes } = run(wires);
  const [button, automation, light] = ["entity:event.a", "automation:1", "entity:light.a"].map((node) => positions.get(node));
  assert.ok(button.x < automation.x && automation.x < light.x);
  for (const points of routes.values()) assert.equal(new Set(points.map(({ y }) => y)).size, 1);
});

test("an entity stands beside its own button, not beside the automation for all", () => {
  const covers = Array.from({ length: 8 }, (_, i) => i);
  const wires = [
    ...covers.flatMap((i) => flow(String(i), `event.${i}`, `cover.${i}`)),
    ...covers.map((i) => wire("alle", "automation:alle", `entity:cover.${i}`, ["controls", "entity"])),
  ];
  const result = run(wires);
  assertReadable(result, wires);
  const straight = covers.filter((i) => new Set(result.routes.get(`${i}|automation:${i}|entity:cover.${i}`).map(({ y }) => y)).size === 1);
  assert.ok(straight.length >= 7, `${straight.length} gerade`);
});

test("circles are led around the nodes", () => {
  const wires = [
    wire("1", "entity:timer.a", "automation:1", ["entity", "reads"]),
    wire("1", "automation:1", "entity:timer.a", ["controls", "entity"]),
    wire("2", "entity:light.a", "entity:light.b"), wire("3", "entity:light.b", "entity:light.a"),
    wire("4", "entity:light.a", "entity:light.a"),
  ];
  const result = run(wires);
  assert.equal(result.routes.size, 5);
  assertReadable(result, wires);
});

test("random connections never overlap nodes or run through them", () => {
  let seed = 7;
  const random = (max) => (seed = (seed * 16807) % 2147483647) % max;
  for (let round = 0; round < 60; round++) {
    const entities = Array.from({ length: 3 + random(12) }, (_, i) => `x.${i}`);
    const wires = new Map();
    for (let uid = 0; uid < 1 + random(8); uid++) {
      for (let i = random(4); i >= 0; i--) {
        const input = wire(`${uid}`, `entity:${entities[random(entities.length)]}`, `automation:${uid}`, ["entity", "buttons"]);
        const output = wire(`${uid}`, `automation:${uid}`, `entity:${entities[random(entities.length)]}`, ["light", "entity"]);
        wires.set(input.id, input).set(output.id, output);
      }
    }
    const { overlaps, throughNodes } = measure(run([...wires.values()]), [...wires.values()]);
    assert.deepEqual({ round, overlaps, throughNodes }, { round, overlaps: 0, throughNodes: 0 });
  }
});

test("moving one node leaves everything else and its wires alone", () => {
  const wires = exampleHouse();
  const before = run(wires);
  const group = connectedNodes(["automation:licht_10"], wires);
  const places = Object.fromEntries([...group].map((node) => [node, before.positions.get(node)]));
  places["automation:licht_10"] = { x: before.positions.get("automation:licht_10").x, y: before.positions.get("automation:licht_10").y + 12 };
  const after = run(wires, places);
  for (const [node, place] of before.positions) {
    if (node !== "automation:licht_10") assert.deepEqual(after.positions.get(node), place, node);
  }
  assert.deepEqual(after.positions.get("automation:licht_10"), places["automation:licht_10"]);
  assert.deepEqual(after.routes, before.routes);
});

test("what is in the way of a moved node goes somewhere else", () => {
  const wires = [...flow("1", "event.a", "light.a"), ...flow("2", "event.b", "light.b")];
  const nodes = [...nodesOf(wires), "entity:sensor.x"];
  const before = run(wires, {}, nodes);
  const places = { "automation:1": before.positions.get("automation:2"), "entity:light.a": before.positions.get("entity:sensor.x") };
  const { positions } = run(wires, places, nodes);
  assert.equal(positions.size, nodes.length);
  assert.deepEqual(positions.get("automation:1"), places["automation:1"]);
  const boxes = [...positions];
  boxes.forEach(([a, one], i) => boxes.slice(i + 1).forEach(([b, two]) => {
    assert.ok(Math.abs(one.x - two.x) >= 230 || one.y + sizeOf(a) <= two.y || two.y + sizeOf(b) <= one.y, `${a} und ${b}`);
  }));
});

test("a new flow beside placed ones stays in one row", () => {
  const night = (uid) => wire(uid, "entity:input_boolean.nacht", `automation:${uid}`, ["entity", "reads"]);
  const old = [...flow("1", "event.a", "light.a"), night("1")];
  const places = Object.fromEntries(run(old).positions);
  const wires = [...old, ...flow("2", "event.b", "light.b"), night("2"), ...flow("3", "event.c", "light.c"), night("3")];
  const { positions } = run(wires, places);
  for (const [node, place] of Object.entries(places)) assert.deepEqual(positions.get(node), place);
  for (const [uid, name] of [["2", "b"], ["3", "c"]]) {
    const { y } = positions.get(`automation:${uid}`);
    assert.equal(positions.get(`entity:event.${name}`).y, y);
    assert.equal(positions.get(`entity:light.${name}`).y, y);
  }
});

test("entities without wires are grouped", () => {
  const nodes = ["entity:sensor.a", "entity:light.a", "entity:sensor.b"];
  const { positions, labels } = arrange(nodes, [], { ...options, groupOf: (node) => (node.includes("sensor") ? "Bad" : "Flur") });
  assert.equal(positions.size, 3);
  assert.deepEqual(labels.map(({ text }) => text), ["Bad", "Flur"]);
});

test("a moved wire avoids nodes", () => {
  const box = { x: 100, y: -40, height: 80 };
  const points = simpleRoute({ x: 0, y: 0 }, { x: 600, y: 200 }, [box]);
  assert.ok(points[1].x < box.x);
  assert.equal(simpleRoute({ x: 0, y: 0 }, { x: -300, y: 0 }).length, 6);
});

test("paths have round corners and no needless points", () => {
  assert.equal(pathOf([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 0 }, { x: 90, y: 0 }]), "M0,0 L90,0");
  assert.equal(pathOf([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 60 }]), "M0,0 L40,0 Q50,0 50,10 L50,60");
});

test("connected nodes are found through shared entities and direct wires", () => {
  const wires = [...flow("1", "event.a", "light.a"), wire("2", "entity:light.a", "entity:light.b"), ...flow("3", "event.c", "light.c")];
  const found = [...connectedNodes(["entity:event.a"], wires)].filter((node) => node.startsWith("entity:"));
  assert.deepEqual(found.sort(), ["entity:event.a", "entity:light.a", "entity:light.b"]);
});
