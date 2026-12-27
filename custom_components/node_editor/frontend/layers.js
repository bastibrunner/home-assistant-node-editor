/**
 * Layered layout for a group of connected nodes, as described by Sugiyama and
 * used by yEd ("hierarchical"): signals run from left to right.
 *
 * 1. Wires that would close a circle are led back below the nodes.
 * 2. Every node gets a layer (column), wires get as short as possible.
 * 3. The nodes of a layer are ordered so that few wires cross.
 * 4. Heights are chosen so that many wires are straight.
 * 5. Wires run at right angles in the gaps between the layers. Wires of the
 *    same port share a line that branches.
 */

export const NODE_WIDTH = 230;
const NODE_GAP = 26;
const LINE_GAP = 14;
const TRACK = 14;
const MARGIN = 34;
const MIN_GAP = 90;
const SWEEPS = 16;

const isEntity = (node) => node.startsWith("entity:");
const portKey = ({ node, side, name }) => `${node}|${side}|${name}`;
const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** The value that has as much weight above as below. `pairs` are [value, weight]. */
function median(pairs) {
  const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
  const half = sorted.reduce((sum, [, weight]) => sum + weight, 0) / 2;
  let sum = 0;
  for (let i = 0; i < sorted.length; i++) {
    sum += sorted[i][1];
    if (Math.abs(sum - half) < 1e-9) return (sorted[i][0] + sorted[i + 1][0]) / 2;
    if (sum > half) return sorted[i][0];
  }
  return sorted[sorted.length - 1][0];
}

/**
 * How strongly a wire pulls its ends together. A light belongs beside its own
 * button, not beside the automation that switches off the whole floor.
 */
function weigh(links) {
  const degree = new Map();
  for (const { a, b } of links) {
    degree.set(`${a}>`, (degree.get(`${a}>`) ?? 0) + 1);
    degree.set(`>${b}`, (degree.get(`>${b}`) ?? 0) + 1);
  }
  for (const link of links) link.weight = 1 / (degree.get(`${link.a}>`) * degree.get(`>${link.b}`));
}

function push(map, key, value) {
  if (map.has(key)) map.get(key).push(value);
  else map.set(key, [value]);
}

// ------------------------------------------------------------ 1. and 2. layers

/** Edges without those that close a circle. Reading a helper gives way to controlling it. */
function withoutCircles(nodes, edges) {
  const pairs = new Set(edges.map(([a, b]) => `${a}>${b}`));
  const dropped = new Set();
  for (const [a, b] of edges) {
    const back = `${b}>${a}`;
    if (a === b || (pairs.has(back) && !dropped.has(back) && (isEntity(a) || !isEntity(b)))) dropped.add(`${a}>${b}`);
  }
  const next = new Map(nodes.map((node) => [node, []]));
  const incoming = new Set();
  for (const [a, b] of edges) {
    if (dropped.has(`${a}>${b}`)) continue;
    next.get(a).push(b);
    incoming.add(b);
  }
  const state = new Map();
  const starts = [...nodes].sort((a, b) => incoming.has(a) - incoming.has(b));
  for (const start of starts) {
    if (state.has(start)) continue;
    state.set(start, "open");
    const stack = [[start, 0]];
    while (stack.length) {
      const top = stack[stack.length - 1];
      const other = next.get(top[0])[top[1]++];
      if (other === undefined) {
        state.set(top[0], "done");
        stack.pop();
      } else if (state.get(other) === "open") {
        dropped.add(`${top[0]}>${other}`);
      } else if (!state.has(other)) {
        state.set(other, "open");
        stack.push([other, 0]);
      }
    }
  }
  return edges.filter(([a, b]) => !dropped.has(`${a}>${b}`));
}

function layersOf(nodes, edges) {
  const before = new Map(nodes.map((node) => [node, []]));
  const after = new Map(nodes.map((node) => [node, []]));
  for (const [a, b] of edges) {
    after.get(a).push(b);
    before.get(b).push(a);
  }
  const layer = new Map(nodes.map((node) => [node, 0]));
  for (let changed = true; changed;) {
    changed = false;
    for (const [a, b] of edges) {
      if (layer.get(b) > layer.get(a)) continue;
      layer.set(b, layer.get(a) + 1);
      changed = true;
    }
  }
  // Move nodes towards the side with more wires. Entities that only belong to
  // one node come along with it, so they do not hold it back.
  for (let pass = 0, changed = true; changed && pass < 30; pass++) {
    changed = false;
    for (const node of nodes) {
      const ins = before.get(node);
      const outs = after.get(node);
      if (!outs.length) continue;
      const last = Math.min(...outs.map((other) => layer.get(other))) - 1;
      const holding = ins.filter((other) => before.get(other).length || after.get(other).length > 1);
      if (last > layer.get(node) && outs.length >= holding.length) {
        layer.set(node, last);
        changed = true;
      }
    }
  }
  const used = [...new Set(layer.values())].sort((a, b) => a - b);
  for (const [node, value] of layer) layer.set(node, used.indexOf(value));
  return layer;
}

// ------------------------------------------------------------------- 3. order

/** The branches of one line count little, because they are drawn as one line. */
const crossingCost = (one, two) => Math.sqrt(one.weight * two.weight);

function countCrossings(links, rank) {
  let count = 0;
  const ends = links.map((link) => [rank.get(link.a) + link.aAt, rank.get(link.b) + link.bAt, link]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length; j++) {
      if (ends[i][0] < ends[j][0] && ends[i][1] > ends[j][1]) count += crossingCost(ends[i][2], ends[j][2]);
    }
  }
  return count;
}

function orderLayers(layers, gaps) {
  const rank = new Map();
  const setRanks = (items) => items.forEach((item, index) => rank.set(item, index));
  layers.forEach(setRanks);
  const left = new Map();
  const right = new Map();
  for (const link of gaps.flat()) {
    push(right, link.a, { other: link.b, at: link.bAt, weight: link.weight });
    push(left, link.b, { other: link.a, at: link.aAt, weight: link.weight });
  }
  const total = () => gaps.reduce((sum, links) => sum + countCrossings(links, rank), 0);
  const sortBy = (items, sides) => {
    const wanted = new Map(items.map((item) => {
      const ends = sides.flatMap((side) => side.get(item) ?? []);
      return [item, ends.length
        ? ends.reduce((sum, { other, at, weight }) => sum + (rank.get(other) + at) * weight, 0) / ends.reduce((sum, { weight }) => sum + weight, 0)
        : rank.get(item)];
    }));
    items.sort((x, y) => wanted.get(x) - wanted.get(y));
    setRanks(items);
  };
  const crossingsOf = (upper, lower) => {
    let count = 0;
    for (const side of [left, right]) {
      for (const x of side.get(upper) ?? []) {
        for (const y of side.get(lower) ?? []) if (rank.get(x.other) + x.at > rank.get(y.other) + y.at) count += crossingCost(x, y);
      }
    }
    return count;
  };
  const swapNeighbours = () => {
    for (let pass = 0, changed = true; changed && pass < 8; pass++) {
      changed = false;
      for (const items of layers) {
        for (let i = 0; i + 1 < items.length; i++) {
          const [upper, lower] = [items[i], items[i + 1]];
          if (crossingsOf(upper, lower) <= crossingsOf(lower, upper) + 1e-6) continue;
          items[i] = lower;
          items[i + 1] = upper;
          rank.set(lower, i).set(upper, i + 1);
          changed = true;
        }
      }
    }
  };

  // Follow the wires from each node, so that what belongs together starts together
  const followed = () => {
    const found = new Set();
    const visit = (item) => {
      if (found.has(item)) return;
      found.add(item);
      const links = [...(right.get(item) ?? []), ...(left.get(item) ?? [])].sort((a, b) => b.weight - a.weight);
      for (const { other } of links) visit(other);
    };
    layers.flat().forEach(visit);
    const index = new Map([...found].map((item, position) => [item, position]));
    return layers.map((items) => [...items].sort((a, b) => index.get(a) - index.get(b)));
  };

  // The result depends on the start, so take the best of several
  const starts = [layers.map((items) => [...items]), followed()];
  starts.push(...starts.map((start) => start.map((items) => [...items].reverse())));
  let best = { count: Infinity };
  for (const start of starts) {
    start.forEach((items, index) => {
      layers[index] = items;
      setRanks(items);
    });
    for (let sweep = 0; sweep < SWEEPS && best.count; sweep++) {
      if (sweep % 2) for (let i = layers.length - 2; i >= 0; i--) sortBy(layers[i], [right]);
      else for (let i = 1; i < layers.length; i++) sortBy(layers[i], [left]);
      if (sweep % 4 === 3 || sweep < 2) swapNeighbours();
      const count = total();
      if (count < best.count - 1e-6) best = { count, layers: layers.map((items) => [...items]) };
    }
  }
  return best.layers ?? layers;
}

// ----------------------------------------------------------------- 4. heights

/**
 * Heights as close as possible to the wanted ones, in order and without
 * overlaps (least squares, solved exactly by merging blocks).
 */
function settle(items, wanted, weights, heightOf, gapOf) {
  const blocks = [];
  let offset = 0;
  items.forEach((item, index) => {
    if (index) offset += heightOf(items[index - 1]) + gapOf(items[index - 1], item);
    let block = { start: index, sum: (wanted[index] - offset) * weights[index], weight: weights[index] };
    while (blocks.length && blocks[blocks.length - 1].sum / blocks[blocks.length - 1].weight > block.sum / block.weight) {
      const above = blocks.pop();
      block = { start: above.start, sum: above.sum + block.sum, weight: above.weight + block.weight };
    }
    blocks.push(block);
  });
  const result = [];
  offset = 0;
  let current = -1;
  items.forEach((item, index) => {
    if (index) offset += heightOf(items[index - 1]) + gapOf(items[index - 1], item);
    if (blocks[current + 1]?.start === index) current++;
    result.push(blocks[current].sum / blocks[current].weight + offset);
  });
  return result;
}

function heightsOf(layers, gaps, lanes, heightOf) {
  const isLine = (item) => item.startsWith("~");
  const gapOf = (a, b) => (isLine(a) && isLine(b) ? LINE_GAP : isLine(a) || isLine(b) ? LINE_GAP + 4 : NODE_GAP);
  const y = new Map();
  for (const items of layers) {
    let top = 0;
    items.forEach((item, index) => {
      if (index) top += heightOf(items[index - 1]) + gapOf(items[index - 1], item);
      y.set(item, top);
    });
  }
  const left = new Map();
  const right = new Map();
  for (const { a, aY, b, bY, weight } of gaps.flat()) {
    push(right, a, { other: b, shift: bY - aY, weight });
    push(left, b, { other: a, shift: aY - bY, weight });
  }
  const align = (items, sides) => {
    const wanted = [];
    const weights = [];
    for (const item of items) {
      const ends = sides.flatMap((side) => side.get(item) ?? []);
      if (lanes.has(item)) {
        wanted.push(Math.max(...lanes.get(item).map((node) => y.get(node) + heightOf(node) + LINE_GAP + 4)));
        weights.push(0.5);
      } else {
        wanted.push(ends.length ? median(ends.map(({ other, shift, weight }) => [y.get(other) + shift, weight])) : y.get(item));
        weights.push(ends.length ? (isLine(item) ? 4 : 1) : 0.05);
      }
    }
    settle(items, wanted, weights, heightOf, gapOf).forEach((value, index) => y.set(items[index], value));
  };
  for (let round = 0; round < 6; round++) {
    for (let i = 1; i < layers.length; i++) align(layers[i], [left]);
    for (let i = layers.length - 2; i >= 0; i--) align(layers[i], [right]);
  }
  // Last the outer entities, so that they stand straight beside their node
  for (let round = 0; round < 4; round++) for (const items of layers) align(items, [left, right]);
  const hasAutomation = (items) => items.some((item) => !isLine(item) && !isEntity(item));
  for (const items of layers) if (hasAutomation(items)) align(items, [left, right]);
  for (const items of layers) if (!hasAutomation(items)) align(items, [left, right]);

  // Take out stripes that are empty in all layers
  const items = [...y].sort((a, b) => a[1] - b[1]);
  let shift = items[0][1];
  let bottom = items[0][1];
  for (const [item, value] of items) {
    shift += Math.max(0, value - bottom - NODE_GAP);
    bottom = Math.max(bottom, value + heightOf(item));
    y.set(item, Math.round(value - shift));
  }
  return y;
}

// ------------------------------------------------------------------- 5. wires

/** Give the vertical part of each line in a gap a track, so that lines do not overlap and cross little. */
function assignTracks(nets) {
  const bent = nets.filter((net) => {
    const all = [...net.left, ...net.right];
    net.top = Math.min(...all);
    net.bottom = Math.max(...all);
    return net.bottom > net.top;
  });
  const inside = (value, net) => value >= net.top && value <= net.bottom;
  const cost = (a, b) => {
    let sum = 0;
    for (const value of a.right) if (inside(value, b)) sum++;
    for (const value of b.left) if (inside(value, a)) sum++;
    // The end of one line must not lie on the start of the other
    for (const value of a.right) for (const other of b.left) if (Math.abs(value - other) < 6) sum += 20;
    return sum;
  };
  const middle = (net) => average(net.right.length ? net.right : net.left) - average(net.left.length ? net.left : net.right);
  bent.sort((a, b) => (middle(a) > 0) - (middle(b) > 0) || (middle(a) > 0 ? b.top - a.top : a.top - b.top));
  for (let pass = 0, changed = true; changed && pass < 10; pass++) {
    changed = false;
    for (const net of [...bent]) {
      const index = bent.indexOf(net);
      bent.splice(index, 1);
      // Costs of all places, from the first to the last
      let sum = bent.reduce((total, other) => total + cost(net, other), 0);
      const sums = [sum];
      for (const other of bent) sums.push(sum += cost(other, net) - cost(net, other));
      const least = Math.min(...sums);
      const target = sums[index] === least ? index : sums.indexOf(least);
      changed ||= target !== index;
      bent.splice(target, 0, net);
    }
  }
  let count = 0;
  bent.forEach((net, index) => {
    net.track = 0;
    for (const other of bent.slice(0, index)) {
      if (other.top <= net.bottom + LINE_GAP && net.top <= other.bottom + LINE_GAP) net.track = Math.max(net.track, other.track + 1);
    }
    count = Math.max(count, net.track + 1);
  });
  return count;
}

/**
 * Arrange connected nodes. `sizeOf(node)` is the height of a node and
 * `portOf(port)` the height of a port in it. Returns the places, the points of
 * each wire by its id, and the size.
 */
export function layoutLayers(nodes, wires, { sizeOf, portOf }) {
  const all = wires.map(({ from, to }) => [from.node, to.node]);
  const layer = layersOf(nodes, withoutCircles(nodes, all));
  const count = Math.max(...layer.values()) + 1;
  const layers = Array.from({ length: count }, () => []);
  for (const node of nodes) layers[layer.get(node)].push(node);
  const heightOf = (item) => (item.startsWith("~") ? 0 : sizeOf(item));

  // Wires over several layers pass through lines that take up space like nodes
  const gaps = Array.from({ length: count }, () => []);
  const seen = new Set();
  const lines = new Set();
  const lanes = new Map();
  const chains = wires.map(({ from, to }) => {
    const [first, last] = [layer.get(from.node), layer.get(to.node)];
    const chain = [];
    if (last > first) {
      for (let i = first + 1; i < last; i++) {
        const line = `~${portKey(from)}@${i}`;
        chain.push(line);
        if (!lines.has(line)) layers[i].push(line);
        lines.add(line);
      }
      const stops = [from.node, ...chain, to.node];
      for (let i = 0; i + 1 < stops.length; i++) {
        const [aY, bY] = [i ? 0 : portOf(from), i + 2 < stops.length ? 0 : portOf(to)];
        const [a, b] = [stops[i], stops[i + 1]];
        const key = `${a}|${aY}|${b}|${bY}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const at = (item, value) => Math.min(0.9, value / (heightOf(item) + 1));
        gaps[first + i].push({ a, aY, aAt: at(a, aY), b, bY, bAt: at(b, bY) });
      }
    } else {
      for (let i = last; i <= first; i++) {
        const lane = `~${portKey(from)}>${to.node}<${i}`;
        chain.push(lane);
        lanes.set(lane, [from.node, to.node]);
      }
    }
    return { from, to, first, last, chain, isBack: last <= first };
  });

  gaps.forEach(weigh);
  const ordered = orderLayers(layers, gaps);
  for (const { from, to, first, last, chain, isBack } of chains) {
    if (!isBack) continue;
    chain.forEach((lane, index) => {
      const items = ordered[last + index];
      if (items.includes(lane)) return;
      const beside = last + index === last ? to.node : last + index === first ? from.node : null;
      items.splice(beside ? items.indexOf(beside) + 1 : items.length, 0, lane);
    });
  }
  const y = heightsOf(ordered, gaps, lanes, heightOf);

  // Collect what runs through each gap. Gap 0 is left of the first layer.
  const nets = Array.from({ length: count + 1 }, () => new Map());
  const outgoing = new Map();
  for (const { from, isBack } of chains) if (!isBack) outgoing.set(portKey(from), (outgoing.get(portKey(from)) ?? 0) + 1);
  const connect = (gap, key, side1, y1, side2, y2) => {
    if (!nets[gap].has(key)) nets[gap].set(key, { left: [], right: [] });
    const net = nets[gap].get(key);
    net[side1].push(y1);
    net[side2].push(y2);
    return { net, gap, y1, y2 };
  };
  const steps = chains.map(({ from, to, first, last, chain, isBack }) => {
    const start = y.get(from.node) + portOf(from);
    const end = y.get(to.node) + portOf(to);
    const heights = chain.map((item) => y.get(item));
    if (!isBack) {
      const key = !chain.length && outgoing.get(portKey(from)) === 1 ? portKey(to) : portKey(from);
      const stops = [start, ...heights, end];
      return stops.slice(1).map((value, index) => connect(first + 1 + index, key, "left", stops[index], "right", value));
    }
    const key = `${portKey(from)}>${to.node}`;
    const result = [connect(first + 1, key, "left", start, "left", heights[heights.length - 1])];
    for (let i = heights.length - 1; i > 0; i--) result.push(connect(last + i, key, "right", heights[i], "left", heights[i - 1]));
    result.push(connect(last, `${key}|${to.name}`, "right", heights[0], "right", end));
    return result;
  });

  const lefts = [];
  let x = 0;
  nets.forEach((gap, index) => {
    const tracks = assignTracks([...gap.values()]);
    const isOutside = index === 0 || index === count;
    const width = tracks ? Math.max(isOutside ? 0 : MIN_GAP, 2 * MARGIN + (tracks - 1) * TRACK) : isOutside ? 0 : MIN_GAP;
    const first = x + (width - (tracks - 1) * TRACK) / 2;
    for (const net of gap.values()) if (net.track !== undefined) net.x = Math.round(first + net.track * TRACK);
    x += width;
    if (index < count) {
      lefts.push(Math.round(x));
      x += NODE_WIDTH;
    }
  });

  const places = new Map(nodes.map((node) => [node, { x: lefts[layer.get(node)], y: y.get(node) }]));
  const routes = new Map();
  wires.forEach(({ id }, index) => {
    const { from, to } = chains[index];
    const points = [{ x: places.get(from.node).x + NODE_WIDTH, y: steps[index][0].y1 }];
    for (const { net, y1, y2 } of steps[index]) {
      if (net.x !== undefined && y1 !== y2) points.push({ x: net.x, y: y1 }, { x: net.x, y: y2 });
    }
    points.push({ x: places.get(to.node).x, y: steps[index][steps[index].length - 1].y2 });
    routes.set(id, points);
  });
  const bottom = Math.max(...[...y].map(([item, value]) => value + heightOf(item)));
  return { places, routes, width: Math.round(x), height: bottom };
}

// ------------------------------------------------------------------- drawing

/**
 * Points for a wire that is not part of an arrangement, for example after
 * moving a node. `boxes` ({x, y, height}) are nodes it should not run through.
 */
export function simpleRoute(from, to, boxes = []) {
  const { x: x1, y: y1 } = from;
  const { x: x2, y: y2 } = to;
  const around = (y) => [from, { x: x1 + 24, y: y1 }, { x: x1 + 24, y }, { x: x2 - 24, y }, { x: x2 - 24, y: y2 }, to];
  const middle = Math.round((y1 + y2) / 2);
  const ways = [];
  if (x2 - x1 >= 40) {
    const third = Math.min(45, (x2 - x1) / 3);
    for (const x of [(x1 + x2) / 2, x2 - third, x1 + third]) ways.push([from, { x: Math.round(x), y: y1 }, { x: Math.round(x), y: y2 }, to]);
  }
  if (x2 - x1 < 40 || boxes.length) ways.push(...[middle, Math.max(y1, y2) + 90, Math.min(y1, y2) - 50].map(around));
  const hits = (points) => boxes.filter((box) => points.slice(1).some((point, index) => {
    const before = points[index];
    return Math.min(before.x, point.x) < box.x + NODE_WIDTH - 2 && Math.max(before.x, point.x) > box.x + 2 &&
      Math.min(before.y, point.y) < box.y + box.height - 2 && Math.max(before.y, point.y) > box.y + 2;
  })).length;
  let best = null;
  for (const points of ways) {
    const count = hits(points);
    if (!best || count < best.count) best = { points, count };
    if (!count) break;
  }
  return best.points;
}

/** An SVG path along the points with round corners. */
export function pathOf(points, radius = 10) {
  const corners = points.filter((point, index) => {
    const [before, after] = [points[index - 1], points[index + 1]];
    if (before && before.x === point.x && before.y === point.y) return false;
    return !before || !after || !((before.x === point.x && point.x === after.x) || (before.y === point.y && point.y === after.y));
  });
  let path = `M${corners[0].x},${corners[0].y}`;
  for (let i = 1; i < corners.length; i++) {
    const [before, point, after] = [corners[i - 1], corners[i], corners[i + 1]];
    if (!after) {
      path += ` L${point.x},${point.y}`;
      break;
    }
    const lengthIn = Math.hypot(point.x - before.x, point.y - before.y);
    const lengthOut = Math.hypot(after.x - point.x, after.y - point.y);
    const r = Math.min(radius, lengthIn / 2, lengthOut / 2);
    const towards = (other, length) => `${point.x + ((other.x - point.x) * r) / (length || 1)},${point.y + ((other.y - point.y) * r) / (length || 1)}`;
    path += ` L${towards(before, lengthIn)} Q${point.x},${point.y} ${towards(after, lengthOut)}`;
  }
  return path;
}
