/**
 * Proyecciones isométricas, tránsito por la plaza y vuelos hacia el receptor audiovisual.
 */

import { ASSEMBLY_DOCK, ASSEMBLY_FOUNDATION, CAMPUS_OUTLINE, DOCK_PORTS, OFFICES_CATALOG, getDockPortForOffice } from './catalog.js';
import { PLAZA_OBSTACLES } from './plaza-obstacles.js';
import { createWalkSpace } from './plaza-navigation.js';
import { OFFICE_ARCHITECTURE, PAVILION_DISPATCH, themedFurnitureFootprints } from './office-layout.js';

export const ISO_HALF_W = 26;
export const ISO_HALF_H = 11;

export function worldToIso(gx, gy, gz = 0) {
  return {
    x: (gx - gy) * ISO_HALF_W,
    y: (gx + gy) * ISO_HALF_H - gz,
  };
}

export function isoToWorld(ix, iy) {
  const a = ix / ISO_HALF_W;
  const b = iy / ISO_HALF_H;
  return {
    gx: (a + b) * 0.5,
    gy: (b - a) * 0.5,
  };
}

export function isoToScreen(ix, iy, camera, viewW, viewH) {
  return {
    x: (ix - camera.x) * camera.zoom + viewW * 0.5,
    y: (iy - camera.y) * camera.zoom + viewH * 0.5,
  };
}

export function screenToIso(sx, sy, camera, viewW, viewH) {
  return {
    x: (sx - viewW * 0.5) / camera.zoom + camera.x,
    y: (sy - viewH * 0.5) / camera.zoom + camera.y,
  };
}

export function worldToScreen(gx, gy, gz, camera, viewW, viewH) {
  const iso = worldToIso(gx, gy, gz);
  return isoToScreen(iso.x, iso.y, camera, viewW, viewH);
}

export function getOfficeFootprint(office) {
  const halfX = office.gw * 0.5;
  const halfY = office.gh * 0.5;
  return {
    minX: office.cx - halfX,
    maxX: office.cx + halfX,
    minY: office.cy - halfY,
    maxY: office.cy + halfY,
  };
}

export function pointInOfficeWorld(gx, gy, office, margin = 0.25) {
  const fp = getOfficeFootprint(office);
  return (
    gx >= fp.minX - margin &&
    gx <= fp.maxX + margin &&
    gy >= fp.minY - margin &&
    gy <= fp.maxY + margin
  );
}

// Anclas del piso del módulo seleccionado. Las puertas y el nombre se colocan sobre la misma proyección.
const MODULE_FLOOR = { rear: [777, 442], east: [1235, 640], west: [303, 662] };

export function getOfficeArtworkTransform(office) {
  const { rear, east, west } = MODULE_FLOOR;
  const ux = east[0] - rear[0];
  const uy = east[1] - rear[1];
  const vx = west[0] - rear[0];
  const vy = west[1] - rear[1];
  const det = ux * vy - uy * vx;
  const ex = office.gw * ISO_HALF_W;
  const ey = office.gw * ISO_HALF_H;
  const wx = -office.gh * ISO_HALF_W;
  const wy = office.gh * ISO_HALF_H;
  const a = (ex * vy - wx * uy) / det;
  const b = (ey * vy - wy * uy) / det;
  const c = (wx * ux - ex * vx) / det;
  const d = (wy * ux - ey * vx) / det;
  const fp = getOfficeFootprint(office);
  const origin = worldToIso(fp.minX, fp.minY);
  return [a, b, c, d, origin.x - a * rear[0] - c * rear[1], origin.y - b * rear[0] - d * rear[1]];
}

export function officeArtworkPoint([a, b, c, d, e, f], x, y) {
  return { x: a * x + c * y + e, y: b * x + d * y + f };
}

export function getMontageDoorway(office) {
  const { minX, maxY } = getOfficeFootprint(office);
  return { y: maxY, opening: minX + .84, end: minX + 2.05 };
}

export function getOfficeEntrance(office) {
  if (office.id === 'montage_edit') {
    const { y, opening, end } = getMontageDoorway(office);
    const center = (opening + end) / 2;
    return {
      left: true,
      approach: { gx: center + .82, gy: y + 2.47 },
      door: { gx: center, gy: y },
      inside: { gx: center, gy: y - 1.08 },
    };
  }
  const transform = getOfficeArtworkTransform(office);
  const fromArt = (x, y) => {
    const point = officeArtworkPoint(transform, x, y);
    return isoToWorld(point.x, point.y);
  };
  if (OFFICE_ARCHITECTURE[office.id]) {
    const { minX, maxY } = getOfficeFootprint(office);
    const gx = minX + 1.48;
    return {
      left: true,
      approach: fromArt(309, 900),
      door: { gx, gy: maxY },
      inside: { gx, gy: maxY - .58 },
    };
  }
  const left = office.order % 2 === 1;
  return {
    left,
    approach: fromArt(309, 900),
    door: fromArt(417, 799),
    inside: fromArt(503, 718),
  };
}

const plazaSpaces = new WeakMap();
const officeSpaces = new WeakMap();
const plazaOutline = CAMPUS_OUTLINE.map(([x, y]) => ({ x, y }));

// Perímetro de la silueta opaca del módulo, excluyendo el hueco de la rampa.
// El margen superior impide que un actor en el circuito exterior se dibuje encima del techo.
const OFFICE_SHELL_PERIMETER = [[222, 242], [770, -66], [1307, 240], [1304, 730], [666, 1001], [209, 799]];

function plazaWalkSpace(offices) {
  const existing = plazaSpaces.get(offices);
  if (existing?.count === offices.length) return existing.space;
  const officeObstacles = offices.map(office => {
    const transform = getOfficeArtworkTransform(office);
    return { points: OFFICE_SHELL_PERIMETER.map(([x, y]) => officeArtworkPoint(transform, x, y)) };
  });
  const space = createWalkSpace(plazaOutline, [...PLAZA_OBSTACLES, ...officeObstacles],
    { step: 14, padding: 9, edgePadding: 7 });
  plazaSpaces.set(offices, { count: offices.length, space });
  return space;
}

export function isPlazaWalkable(point, offices = OFFICES_CATALOG) {
  return plazaWalkSpace(offices).canStand(point);
}

function officePlazaAccess(walkSpace, office) {
  const { approach, door, inside } = getOfficeEntrance(office);
  const front = worldToIso(approach.gx, approach.gy);
  if (!walkSpace.canStand(front)) return null;
  const threshold = worldToIso(door.gx, door.gy);
  const dx = front.x - threshold.x;
  const dy = front.y - threshold.y;
  const length = Math.hypot(dx, dy);

  // Antes de pisar la rampa, alinearse con el hueco del marco.
  const lead = [19, 13, 7].map(offset => ({ x: front.x + dx * offset / length, y: front.y + dy * offset / length }))
    .find(point => walkSpace.canWalk(point, front)) || front;
  return { ramp: [approach, door, inside], lead, includesApproach: lead === front };
}

export function plazaWalkToOffice(origin, office, offices = OFFICES_CATALOG) {
  const walkSpace = plazaWalkSpace(offices);
  const start = walkSpace.nearestClear(origin);
  const access = officePlazaAccess(walkSpace, office);
  if (!start || !access) return [];
  const route = walkSpace.findRoute(start, access.lead);
  if (!route.length) return [];
  const outside = access.includesApproach ? route.slice(0, -1) : route;
  return outside.map(({ x, y }) => isoToWorld(x, y)).concat(access.ramp);
}

export function plazaWalkBetweenOffices(from, to, offices = OFFICES_CATALOG) {
  const walkSpace = plazaWalkSpace(offices);
  const departure = officePlazaAccess(walkSpace, from);
  const arrival = officePlazaAccess(walkSpace, to);
  if (!departure || !arrival) return [];
  const route = walkSpace.findRoute(departure.lead, arrival.lead);
  if (!route.length) return [];
  const outside = route.slice(departure.includesApproach ? 1 : 0, arrival.includesApproach ? -1 : undefined);
  return departure.ramp.slice().reverse().concat(outside.map(({ x, y }) => isoToWorld(x, y)), arrival.ramp);
}

export function getOfficeWorktableBounds(office) {
  if (office.id === 'montage_edit') {
    const { x, y, w, d } = getMontageLayout(office).island;
    return { minX: x, minY: y, maxX: x + w, maxY: y + d };
  }
  const halfWidth = Math.min(1.56, office.gw * .37) / 2;
  const halfDepth = Math.min(.92, office.gh * .23) / 2;
  return {
    minX: office.cx - halfWidth, maxX: office.cx + halfWidth,
    minY: office.cy - halfDepth, maxY: office.cy + halfDepth,
  };
}

export function getMontageLayout(office) {
  const { minX, minY } = getOfficeFootprint(office);
  const box = (x, y, w, d, height) => ({ x: minX + x, y: minY + y, w, d, height });
  return {
    island: box(.89, .92, 2.40, .99, 14),
    bins: [box(.38, 3.33, .49, .34, 11), box(2.65, 3.63, .49, .32, 11)],
    dock: box(3.18, 3.04, .66, .64, 18),
    rack: box(.23, .65, .38, 1.55, 28),
    rewind: box(.25, 2.32, .40, .54, 10),
    viewer: box(3.24, .30, .54, .51, 13),
    cases: box(3.28, 3.82, .50, .28, 6),
    stool: box(.23, .20, .29, .32, 8),
  };
}

export function getMontageObstacles(layout) {
  const drawers = layout.bins.map(bin => ({ ...bin, y: bin.y - .14, d: bin.d + .14 }));
  return [layout.island, ...drawers, layout.dock, layout.rack, layout.rewind, layout.viewer, layout.stool, layout.cases];
}

function officeWalkSpace(office) {
  let space = officeSpaces.get(office);
  if (space) return space;
  const { gw, gh } = office;
  const table = getOfficeWorktableBounds(office);
  const montage = office.id === 'montage_edit' ? getMontageLayout(office) : null;
  const { minX, minY } = getOfficeFootprint(office);
  const obstacles = montage
    ? getMontageObstacles(montage).map(({ x, y, w, d }) => ({
        shape: 'box', x: x - minX + w / 2, y: y - minY + d / 2, rx: w / 2, ry: d / 2,
      }))
    : [{ shape: 'box', x: gw / 2, y: gh / 2, rx: (table.maxX - table.minX) / 2, ry: (table.maxY - table.minY) / 2 }];
  if (OFFICE_ARCHITECTURE[office.id]) {
    for (const { x, y, w, d } of themedFurnitureFootprints(office.id)) {
      obstacles.push({ shape: 'box', x: x + w / 2, y: y + d / 2, rx: w / 2, ry: d / 2 });
    }
  }
  // La banda contra las dos paredes queda reservada a estantes y consolas.
  const outline = [
    { x: .85, y: .89 }, { x: gw - .16, y: .89 },
    { x: gw - .16, y: gh - .14 }, { x: .85, y: gh - .14 },
  ];
  space = createWalkSpace(outline, obstacles, { step: .16, padding: .17 });
  officeSpaces.set(office, space);
  return space;
}

export function officeWalkToStation(office, station, origin = getOfficeEntrance(office).inside) {
  const { minX, minY } = getOfficeFootprint(office);
  const destination = { x: office.gw * station.u, y: office.gh * station.v };
  const route = officeWalkSpace(office).findRoute({ x: origin.gx - minX, y: origin.gy - minY }, destination);
  return route.map(({ x, y }) => ({ gx: minX + x, gy: minY + y }));
}

export function getAssemblyPanelBounds(dock = ASSEMBLY_DOCK) {
  return { ...dock, height: dock.width * 16 / 9 };
}

export function getControlDeckY(dock = ASSEMBLY_DOCK) {
  const { y, height } = getAssemblyPanelBounds(dock);
  return y + height + 24;
}

export function getAssemblySlot(port, dock = ASSEMBLY_DOCK) {
  const frame = getAssemblyPanelBounds(dock);
  const direction = port.edge === 'right' ? -1 : 1;
  const screenX = direction === 1 ? frame.x : frame.x + frame.width;
  return {
    ...port,
    direction,
    y: frame.y + frame.height * port.position,
    inletX: screenX - direction * 28,
    outletX: screenX - direction * 8,
    screenX,
  };
}

// Medidas del vidrio y la unión con el soporte en video-chassis-graphite.webp.
const CHASSIS_GLASS = { x: 138, y: 54, width: 620, height: 1181 };
const CHASSIS_BASE_ROW = 1250;
const CHASSIS_ART_WIDTH = 896;

export function getAssemblyChassis(dock = ASSEMBLY_DOCK) {
  const frame = getAssemblyPanelBounds(dock);
  const scaleX = frame.width / CHASSIS_GLASS.width;
  const scaleY = frame.height / CHASSIS_GLASS.height;
  const bodyHeight = CHASSIS_BASE_ROW * scaleY;
  const baseHeight = frame.width * .245;
  return {
    x: frame.x - CHASSIS_GLASS.x * scaleX,
    y: frame.y - CHASSIS_GLASS.y * scaleY,
    width: CHASSIS_ART_WIDTH * scaleX,
    height: bodyHeight + baseHeight,
    bodyHeight,
    baseHeight,
    baseRow: CHASSIS_BASE_ROW,
    slots: DOCK_PORTS.map(port => getAssemblySlot(port, dock)),
  };
}

export function getAssemblySiteBounds() {
  const chassis = getAssemblyChassis();
  const { x, y, width, height } = ASSEMBLY_FOUNDATION;
  const left = Math.min(chassis.x, x);
  const right = Math.max(chassis.x + chassis.width, x + width);
  const top = Math.min(chassis.y, y);
  const bottom = Math.max(chassis.y + chassis.height, y + height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function getCampusIsoBounds(catalog = OFFICES_CATALOG) {
  const points = CAMPUS_OUTLINE.map(([x, y]) => ({ x, y }));
  for (const spec of catalog) {
    const { minX, minY, maxX, maxY } = getOfficeFootprint(spec);
    points.push(
      worldToIso(minX, maxY, 0),
      worldToIso(maxX, minY, 0),
      worldToIso(minX, minY, spec.wallZ + 22),
      worldToIso(maxX, maxY, -14),
    );
    if (spec.label) points.push(spec.label);
  }
  const body = getAssemblySiteBounds();
  points.push(body, { x: body.x + body.width, y: body.y + body.height });
  const minX = Math.min(...points.map(({ x }) => x)) - 14;
  const maxX = Math.max(...points.map(({ x }) => x)) + 14;
  const minY = Math.min(...points.map(({ y }) => y)) - 16;
  const maxY = Math.max(...points.map(({ y }) => y)) + 12;
  return {
    minX, maxX, minY, maxY,
    width: maxX - minX,
    height: maxY - minY,
    centerX: (minX + maxX) * 0.5,
    centerY: (minY + maxY) * 0.5,
  };
}

/**
 * Muestrea un punto y dirección sobre una polilínea en coordenadas mundo (gx, gy).
 */
export function sampleWorldPolyline(waypoints, t) {
  if (!Array.isArray(waypoints) || waypoints.length === 0) {
    return { gx: 0, gy: 0, dx: 1, dy: 0 };
  }
  if (waypoints.length === 1) {
    return { gx: waypoints[0].gx, gy: waypoints[0].gy, dx: 1, dy: 0 };
  }

  const clamped = Math.max(0, Math.min(1, t));
  const segLengths = [];
  let totalLen = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const d = Math.hypot(b.gx - a.gx, b.gy - a.gy);
    segLengths.push(d);
    totalLen += d;
  }
  if (totalLen <= 0.0001) {
    return { gx: waypoints[0].gx, gy: waypoints[0].gy, dx: 1, dy: 0 };
  }

  let targetDist = clamped * totalLen;
  for (let i = 0; i < segLengths.length; i++) {
    const len = segLengths[i];
    if (targetDist <= len || i === segLengths.length - 1) {
      const localT = len > 0.0001 ? targetDist / len : 0;
      const a = waypoints[i];
      const b = waypoints[i + 1];
      return {
        gx: a.gx + (b.gx - a.gx) * localT,
        gy: a.gy + (b.gy - a.gy) * localT,
        dx: b.gx - a.gx,
        dy: b.gy - a.gy,
      };
    }
    targetDist -= len;
  }
  const last = waypoints[waypoints.length - 1];
  return { gx: last.gx, gy: last.gy, dx: 1, dy: 0 };
}

const TRANSMITTER_HEIGHT = 28;

/** Bandeja de despacho independiente de la mesa de trabajo. */
export function getOfficeDispatchModule(office) {
  if (office.id === 'montage_edit') return getMontageLayout(office).dock;
  if (!OFFICE_ARCHITECTURE[office.id]) return null;
  const { minX, minY } = getOfficeFootprint(office);
  return { ...PAVILION_DISPATCH, x: minX + PAVILION_DISPATCH.x, y: minY + PAVILION_DISPATCH.y };
}

export function getOfficeTransmitter(office) {
  const dock = getOfficeDispatchModule(office);
  return dock ? worldToIso(dock.x + dock.w - .05, dock.y + dock.d / 2, dock.height)
    : worldToIso(office.cx, office.cy, TRANSMITTER_HEIGHT);
}

/**
 * Muestrea posición (x, y) y ángulo tangente en [0..1] sobre una polilínea 2D.
 */
function measure2DPolyline(points) {
  const lengths = [];
  let totalLength = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const length = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    lengths.push(length);
    totalLength += length;
  }
  return { lengths, totalLength };
}

export function sample2DPolyline(points, t, measurement = measure2DPolyline(points ?? [])) {
  if (!points || points.length === 0) return { x: 0, y: 0, angle: 0, altitude: 0 };
  const { lengths, totalLength } = measurement;
  if (totalLength <= 0.0001) return { ...points[0], angle: 0 };

  let target = Math.max(0, Math.min(1, t)) * totalLength;
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i];
    if (target <= len || i === lengths.length - 1) {
      const lt = len > 0.0001 ? target / len : 0;
      const a = points[i];
      const b = points[i + 1];
      return {
        x: a.x + (b.x - a.x) * lt,
        y: a.y + (b.y - a.y) * lt,
        angle: Math.atan2(b.y - a.y, b.x - a.x),
        altitude: (a.altitude ?? 0) * (1 - lt) + (b.altitude ?? 0) * lt,
      };
    }
    target -= len;
  }
  const last = points[points.length - 1];
  return { ...last, angle: 0 };
}

export function buildWirelessFlight(office, dock = ASSEMBLY_DOCK) {
  const port = getDockPortForOffice(office.id);
  const start = getOfficeTransmitter(office);
  const dispatch = getOfficeDispatchModule(office);
  const launchHeight = dispatch?.height ?? TRANSMITTER_HEIGHT;
  const { inletX, y, direction } = getAssemblySlot(port, dock);
  const cruiseAltitude = 88 + 8 * (port.channel % 3);
  const targetAltitude = Math.max(18, getControlDeckY(dock) + 22 - y);
  const ease = t => t * t * (3 - 2 * t);
  const worktop = getOfficeWorktableBounds(office);
  const rightEdge = worldToIso(worktop.maxX, worktop.minY).x;
  const clearX = Math.max(start.x + 46, rightEdge + 16);
  const lift = Array.from({ length: 11 }, (_, index) => {
    const t = index / 10;
    // Las bandejas descargan por la derecha de su mesa, incluso en las oficinas del lado este.
    return { x: start.x + (clearX - start.x) * t, y: start.y - 11 * t,
      altitude: launchHeight + 19 * t };
  });
  const clear = lift.at(-1);
  const approachDistance = 54;
  const approachX = inletX - direction * approachDistance;
  // Los vuelos hacia la izquierda necesitan abrir el giro antes de volver hacia la plaza.
  const turnX = clearX + (direction < 0 ? 91 : 34);
  const cruise = Array.from({ length: 25 }, (_, index) => {
    const t = (index + 1) / 25;
    const remaining = 1 - t;
    const x = remaining ** 3 * clearX + 3 * remaining ** 2 * t * turnX +
      3 * remaining * t ** 2 * (approachX - direction * 52) + t ** 3 * approachX;
    const height = Math.sin(Math.PI * t);
    return { x, y: clear.y + (y - clear.y) * ease(t) - 49 * height ** 2,
      altitude: clear.altitude + (targetAltitude - clear.altitude) * ease(t) + cruiseAltitude * .48 * height };
  });
  const approach = Array.from({ length: 8 }, (_, index) => ({
    x: approachX + direction * approachDistance * ((index + 1) / 8),
    y,
    altitude: targetAltitude,
  }));
  const points = [...lift, ...cruise, ...approach];
  const metric = measure2DPolyline(points);
  return { port, points, clearX, liftProgress: metric.lengths.slice(0, lift.length - 1)
    .reduce((sum, length) => sum + length, 0) / metric.totalLength, ...metric };
}

export function getAllDockPorts() {
  return DOCK_PORTS;
}

export function computeLod(zoom) {
  if (zoom < 0.65) return 0;
  if (zoom > 1.35) return 2;
  return 1;
}
