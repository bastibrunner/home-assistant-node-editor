// Decides which nodes are visible and where they are if nobody moved them.

export const NODE_WIDTH = 230;
const COLUMN = 330;
const GAP = 16;
const BLOCK_GAP = 70;
const MAX_BLOCK_HEIGHT = 1500;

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

/** All nodes that are connected with one of these, directly or through others. */
export function connectedNodes(nodes, wires) {
  const neighbours = new Map();
  for (const { uid, from, to } of wires) {
    for (const [a, b] of [[from.node, automationNode(uid)], [to.node, automationNode(uid)]]) {
      if (!neighbours.has(a)) neighbours.set(a, new Set());
      if (!neighbours.has(b)) neighbours.set(b, new Set());
      neighbours.get(a).add(b);
      neighbours.get(b).add(a);
    }
  }
  const found = new Set(nodes);
  for (const node of found) for (const other of neighbours.get(node) ?? []) found.add(other);
  return found;
}

/** Put the entities next to their automations: what it reads left, what it controls right. */
function blockOf(rows, sizeOf) {
  const places = new Map();
  let left = 0;
  let top = 0;
  let width = 0;
  let height = 0;
  for (const row of rows) {
    const columns = [row.from, row.own, row.to].map((nodes) => nodes.filter((node) => !places.has(node)));
    if (!columns.flat().length) continue;
    if (top > MAX_BLOCK_HEIGHT) {
      left = width + COLUMN - NODE_WIDTH;
      top = 0;
    }
    let bottom = top;
    columns.forEach((nodes, index) => {
      let y = top;
      for (const node of nodes) {
        if (places.has(node)) continue;
        const x = left + index * COLUMN;
        places.set(node, { x, y });
        width = Math.max(width, x + NODE_WIDTH);
        y += sizeOf(node) + GAP;
      }
      bottom = Math.max(bottom, y);
    });
    top = bottom + GAP;
    height = Math.max(height, bottom - GAP);
  }
  return { places, width, height };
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

/** Put blocks next to each other and start a new row when it is full. */
function pack(blocks, startY, positions, labels) {
  const area = blocks.reduce((sum, { width, height }) => sum + (width + BLOCK_GAP) * (height + BLOCK_GAP), 0);
  const limit = Math.max(1500, Math.sqrt(area * 1.8));
  let x = 0;
  let y = startY;
  let rowHeight = 0;
  for (const { places, width, height, title } of blocks) {
    if (x && x + width > limit) {
      x = 0;
      y += rowHeight + BLOCK_GAP;
      rowHeight = 0;
    }
    for (const [node, place] of places) positions.set(node, { x: x + place.x, y: y + place.y });
    if (title) labels.push({ text: title, x, y });
    x += width + BLOCK_GAP;
    rowHeight = Math.max(rowHeight, height);
  }
  return y + rowHeight + BLOCK_GAP;
}

/**
 * Arrange nodes. Those with a place stay there, the others are put near the
 * automation they belong to, or with it into a free area. Entities without a
 * wire are grouped, for example by area.
 */
export function arrange(nodes, wires, { sizeOf, groupOf, places = {} }) {
  const positions = new Map();
  const labels = [];
  for (const node of nodes) if (places[node]) positions.set(node, { x: places[node].x, y: places[node].y });

  const rows = new Map();
  for (const node of nodes) {
    if (!isEntity(node)) rows.set(node.slice(11), { from: [], own: [node], to: [] });
  }
  const shown = new Set(nodes);
  for (const { uid, from, to } of wires) {
    if (!shown.has(from.node) && !shown.has(to.node)) continue;
    if (!rows.has(uid)) rows.set(uid, { from: [], own: [], to: [] });
    const row = rows.get(uid);
    if (isEntity(from.node) && shown.has(from.node)) row.from.push(from.node);
    if (isEntity(to.node) && shown.has(to.node)) row.to.push(to.node);
  }

  // Automations that share an entity belong together
  const groups = new Map();
  const groupByNode = new Map();
  for (const [uid, row] of rows) {
    const members = [...row.from, ...row.own, ...row.to];
    const joined = new Set(members.map((node) => groupByNode.get(node)).filter(Boolean));
    const group = [...joined][0] ?? { rows: [] };
    for (const other of joined) {
      if (other === group) continue;
      group.rows.push(...other.rows);
      groups.delete(other);
      for (const [node, owner] of groupByNode) if (owner === other) groupByNode.set(node, group);
    }
    group.rows.push(row);
    groups.set(group, uid);
    for (const node of members) groupByNode.set(node, group);
  }

  const blocks = [];
  for (const group of groups.keys()) {
    const isPlaced = (row) => [...row.from, ...row.own, ...row.to].some((node) => positions.has(node));
    const waiting = [...group.rows];
    if (!waiting.some(isPlaced)) {
      blocks.push(blockOf(waiting, sizeOf));
      continue;
    }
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

  const loose = new Map();
  for (const node of nodes) {
    if (positions.has(node) || groupByNode.has(node)) continue;
    const title = groupOf(node);
    if (!loose.has(title)) loose.set(title, []);
    loose.get(title).push(node);
  }
  let y = 0;
  for (const [node, place] of positions) y = Math.max(y, place.y + sizeOf(node) + BLOCK_GAP);
  y = pack(blocks, y, positions, labels);
  pack([...loose].map(([title, members]) => gridOf(members, sizeOf, title)), y, positions, labels);
  return { positions, labels };
}
