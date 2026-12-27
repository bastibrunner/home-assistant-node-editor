import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addEntity, buildDirect, directAction, fits, kindOf, matchPorts, missingInputs, outputChannels, parseDirect,
  removeEntity, wiredEntities, wiresOf, withInput,
} from "../custom_components/node_editor/frontend/model.js";

const buttons = {
  key: "buttons", name: "Taster", required: true, output: false,
  selector: { entity: { multiple: true, filter: [{ integration: "wago750", domain: ["event"] }] } },
};
const light = { key: "light", name: "Licht", required: true, output: true, selector: { entity: { filter: [{ domain: ["light"] }] } } };
const area = { key: "where", name: "Wo", required: false, output: true, selector: { target: {} } };
const step = { key: "step", name: "Schritt", required: false, default: 5, output: false, selector: { number: {} } };
const blueprints = { "b.yaml": { name: "B", inputs: [buttons, light, area, step] } };
const empty = { alias: "A", use_blueprint: { path: "b.yaml", input: { step: 7 } } };

test("an input for several entities collects them, one for a single entity replaces it", () => {
  let config = addEntity(buttons, empty, "event.a");
  config = addEntity(buttons, config, "event.b");
  config = addEntity(light, config, "light.a");
  config = addEntity(light, config, "light.b");
  assert.deepEqual(config.use_blueprint.input, { step: 7, buttons: ["event.a", "event.b"], light: "light.b" });
  assert.deepEqual(empty.use_blueprint.input, { step: 7 });
  config = removeEntity(light, removeEntity(buttons, config, "event.a"), "light.b");
  assert.deepEqual(config.use_blueprint.input, { step: 7, buttons: ["event.b"] });
  assert.deepEqual(missingInputs(blueprints["b.yaml"], config).map(({ key }) => key), ["light"]);
});

test("the other parts of a target are kept", () => {
  let config = withInput(empty, "where", { area_id: "flur" });
  config = addEntity(area, config, "light.a");
  assert.deepEqual(config.use_blueprint.input.where, { area_id: "flur", entity_id: ["light.a"] });
  config = removeEntity(area, config, "light.a");
  assert.deepEqual(config.use_blueprint.input.where, { area_id: "flur" });
});

test("templates and empty defaults are no wires", () => {
  assert.deepEqual(wiredEntities(light, withInput(empty, "light", "{{ x }}")), []);
  assert.deepEqual(wiredEntities({ ...light, default: [] }, empty), []);
});

test("filters", () => {
  assert.ok(fits(buttons, { entity_id: "event.a", platform: "wago750" }));
  assert.ok(!fits(buttons, { entity_id: "event.a", platform: "hue" }));
  assert.ok(!fits(light, { entity_id: "switch.a" }));
  assert.ok(!fits(step, { entity_id: "switch.a" }));
  const old = { selector: { entity: { domain: "sensor", device_class: "power" } } };
  assert.ok(fits(old, { entity_id: "sensor.a", attributes: { device_class: "power" } }));
  assert.ok(!fits(old, { entity_id: "sensor.a", attributes: {} }));
});

test("direct automations survive building and reading", () => {
  for (const channel of ["event:pressed", "to:on", "finished", "changed"]) {
    const config = buildDirect("event.a", channel, [directAction("light.a", "toggle"), directAction("cover.b", "open_cover")], "X");
    const direct = parseDirect(JSON.parse(JSON.stringify({ id: "1", ...config })));
    assert.equal(direct.channel, channel);
    assert.deepEqual(direct.wires.map((wire) => [wire.entity, wire.channel]), [["light.a", "toggle"], ["cover.b", "open_cover"]]);
  }
});

test("nothing is hidden: automations with more than wires are not shown as wires", () => {
  const config = buildDirect("switch.a", "to:on", [directAction("light.a", "turn_on")], "X");
  const others = [
    { ...config, variables: { a: 1 } },
    { ...config, conditions: [{ condition: "sun", after: "sunset" }] },
    { ...config, triggers: [{ ...config.triggers[0], for: "00:01:00" }] },
    { ...config, actions: [...config.actions, { delay: 5 }] },
    { ...config, actions: [{ ...config.actions[0], enabled: false }] },
    { alias: "leer" },
  ];
  for (const other of others) assert.equal(kindOf(other, {}), "other");
  assert.equal(parseDirect({ ...config, actions: [{ ...config.actions[0], data: { brightness_pct: 5 } }] }).wires[0].data.brightness_pct, 5);
});

test("wires point from the button through the blueprint to the light", () => {
  const config = addEntity(light, addEntity(buttons, empty, "event.a"), "light.a");
  const wires = wiresOf({ uid: "1", config }, blueprints).map(({ from, to }) => [from.node, from.name, to.node, to.name]);
  assert.deepEqual(wires, [
    ["entity:event.a", "entity", "automation:1", "in:buttons"],
    ["automation:1", "in:light", "entity:light.a", "entity"],
  ]);
  const other = wiresOf({ uid: "1", config, reads: ["sun.sun"], controls: ["light.a"] }, {});
  assert.deepEqual(other.map(({ from, to, shownOnly }) => [from.node, to.node, shownOnly]), [
    ["entity:sun.sun", "automation:1", true], ["automation:1", "entity:light.a", true],
  ]);
});

test("only matching ports connect, in either direction", () => {
  const lookup = {
    inputOf: ({ name }) => blueprints["b.yaml"].inputs.find(({ key }) => `in:${key}` === name),
    entity: (entity_id) => ({ entity_id, platform: "wago750" }),
  };
  const port = (node, side, name) => ({ node, side, name });
  const button = port("entity:event.a", "out", "entity");
  const input = port("automation:1", "in", "in:buttons");
  assert.deepEqual(matchPorts(input, button, lookup), { from: button, to: input });
  assert.ok(matchPorts(port("entity:light.a", "out", "entity"), input, lookup).reason);
  assert.ok(matchPorts(port("entity:event.a", "out", "ch:event:pressed"), input, lookup).reason);
  assert.ok(matchPorts(button, port("entity:light.a", "in", "entity"), lookup).expand);
  assert.ok(matchPorts(port("automation:1", "out", "in:light"), port("automation:2", "in", "in:buttons"), lookup).reason);
  assert.match(matchPorts(button, port("automation:1", "in", "reads"), lookup).reason, /eigene Schritte/);
  const channels = [port("entity:event.a", "out", "ch:event:pressed"), port("entity:light.a", "in", "ch:toggle")];
  assert.deepEqual(matchPorts(...channels, lookup), { from: channels[0], to: channels[1] });
});

test("an event entity has one output for each of its events", () => {
  assert.deepEqual(outputChannels("event.a", { event_types: ["pressed", "wild"] }), [
    { name: "event:pressed", label: "Kurz gedrückt" }, { name: "event:wild", label: "wild" },
  ]);
});
