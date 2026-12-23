import { worldToIso } from './iso-math.js';

export function prepareRobotRoute(waypoints) {
  let length = 0;
  const points = [];
  for (const waypoint of waypoints) {
    const point = worldToIso(waypoint.gx, waypoint.gy);
    const previous = points.at(-1);
    if (previous) length += Math.hypot(point.x - previous.x, point.y - previous.y);
    points.push({ ...point, distance: length });
  }
  return { waypoints, points, length };
}

function positionAt(route, distance) {
  const clamped = Math.max(0, Math.min(route.length, distance));
  for (let i = 1; i < route.points.length; i++) {
    const a = route.points[i - 1];
    const b = route.points[i];
    if (clamped > b.distance || b.distance === a.distance) continue;
    const t = (clamped - a.distance) / (b.distance - a.distance);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }
  return route.points.at(-1);
}

export function sampleRobotRoute(route, progress, reverse = false) {
  const distance = Math.max(0, Math.min(1, progress)) * route.length;
  const before = positionAt(route, distance - 8);
  const after = positionAt(route, distance + 8);
  const sign = reverse ? -1 : 1;
  const heading = { x: (after.x - before.x) * sign, y: (after.y - before.y) * sign };
  return {
    ...positionAt(route, distance),
    walkDistance: reverse ? route.length - distance : distance,
    heading,
    direction: heading.x < -1 ? -1 : 1,
  };
}
