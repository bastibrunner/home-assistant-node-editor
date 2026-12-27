// Wires with the structure of a real house: many small flows, automations that
// control all shutters or a whole floor, and helpers that are read and written.

export function exampleHouse() {
  const wires = [];
  const add = (uid, inputs, outputs) => {
    for (const [name, entities] of Object.entries(inputs)) {
      for (const entity of entities) {
        wires.push({
          id: `${uid}|${name}|${entity}`, uid,
          from: { node: `entity:${entity}`, side: "out", name: "entity" }, to: { node: `automation:${uid}`, side: "in", name },
        });
      }
    }
    for (const [name, entities] of Object.entries(outputs)) {
      for (const entity of entities) {
        wires.push({
          id: `${uid}|${name}|${entity}`, uid,
          from: { node: `automation:${uid}`, side: "out", name }, to: { node: `entity:${entity}`, side: "in", name: "entity" },
        });
      }
    }
  };
  const buttons = (name, count) => Array.from({ length: count }, (_, index) => `event.${name}_${index}`);

  for (let i = 0; i < 21; i++) {
    add(`licht_${i}`, { buttons: buttons(`licht_${i}`, 1 + (i * 7) % 4) }, { light: [`light.l${i}`], memory: [`input_boolean.merker_${i}`] });
  }
  for (let i = 0; i < 14; i++) {
    add(`keller_${i}`, { buttons: buttons(`keller_${i}`, 1 + i % 2) }, { light: [`light.k${i - (i % 7 === 6)}`], timer: [`timer.k${i - (i % 7 === 6)}`] });
  }
  add("aussen", { sensors: [0, 1, 2, 3].map((i) => `binary_sensor.aussen_${i}`) }, { light: ["light.k3"], timer: ["timer.k3"] });
  const covers = Array.from({ length: 11 }, (_, i) => `cover.r${i}`);
  for (let i = 0; i < 9; i++) {
    add(`rollo_${i}`, { buttons: buttons(`rollo_${i}`, 1 + (i === 4)) }, { shutters: i ? [covers[i + 1]] : covers.slice(0, 2) });
  }
  const night = "input_boolean.nachtmodus";
  const alarm = "input_boolean.alarm";
  const motion = ["binary_sensor.durchgang", "binary_sensor.flur", "binary_sensor.bad"];
  const doors = ["binary_sensor.tuer_a", "binary_sensor.tuer_b", "binary_sensor.tuer_c"];
  add("alle_runter", { reads: [night] }, { controls: covers.slice(0, 10) });
  add("alle_rauf", { reads: ["sun.sun"] }, { controls: covers.slice(0, 10) });
  add("schlafraeume_runter", {}, { controls: covers.slice(0, 5) });
  add("zimmer_rauf", {}, { controls: covers.slice(0, 2) });
  add("daemmerung", { reads: ["sun.sun"] }, { controls: covers.slice(6, 10) });
  add("schlaftrakt_aus", {}, { controls: [0, 1, 2, 3, 4, 5, 6].map((i) => `light.l${i}`) });
  add("nacht_ein", { reads: [night, alarm, ...motion] }, { controls: [night] });
  add("nacht_aus", { reads: [night, ...motion] }, { controls: [night] });
  add("nacht_wirkung", { reads: [night] }, {});
  add("absenkung", { reads: [night, "input_boolean.absenkung"] }, { controls: ["input_boolean.absenkung"] });
  add("tuer_offen", { reads: [alarm, night, ...doors] }, {});
  add("bewegung", { reads: [alarm, motion[0]] }, {});
  add("simulation", { reads: [alarm, "sun.sun"] }, {});
  add("simulation_aus", { reads: [alarm] }, {});
  add("tuer_wc", { reads: ["binary_sensor.wc", "timer.k5"] }, { controls: ["light.k5", "timer.k5"] });
  return wires;
}

const isEntity = (node) => node.startsWith("entity:");
const PORTS = ["buttons", "sensors", "reads", "light", "shutters", "controls", "memory", "timer"];

export const sizeOf = (node) => (isEntity(node) ? 82 : 158);
export const portOf = ({ node, name }) => (isEntity(node) ? 24 : 66 + 26 * (PORTS.indexOf(name) < 3 ? 0 : PORTS.indexOf(name) < 6 ? 1 : 2));

export function nodesOf(wires) {
  return [...new Set(wires.flatMap(({ from, to }) => [from.node, to.node]))].sort();
}

const segments = (points) => points.slice(1).map((point, index) => [points[index], point]);

/** Numbers that tell how readable an arrangement is. */
export function measure({ positions, routes }, wires) {
  const boxes = [...positions].map(([node, { x, y }]) => ({ node, x, y, right: x + 230, bottom: y + sizeOf(node) }));
  let overlaps = 0;
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
    if (a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom) overlaps++;
  }));
  let throughNodes = 0;
  let length = 0;
  let straight = 0;
  const lines = [];
  for (const wire of wires) {
    const parts = segments(routes.get(wire.id));
    if (new Set(routes.get(wire.id).map(({ y }) => y)).size === 1) straight++;
    for (const [a, b] of parts) {
      length += Math.hypot(b.x - a.x, b.y - a.y);
      const [left, right, top, bottom] = [Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y)];
      if (boxes.some((box) => left < box.right - 1 && right > box.x + 1 && top < box.bottom - 1 && bottom > box.y + 1)) throughNodes++;
      lines.push({ wire, a, b, left, right, top, bottom });
    }
  }
  const crossings = new Set();
  let shared = 0;
  lines.forEach((one, i) => lines.slice(i + 1).forEach((two) => {
    const related = ["from", "to"].some((end) => one.wire[end].node === two.wire[end].node && one.wire[end].name === two.wire[end].name);
    if (one.wire === two.wire || related) return;
    const [h, v] = one.top === one.bottom ? [one, two] : [two, one];
    if (h.top === h.bottom && v.left === v.right && v.top !== v.bottom) {
      if (h.left < v.left && v.left < h.right && v.top < h.top && h.top < v.bottom) crossings.add(`${v.left},${h.top}`);
    } else if (one.top === one.bottom && two.top === two.bottom && one.top === two.top) {
      if (Math.min(one.right, two.right) - Math.max(one.left, two.left) > 1) shared++;
    } else if (one.left === one.right && two.left === two.right && one.left === two.left) {
      if (Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 1) shared++;
    }
  }));
  return { overlaps, throughNodes, crossings: crossings.size, shared, straight, wires: wires.length, length: Math.round(length) };
}
