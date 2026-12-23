// Navegación en el plano del piso. Las aristas se validan contra las huellas
// físicas, también al recortar vértices después de calcular una ruta.
const distance = (from, to) => Math.hypot(to.x - from.x, to.y - from.y);

function edgesOf(points) {
  return points.map((point, index) => [point, points[(index + 1) % points.length]]);
}

function insidePolygon({ x, y }, edges) {
  let inside = false;
  for (const [a, b] of edges) {
    if ((a.y > y) !== (b.y > y) && x < a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)) inside = !inside;
  }
  return inside;
}

function segmentDistanceSq(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const denominator = dx * dx + dy * dy;
  const t = denominator
    ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / denominator))
    : 0;
  return (point.x - a.x - dx * t) ** 2 + (point.y - a.y - dy * t) ** 2;
}

function orientation(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function intersects(a, b, c, d) {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x) ||
      Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) return false;
  return orientation(a, b, c) * orientation(a, b, d) <= 0 &&
    orientation(c, d, a) * orientation(c, d, b) <= 0;
}

function boundsOf(points) {
  return {
    minX: Math.min(...points.map(p => p.x)), maxX: Math.max(...points.map(p => p.x)),
    minY: Math.min(...points.map(p => p.y)), maxY: Math.max(...points.map(p => p.y)),
  };
}

function prepareObstacle(obstacle, padding) {
  if (obstacle.points) return { ...boundsOf(obstacle.points), edges: edgesOf(obstacle.points) };
  const { x, y, shape } = obstacle;
  const rx = obstacle.rx + padding;
  const ry = obstacle.ry + padding;
  return { x, y, rx, ry, shape, minX: x - rx, maxX: x + rx, minY: y - ry, maxY: y + ry };
}

function hitsObstacle(a, b, obstacle) {
  const { minX, maxX, minY, maxY } = obstacle;
  if (Math.max(a.x, b.x) < minX || Math.min(a.x, b.x) > maxX ||
      Math.max(a.y, b.y) < minY || Math.min(a.y, b.y) > maxY) return false;

  if (obstacle.edges) {
    return insidePolygon(a, obstacle.edges) || insidePolygon(b, obstacle.edges) ||
      obstacle.edges.some(([c, d]) => intersects(a, b, c, d));
  }
  if (obstacle.shape === 'ellipse') {
    const normalize = ({ x, y }) => ({ x: (x - obstacle.x) / obstacle.rx, y: (y - obstacle.y) / obstacle.ry });
    return segmentDistanceSq({ x: 0, y: 0 }, normalize(a), normalize(b)) <= 1;
  }

  let enter = 0;
  let exit = 1;
  for (const [start, end, min, max] of [[a.x, b.x, minX, maxX], [a.y, b.y, minY, maxY]]) {
    const delta = end - start;
    if (!delta) {
      if (start < min || start > max) return false;
      continue;
    }
    const low = (min - start) / delta;
    const high = (max - start) / delta;
    enter = Math.max(enter, Math.min(low, high));
    exit = Math.min(exit, Math.max(low, high));
  }
  return enter <= exit;
}

class RouteQueue {
  constructor() {
    this.items = [];
  }

  add(node, score) {
    const items = this.items;
    let index = items.length;
    items.push({ node, score });
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (items[parent].score <= score) break;
      items[index] = items[parent];
      index = parent;
    }
    items[index] = { node, score };
  }

  take() {
    const items = this.items;
    const first = items[0];
    const last = items.pop();
    if (!items.length) return first;
    let index = 0;
    while (index * 2 + 1 < items.length) {
      const left = index * 2 + 1;
      const right = left + 1;
      const child = right < items.length && items[right].score < items[left].score ? right : left;
      if (items[child].score >= last.score) break;
      items[index] = items[child];
      index = child;
    }
    items[index] = last;
    return first;
  }
}

export function createWalkSpace(outline, obstacles, { step, padding = 0, edgePadding = 0 }) {
  const floor = edgesOf(outline);
  const obstaclesByBounds = obstacles.map(obstacle => prepareObstacle(obstacle, padding));
  const edgeSq = edgePadding ** 2;
  const { minX, maxX, minY, maxY } = boundsOf(outline);
  const columns = Math.ceil((maxX - minX) / step) + 1;
  const rows = Math.ceil((maxY - minY) / step) + 1;
  const walkable = new Int8Array(columns * rows);
  const pointAt = id => ({ x: minX + id % columns * step, y: minY + Math.floor(id / columns) * step });

  const canStand = point => insidePolygon(point, floor) &&
    !floor.some(([a, b]) => segmentDistanceSq(point, a, b) <= edgeSq) &&
    !obstaclesByBounds.some(obstacle => hitsObstacle(point, point, obstacle));

  function canWalk(a, b) {
    return canStand(a) && canStand(b) &&
      !floor.some(([c, d]) => intersects(a, b, c, d) ||
        edgePadding > 0 && (segmentDistanceSq(c, a, b) <= edgeSq || segmentDistanceSq(d, a, b) <= edgeSq)) &&
      !obstaclesByBounds.some(obstacle => hitsObstacle(a, b, obstacle));
  }

  function nearby(point, connect) {
    const column = Math.round((point.x - minX) / step);
    const row = Math.round((point.y - minY) / step);
    const candidates = [];
    for (let r = Math.max(0, row - 3); r <= Math.min(rows - 1, row + 3); r++) {
      for (let c = Math.max(0, column - 3); c <= Math.min(columns - 1, column + 3); c++) {
        const id = r * columns + c;
        const position = pointAt(id);
        if (!walkable[id]) walkable[id] = canStand(position) ? 1 : -1;
        if (walkable[id] === 1 && (!connect || canWalk(point, position))) {
          candidates.push({ id, position, distance: distance(point, position) });
        }
      }
    }
    return candidates.sort((a, b) => a.distance - b.distance);
  }

  function nearestClear(point) {
    if (canStand(point)) return point;
    // Mantener la formación cerca de su punto original al mover solo al actor obstruido.
    for (let radius = step / 4; radius <= step * 4; radius += step / 4) {
      for (let i = 0; i < 16; i++) {
        const angle = Math.PI * i / 8;
        const candidate = { x: point.x + Math.cos(angle) * radius, y: point.y + Math.sin(angle) * radius };
        if (canStand(candidate)) return candidate;
      }
    }
    return null;
  }

  function simplify(path) {
    const result = [path[0]];
    for (let from = 0; from < path.length - 1;) {
      let to = path.length - 1;
      while (to > from + 1 && !canWalk(path[from], path[to])) to--;
      result.push(path[to]);
      from = to;
    }
    return result;
  }

  function findRoute(origin, destination) {
    if (canWalk(origin, destination)) return [origin, destination];
    const toward = new Set(nearby(destination, true).slice(0, 8).map(item => item.id));
    const starts = nearby(origin, true).slice(0, 8);
    if (!toward.size || !starts.length) return [];
    const previous = new Int32Array(columns * rows).fill(-1);
    const costs = new Float64Array(columns * rows).fill(Infinity);
    const visited = new Uint8Array(columns * rows);
    const frontier = new RouteQueue();
    for (const { id, position, distance: offset } of starts) {
      costs[id] = offset;
      frontier.add(id, offset + distance(position, destination));
    }

    while (frontier.items.length) {
      const { node } = frontier.take();
      if (visited[node]) continue;
      if (toward.has(node)) {
        const path = [destination];
        for (let id = node; id !== -1; id = previous[id]) path.push(pointAt(id));
        path.push(origin);
        return simplify(path.reverse());
      }
      visited[node] = 1;
      const row = Math.floor(node / columns);
      const column = node % columns;
      const position = pointAt(node);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const r = row + dy;
          const c = column + dx;
          if (r < 0 || r >= rows || c < 0 || c >= columns) continue;
          const id = r * columns + c;
          const nextCost = costs[node] + Math.hypot(dx, dy) * step;
          if (visited[id] || nextCost >= costs[id]) continue;
          const next = pointAt(id);
          if (!walkable[id]) walkable[id] = canStand(next) ? 1 : -1;
          if (walkable[id] < 0 || !canWalk(position, next)) continue;
          costs[id] = nextCost;
          previous[id] = node;
          frontier.add(id, nextCost + distance(next, destination));
        }
      }
    }
    return [];
  }

  return { canStand, canWalk, findRoute, nearestClear };
}
