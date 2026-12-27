// Decides which nodes are visible and where they are if nobody moved them.

import { layoutLayers, NODE_WIDTH } from "./layers.js";

export { NODE_WIDTH };
const COLUMN = 330;
const GAP = 16;
const BLOCK_GAP = 70;

const isEntity = (node) => node.startsWith("entity:");
const automationNode = (uid) => `automation:${uid}`;

/** Commas separate alternatives, all words of an alternative have to be found. */
export function matchesText(query, text) {
  const alternatives = query.toLowerCase().split(",").map((part) => part.split(/\s+/).filter(Boolean)).filter((words) => words.length);
  const haystack = text.toLowerCase();
  return !alternatives.length || alternatives.some((words) => words.every((word) => haystack.includes(word)));
}

/**
 * The nodes to show for the entities that match the filter: each automation
 * that uses one of them, with everything it is wired to. It ends there, or a
 * helper that all automations use would show the whole house.
 */
export function visibleNodes(matching, wires) {
  const visible = new Set(matching);
  const automations = new Set(wires.filter(({ from, to }) => matching.has(from.node) || matching.has(to.node)).map(({ uid }) => uid));
  for (const uid of automations) visible.add(automationNode(uid));
  for (const { uid, from, to } of wires) {
    if (automations.has(uid)) visible.add(from.node).add(to.node);
  }
  return visible;
}

/** The next free place at or below a point. */
export function freePlace(positions, sizeOf, node, x, y) {
  const height = sizeOf(node);
  const near = [...positions].filter(([other, place]) => other !== node && Math.abs(place.x - x) < NODE_WIDTH + 20);
  for (let tries = 0; tries <= near.length; tries++) {
    const hit = near.find(([other, place]) => y < place.y + sizeOf(other) + GAP && place.y < y + height + GAP);
    if (!hit) break;
    y = hit[1].y + sizeOf(hit[0]) + GAP;
  }
  return { x: Math.round(x), y: Math.round(y) };
}

/** Put columns of nodes next to each other, at the first height where all of them are free. */
function placeTogether(columns, y, positions, sizeOf) {
  const stacks = columns.filter(({ nodes }) => nodes.length).map(({ x, nodes }) => ({
    x, nodes, height: nodes.reduce((sum, node) => sum + sizeOf(node) + GAP, -GAP),
  }));
  const taken = [...positions].map(([node, place]) => ({ ...place, height: sizeOf(node) }));
  for (;;) {
    const hit = taken.find((place) => stacks.some(({ x, height }) =>
      Math.abs(place.x - x) < NODE_WIDTH + 20 && y < place.y + place.height + GAP && place.y < y + height + GAP));
    if (!hit) break;
    y = hit.y + hit.height + GAP;
  }
  for (const { x, nodes } of stacks) {
    let top = y;
    for (const node of nodes) {
      positions.set(node, { x, y: top });
      top += sizeOf(node) + GAP;
    }
  }
}

function neighboursOf(wires) {
  const neighbours = new Map();
  for (const { from, to } of wires) {
    for (const [a, b] of [[from.node, to.node], [to.node, from.node]]) {
      if (!neighbours.has(a)) neighbours.set(a, new Set());
      neighbours.get(a).add(b);
    }
  }
  return neighbours;
}

function reachable(nodes, neighbours) {
  const found = new Set(nodes);
  for (const node of found) for (const other of neighbours.get(node) ?? []) found.add(other);
  return found;
}

/** All nodes that are connected with one of these, directly or through others. */
export const connectedNodes = (nodes, wires) => reachable(nodes, neighboursOf(wires));

/** Put nodes without a place beside the nodes they are wired to, automation by automation. */
function placeBeside(members, wires, positions, sizeOf) {
  const rows = new Map(members.filter((node) => !isEntity(node)).map((node) => [node.slice(11), { from: [], own: [node], to: [] }]));
  for (const { uid, from, to } of wires) {
    if (!rows.has(uid)) rows.set(uid, { from: [], own: [], to: [] });
    if (isEntity(from.node)) rows.get(uid).from.push(from.node);
    if (isEntity(to.node)) rows.get(uid).to.push(to.node);
  }
  const waiting = [...rows.values()];
  const isPlaced = (row) => [...row.from, ...row.own, ...row.to].some((node) => positions.has(node));
  while (waiting.length) {
    const [row] = waiting.splice(Math.max(0, waiting.findIndex(isPlaced)), 1);
    const columns = [row.from, row.own, row.to];
    const anchorColumn = [1, 0, 2].find((index) => columns[index].some((node) => positions.has(node)));
    const anchor = positions.get(columns[anchorColumn].find((node) => positions.has(node)));
    placeTogether(columns.map((column, index) => ({
      x: anchor.x + (index - anchorColumn) * COLUMN,
      nodes: [...new Set(column)].filter((node) => !positions.has(node)),
    })), anchor.y, positions, sizeOf);
  }
}

function gridOf(nodes, sizeOf, title) {
  const columns = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(nodes.length / 2))));
  const places = new Map();
  let y = 44;
  for (let start = 0; start < nodes.length; start += columns) {
    const row = nodes.slice(start, start + columns);
    row.forEach((node, index) => places.set(node, { x: index * (NODE_WIDTH + 30), y }));
    y += Math.max(...row.map(sizeOf)) + GAP;
  }
  return { places, title, width: columns * (NODE_WIDTH + 30) - 30, height: y - GAP };
}

/** Put blocks into the free place that is highest, on an area with the shape of a screen. */
function pack(blocks, startY, positions, labels, routes) {
  const area = blocks.reduce((sum, { width, height }) => sum + (width + BLOCK_GAP) * (height + BLOCK_GAP), 0);
  const limit = Math.max(1500, Math.sqrt(area * 1.8), ...blocks.map(({ width }) => width));
  let skyline = [{ x: 0, width: limit + BLOCK_GAP, y: startY }];
  let bottom = startY;
  for (const block of blocks) {
    const width = block.width + BLOCK_GAP;
    let best = null;
    for (const { x } of skyline) {
      if (x + block.width > limit) continue;
      const y = Math.max(...skyline.filter((part) => part.x < x + width && x < part.x + part.width).map((part) => part.y));
      if (!best || y < best.y) best = { x, y };
    }
    const { x, y } = best;
    for (const [node, place] of block.places) positions.set(node, { x: x + place.x, y: y + place.y });
    for (const [id, points] of block.routes ?? []) routes.set(id, moved(points, x, y));
    if (block.title) labels.push({ text: block.title, x, y });
    const end = y + block.height + BLOCK_GAP;
    bottom = Math.max(bottom, end);
    skyline = [
      ...skyline.flatMap((part) => {
        const right = part.x + part.width;
        const rest = [];
        if (part.x < x) rest.push({ ...part, width: Math.min(right, x) - part.x });
        if (right > x + width) rest.push({ ...part, x: Math.max(part.x, x + width), width: right - Math.max(part.x, x + width) });
        return rest;
      }),
      { x, width, y: end },
    ].sort((a, b) => a.x - b.x);
  }
  return bottom;
}

const moved = (points, dx, dy) => points.map(({ x, y }) => ({ x: x + dx, y: y + dy }));

/**
 * How far a group stands from its automatic arrangement. Wires between nodes
 * that nobody moved can then keep their way.
 */
function shiftOf(places, positions) {
  const counts = new Map();
  for (const [node, place] of places) {
    const own = positions.get(node);
    if (!own) continue;
    const key = `${own.x - place.x},${own.y - place.y}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0][0].split(",").map(Number);
}

/**
 * Arrange nodes. Those with a place stay there, nodes that are connected with
 * them are put beside them. All other groups of connected nodes are arranged
 * in layers. Entities without a wire are grouped, for example by area.
 * `routes` has the points of the wires.
 */
export function arrange(nodes, wires, { sizeOf, portOf, groupOf, places = {} }) {
  const shown = new Set(nodes);
  const shownWires = wires.filter(({ from, to }) => shown.has(from.node) && shown.has(to.node));
  const neighbours = neighboursOf(shownWires);
  const done = new Set();
  const blocks = [];
  const loose = new Map();
  for (const node of nodes) {
    if (done.has(node)) continue;
    const group = reachable([node], neighbours);
    for (const member of group) done.add(member);
    if (group.size === 1 && !neighbours.has(node) && isEntity(node)) {
      if (loose.has(groupOf(node))) loose.get(groupOf(node)).push(node);
      else loose.set(groupOf(node), [node]);
      continue;
    }
    const members = nodes.filter((other) => group.has(other));
    const own = shownWires.filter(({ from }) => group.has(from.node));
    blocks.push({ ...layoutLayers(members, own, { sizeOf, portOf }), members, wires: own });
  }
  // Large groups first, small ones fill the space beside them
  const isLarge = ({ members }) => members.length > 12;
  blocks.sort((a, b) => isLarge(b) - isLarge(a) || (isLarge(a) && isLarge(b) ? b.height - a.height : 0));

  // First as if nobody had moved anything, so that moving one node does not change the rest
  const positions = new Map();
  const labels = [];
  const routes = new Map();
  const bottom = pack(blocks, 0, positions, labels, routes);
  pack([...loose].map(([title, members]) => gridOf(members, sizeOf, title)), bottom, positions, labels, routes);

  const placed = nodes.filter((node) => places[node]);
  if (!placed.length) return { positions, labels, routes };

  const fixed = new Map(placed.map((node) => [node, { x: places[node].x, y: places[node].y }]));
  const free = [];
  for (const block of blocks) {
    if (!block.members.some((member) => fixed.has(member))) {
      free.push(block);
      continue;
    }
    const [dx, dy] = shiftOf(block.places, fixed);
    for (const [id, points] of block.routes) routes.set(id, moved(points, dx, dy));
    placeBeside(block.members, block.wires, fixed, sizeOf);
  }
  // Only what is in the way of a moved node has to go somewhere else
  const isFree = (node, { x, y }) => ![...fixed].some(([other, place]) => Math.abs(place.x - x) < NODE_WIDTH + GAP &&
    y < place.y + sizeOf(other) + GAP && place.y < y + sizeOf(node) + GAP);
  const homeless = free.filter(({ members }) => !members.every((node) => isFree(node, positions.get(node))));
  const looseNodes = [...loose.values()].flat().filter((node) => !fixed.has(node));
  const crowded = looseNodes.filter((node) => !isFree(node, positions.get(node)));
  for (const [node, place] of fixed) positions.set(node, place);
  for (const { members } of homeless) for (const node of members) positions.delete(node);
  for (const node of crowded) positions.delete(node);
  const below = Math.max(0, ...[...positions].map(([node, { y }]) => y + sizeOf(node) + BLOCK_GAP));
  const end = pack(homeless, below, positions, labels, routes);
  if (crowded.length) pack([gridOf(crowded, sizeOf, "")], end, positions, labels, routes);
  return { positions, labels, routes };
}
