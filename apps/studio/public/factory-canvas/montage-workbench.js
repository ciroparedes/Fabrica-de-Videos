import { drawScenery } from './scenery.js';
import { OFFICE_SIGN_SIZE, OFFICE_SIGN_FONT, officeSignScale } from './office-layout.js';
import { drawFilmReel, drawFilmStrip, drawReviewWheel, REVIEW_WHEEL_SCALE } from './montage-machinery.js';
import { isOfficeWorking, OFFICE_STATES } from './catalog.js';
import { ISO_HALF_W, getMontageDoorway, getMontageLayout, getOfficeFootprint, isoToWorld, officeWalkToStation, worldToIso } from './iso-math.js';
import { drawIsoBox, drawOfficeSignHalo, drawOfficeSignTitle, drawStudioTaskLight, officeSurfaceColor } from './office-blueprints.js';
import { drawSignStatusBadge, drawSignStepNumber } from './plaza-conduits.js';
import { drawOfficePortalSprite } from './office-portals.js';
import { drawOfficeSignSprite } from './office-signs.js';
import { prepareRobotRoute, sampleRobotRoute } from './robot-route.js';

export const MONTAGE_CLIP_COLORS = ['#d99758', '#d6c6a0'];
const layouts = new WeakMap();
export const MONTAGE_CYCLE = 11;
export const MONTAGE_DEPOSIT = 11.13;
const FILM_LANE = .48;
const REEL_BAYS = [.19, .79];
const REEL_TRAVEL = .065;
const clamp = value => Math.max(0, Math.min(1, value));
const ramp = (time, start, end) => clamp((time - start) / (end - start));
const ease = value => value * value * (3 - 2 * value);
const station = (spec, x, y, role) => ({ u: x / spec.gw, v: y / spec.gh, role });
const metal = { left: '#263d4b', right: '#142930', top: '#777369' };

export function getMontageStations(spec) {
  return {
    workers: [station(spec, 1.11, 2.98, 'console'), station(spec, 2.88, 3.30, 'console')],
    supervisor: station(spec, 3.49, 2.74, 'inspector'),
  };
}

export function getMontageRestStations(spec) {
  return {
    workers: [station(spec, 4.39, 2.04, 'console'), station(spec, 4.39, 2.75, 'console')],
    supervisor: station(spec, 4.39, 1.33, 'inspector'),
  };
}

export const MONTAGE_WAKE_DURATION = 3.05;
const WAKE_WALKS = [[.85, 3], [.60, 1.85], [.85, 2.15]];

export function getMontageRoutes(spec) {
  if (layouts.has(spec)) return layouts.get(spec);
  const { minX, minY } = getOfficeFootprint(spec);
  const { workers, supervisor } = getMontageStations(spec);
  const start = point => ({ gx: minX + point.u * spec.gw, gy: minY + point.v * spec.gh });
  const path = (from, to) => prepareRobotRoute(officeWalkToStation(spec, to, start(from)));
  const routes = [
    path(workers[0], station(spec, 1.48, 2.17)),
    path(workers[1], station(spec, 2.53, 2.17)),
    path(supervisor, station(spec, 3.49, 1.5)),
  ];
  const rest = getMontageRestStations(spec);
  const arrivals = [path(rest.workers[0], workers[0]), path(rest.workers[1], workers[1]), path(rest.supervisor, supervisor)];
  const restPoints = [...rest.workers, rest.supervisor].map(point => {
    const { gx, gy } = start(point);
    return worldToIso(gx, gy);
  });
  const layout = { ...getMontageLayout(spec), routes, arrivals, restPoints };
  layouts.set(spec, layout);
  return layout;
}

function move(route, t, outStart, outEnd, backStart, backEnd) {
  if (!route.length) return null;
  const goingBack = t >= backStart;
  const progress = goingBack ? 1 - ease(ramp(t, backStart, backEnd)) : ease(ramp(t, outStart, outEnd));
  return { ...sampleRobotRoute(route, progress, goingBack), walking: progress > 0 && progress < 1 };
}

function mixPoint(a, b, fraction) {
  return { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction };
}

export function getMontageWork(node, detail, timeSec, motion, elapsed = timeSec, restCrew = false) {
  const layout = getMontageRoutes(node.spec);
  const complete = node.state === OFFICE_STATES.COMPLETED;
  const working = isOfficeWorking(node.state);
  const animated = motion && working;
  const waking = Boolean(restCrew && animated && elapsed < MONTAGE_WAKE_DURATION);
  const t = animated ? Math.max(0, elapsed - (restCrew ? MONTAGE_WAKE_DURATION : 0)) % MONTAGE_CYCLE : 0;
  const active = working || complete;
  const mood = complete ? 'happy' : node.state === OFFICE_STATES.ERROR ? 'annoyed' : working ? 'focused' : 'sleep';
  const { island } = layout;
  const hinge = worldToIso(island.x + island.w * .50, island.y + island.d * FILM_LANE, island.height + .72);
  const closed = animated ? ramp(t, 4.03, 4.47) * (1 - ramp(t, 4.62, 4.88)) : 0;
  const lever = worldToIso(island.x + island.w * .58, island.y + island.d * (.69 + closed * .09),
    island.height + 4.8 - closed * 2.2);
  const drawers = [0, .75].map(offset => {
    if (!animated) return 0;
    return ramp(t, .08 + offset, .41 + offset) * (1 - ramp(t, .87 + offset, 1.14 + offset));
  });
  const align = complete ? 1 : ramp(t, 3.95, 4.62) * (1 - ramp(t, 7.08, 7.54));
  const reelSlots = REEL_BAYS.map((bay, index) => bay + (index === 0 ? 1 : -1) * REEL_TRAVEL * align);
  const operators = [];
  const clips = layout.bins.map((bin, index) => {
    const offset = index * .75;
    const pickup = worldToIso(bin.x + bin.w / 2, bin.y + bin.d / 2 - drawers[index] * .11, bin.height + 1);
    const slot = reelSlots[index];
    const socket = worldToIso(island.x + island.w * slot, island.y + island.d * FILM_LANE, island.height + 1);
    if (complete) return { point: pickup, owner: null, place: 'cabinet' };
    const outStart = .85 + offset, outEnd = 2.7 + offset;
    const backStart = 7.7 + offset, backEnd = 9.45 + offset;
    const actor = move(layout.routes[index], t, outStart, outEnd, backStart, backEnd);
    if (!actor) return { point: pickup, owner: null, place: 'cabinet' };
    const flight = t >= outStart && t < outEnd;
    const reach = t >= outStart - .55 && t < outStart || t >= outEnd && t < outEnd + .45;
    let point = t < outStart ? pickup : socket;
    if (flight || reach) {
      const to = t < outStart ? pickup : socket;
      const travelDirection = reach ? sampleRobotRoute(layout.routes[index], t < outStart ? 0 : 1).direction : actor.direction;
      const palm = { x: actor.x + travelDirection * 6.4, y: actor.y - 8.8 };
      const transfer = t < outStart ? ramp(t, outStart - .41, outStart) : 1 - ramp(t, outEnd, outEnd + .45);
      const grip = flight ? 1 : ease(transfer);
      point = mixPoint(to, palm, grip);
      actor.carry = flight;
      if (reach) {
        actor.direction = point.x < actor.x ? -1 : 1;
        if (detail > .1) actor.handTarget = { ...point, grip: Math.min(1, grip * 3) };
      }
    }
    if (detail > .1 && t >= .06 + offset && t < .33 + offset) {
      const pull = worldToIso(bin.x + bin.w / 2, bin.y - drawers[index] * .14, bin.height - 1);
      actor.direction = pull.x < actor.x ? -1 : 1;
      actor.handTarget = { ...pull, grip: ramp(t, .06 + offset, .17 + offset) };
    }
    if (t >= 3.91 && t <= 4.88) {
      actor.direction = socket.x < actor.x ? -1 : 1;
      if (detail > .1) actor.handTarget = { ...(index === 1 ? lever : socket), grip: Math.min(ramp(t, 3.91, 4), 1 - ramp(t, 4.73, 4.88)) };
    }
    if (!actor.walking && (t < outStart - .55 || t >= backEnd)) {
      actor.direction = pickup.x < actor.x ? -1 : 1;
    }
    operators[index] = actor;
    if (flight || reach) return { point, owner: index };
    if (t < outStart) return { point, owner: null, place: 'cabinet' };
    // Once the film has been fed, the spent spool sinks into the deck's return slot.
    // A fresh input is staged inside the cabinet for the next pass.
    const spent = ease(ramp(t, 7.15 + offset * .22, 7.76 + offset * .22));
    if (spent < 1) return { point, owner: null, place: 'island', spool: 1 - spent };
    return { point: pickup, owner: null, place: 'cabinet', spool: ease(ramp(t, 9.7, 10.6)) };
  });
  let inspector = move(layout.routes[2], t, 3.55, 4.8, 6.5, 7.65);
  const scan = animated && t >= 4.8 && t <= 6.5 ? ramp(t, 4.8, 6.5) : null;
  const hub = worldToIso(island.x + island.w - .23, island.y + island.d * .81, island.height + .63);
  const angle = (scan ?? (t > 6.5 && animated ? 1 : 0)) * Math.PI * 4 + .3;
  const crank = { x: hub.x + Math.cos(angle) * 4.4 * REVIEW_WHEEL_SCALE, y: hub.y + (Math.sin(angle) * 3 - .8) * REVIEW_WHEEL_SCALE };
  if (inspector && !inspector.walking) {
    inspector.direction = scan !== null && crank.x > inspector.x ? 1 : -1;
    if (scan !== null && detail > .1) {
      const grip = ease(ramp(t, 4.8, 4.98)) * (1 - ease(ramp(t, 6.30, 6.5)));
      inspector.handTarget = { ...crank, grip };
    }
  }
  // A physically carried tray hands the reviewed film off to the dispatch cradle.
  const tray = { x: island.x + island.w * .78, y: island.y + island.d * .76,
    w: island.w * .20, d: island.d * .17 };
  const trayPoint = worldToIso(tray.x + tray.w / 2, tray.y + tray.d / 2, island.height + .65);
  const { dock } = layout;
  const dockPoint = worldToIso(dock.x + dock.w * .47, dock.y + dock.d / 2, dock.height + 1.2);
  let batch = null;
  if (animated && !waking && inspector && t >= 4.45 && t < 10.8) {
    if (t < 6.33) {
      batch = { place: 'table', point: trayPoint, fill: ramp(t, 4.45, 6.25) };
    } else if (t < 8.08) {
      const route = layout.routes[2];
      const direction = t < 6.50 ? sampleRobotRoute(route, 1, true).direction : inspector.direction;
      const palm = { x: inspector.x + direction * 6.4, y: inspector.y - 8.8 };
      const loading = t < 6.50 ? ease(ramp(t, 6.33, 6.50)) : 1;
      const unloading = ease(ramp(t, 7.65, 8.08));
      const point = t < 6.50 ? mixPoint(trayPoint, palm, loading) : mixPoint(palm, dockPoint, unloading);
      batch = { place: 'hands', point, fill: 1 };
      inspector.carry = inspector.walking && t >= 6.50;
      if (!inspector.walking) {
        inspector.direction = point.x < inspector.x ? -1 : 1;
        if (detail > .1) inspector.handTarget = { ...point, grip: 1 - unloading };
      }
    } else {
      batch = { place: 'dock', point: dockPoint, fill: 1,
        encoded: ease(ramp(t, 8.08, 8.92)), opacity: 1 - ease(ramp(t, 10.10, 10.8)) };
    }
  }
  if (restCrew && (waking || !working)) {
    const poses = layout.restPoints.map((point, index) => {
      if (!waking) return { ...point, direction: -1, mood };
      const [start, end] = WAKE_WALKS[index];
      const route = layout.arrivals[index];
      if (!route.length) return { ...point, direction: -1, mood };
      const progress = ease(ramp(elapsed, start, end));
      const pose = sampleRobotRoute(route, progress);
      return {
        ...pose, walking: progress > 0 && progress < 1,
        mood: elapsed < start - .20 ? 'sleep' : 'focused',
      };
    });
    operators.splice(0, operators.length, ...poses.slice(0, 2));
    inspector = poses[2];
  }
  const film = complete ? 1 : animated ? ramp(t, 3.45, 4.45) * (1 - ramp(t, 6.5, 7.15)) : 0;
  const feed = animated ? ramp(t, .16, 1.2) * (1 - ramp(t, 3.5, 4.5)) : 0;
  const transport = animated ? ramp(t, .1, 4.5) : 0;
  const floor = getOfficeFootprint(node.spec);
  const monitor = worldToIso(floor.minX + .99, floor.minY + .28, 65);
  return { layout, operators, inspector, clips, scan, active, complete, mood, detail, film, monitor, reelSlots, batch, reviewCut: complete || t >= 5.65 ? 1 : 0,
    drawers, hinge, lever, closed, hub, crank, feed, rewindTurns: transport * Math.PI * 6 };
}

export function getMontageReturn(node, detail, timeSec, motion, elapsed, restTravel) {
  if (restTravel < 0) {
    return getMontageWork({ ...node, state: OFFICE_STATES.FINALIZING }, detail, timeSec, motion, elapsed, true);
  }
  const work = getMontageWork(node, detail, timeSec, motion, elapsed, true);
  if (!motion) return work;
  const poses = work.layout.arrivals.map((route, index) => {
    if (!route.length) return { ...work.layout.restPoints[index], mood: 'sleep' };
    const [start, end] = WAKE_WALKS[index];
    const backwards = MONTAGE_WAKE_DURATION - restTravel;
    const progress = ease(ramp(backwards, start, end));
    return {
      ...sampleRobotRoute(route, progress, true),
      walking: progress > 0 && progress < 1,
      mood: progress <= 0 ? 'sleep' : 'focused',
    };
  });
  return { ...work, operators: poses.slice(0, 2), inspector: poses[2] };
}

export function drawMontageShell(ctx, spec, lighting, elapsed = 0) {
  const wallOn = lighting.working && elapsed >= .18;
  const benchOn = lighting.working && elapsed >= .40;
  const floor = getOfficeFootprint(spec);
  const { minX: x, minY: y } = floor;
  const tone = color => officeSurfaceColor(color, lighting.structure);
  drawIsoBox(ctx, x, y, spec.gw, spec.gh, -3, 3, { top: tone('#2b464b'), left: tone('#253739'), right: tone('#182b31') });
  ctx.save();
  // Juntas escalonadas sobre placas de gran formato.
  ctx.strokeStyle = '#1a303a';
  ctx.lineWidth = .42;
  for (let row = 0, y0 = 0; y0 < spec.gh; row++, y0 += .7) {
    const y1 = Math.min(spec.gh, y0 + .7);
    ctx.beginPath();
    if (row > 0) {
      const from = worldToIso(x, y + y0, .04);
      const to = worldToIso(x + spec.gw, y + y0, .04);
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
    }
    for (let seam = row % 2 ? .48 : .96; seam < spec.gw; seam += .96) {
      const from = worldToIso(x + seam, y + y0, .04);
      const to = worldToIso(x + seam, y + y1, .04);
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
    }
    ctx.stroke();
  }
  const { restPoints } = getMontageRoutes(spec);
  for (const pad of restPoints) {
    ctx.save();
    ctx.translate(pad.x, pad.y);
    ctx.scale(1, .45);
    ctx.beginPath();
    ctx.ellipse(0, 0, 9.7, 8, .1, 0, Math.PI * 2);
    ctx.fillStyle = '#263e4a';
    ctx.fill();
    ctx.lineWidth = .9;
    ctx.strokeStyle = '#6b9393';
    ctx.stroke();
    ctx.fillStyle = '#87b8af';
    ctx.fillRect(-2.6, 4, 5.2, 1.5);
    ctx.restore();
  }
  const { island } = getMontageLayout(spec);
  const light = worldToIso(island.x + island.w / 2, island.y + island.d * .8);
  if (benchOn) {
    ctx.save();
    ctx.translate(light.x, light.y);
    ctx.scale(1, .51);
    const spill = ctx.createRadialGradient(0, 0, 3, 0, 0, 46);
    spill.addColorStop(0, '#ffd49680');
    spill.addColorStop(1, '#f8d9a300');
    ctx.fillStyle = spill;
    ctx.fillRect(-46, -46, 92, 92);
    ctx.restore();
  }
  ctx.restore();
  const wall = { top: tone('#667fbc'), left: tone('#303f85'), right: tone('#202c5d') };
  const bronze = { top: tone('#e0bd81'), left: tone('#ab8156'), right: tone('#744d3c') };
  // A stepped projection booth gives the rear wall its own silhouette.
  for (const [offset, width, height] of [[0, .86, 48], [.86, spec.gw - 1.78, 78], [spec.gw - .92, .92, 43]]) {
    drawIsoBox(ctx, x + offset, y, width, .22, 0, height, wall);
    drawIsoBox(ctx, x + offset - .013, y - .034, width + .026, .30, height - 1.5, 1.45, bronze);
  }
  for (const [offset, height] of [[.1, 47], [.89, 77], [spec.gw - 1.05, 77], [spec.gw - .2, 42]]) {
    drawIsoBox(ctx, x + offset, y + .16, .105, .09, 2, height - 2, metal);
  }
  for (let i = 0; i < 12; i++) {
    drawIsoBox(ctx, x + 1.02 + i * .233, y + .215, .13, .022, 71, 3.2, {
      top: '#79674f', left: wallOn ? '#ffe09e' : '#333963', right: '#5a4637',
    });
  }
  for (const offset of [1.13, 2.41, 3.67]) {
    const sconce = worldToIso(x + offset, y + .25, 67);
    if (wallOn) {
      const glow = ctx.createRadialGradient(sconce.x, sconce.y, 1, sconce.x, sconce.y, 11);
      glow.addColorStop(0, '#ffc66f95');
      glow.addColorStop(1, '#ffc66f00');
      ctx.fillStyle = glow;
      ctx.fillRect(sconce.x - 11, sconce.y - 11, 22, 22);
    }
    drawIsoBox(ctx, x + offset - .055, y + .22, .11, .075, 64, 7, bronze);
    drawIsoBox(ctx, x + offset - .038, y + .292, .076, .03, 65, 5.3, {
      top: '#baa07c', left: wallOn ? '#fff1bd' : '#333857', right: '#745542',
    });
  }
  const teal = { top: '#cb856d', left: '#9f503e', right: '#69362f' };
  for (const offset of [.28, spec.gw - .70]) {
    drawIsoBox(ctx, x + offset, y + .223, .40, .04, 8, 20, teal);
    drawIsoBox(ctx, x + offset + .05, y + .264, .30, .021, 24, 1.2, bronze);
  }
  // The left wall steps down to meet the independent entrance at the front corner.
  for (const [offset, length, height] of [[0, .95, 48], [.95, 1.28, 41], [2.23, .97, 34], [3.20, spec.gh - 3.20, 8]]) {
    drawIsoBox(ctx, x, y + offset, .22, length, 0, height, teal);
    drawIsoBox(ctx, x - .028, y + offset, .29, length, height - .8, 1.4, bronze);
  }
  for (const [offset, height] of [[.17, 48], [1.10, 41], [2.37, 34]]) {
    drawIsoBox(ctx, x + .19, y + offset, .07, .10, 2, height - 3, metal);
  }
  const doorway = getMontageDoorway(spec);
  drawIsoBox(ctx, doorway.opening + .09, doorway.y - 1.0, doorway.end - doorway.opening - .18, 1.17, 0, .025,
    { top: '#51494b', left: '#242a30', right: '#332c30' });
  // A plinth ties the open workshop to the plaza without blocking the entrance.
  drawIsoBox(ctx, x, y + .13, spec.gw, .1, 0, 2.5, metal);
  drawIsoBox(ctx, x + 2.34, y + spec.gh - .11, spec.gw - 2.34, .11, -1.4, 2.8, metal);
  drawIsoBox(ctx, x + .72, y + .22, 1.56, .19, 68, 2.1, metal);
  drawIsoBox(ctx, x + .8, y + .40, 1.4, .055, 68.2, .75,
    { top: '#8b7663', left: benchOn ? '#fff0ca' : '#3e3630', right: '#7f6448' });
}

export function drawMontageVestibule(ctx, spec, illuminated, {
  state = OFFICE_STATES.IDLE,
  completed = false,
  isNext = false,
  timeSec = 0,
  motion = true,
} = {}) {
  if (
    drawOfficePortalSprite(ctx, spec, {
      state,
      working: Boolean(illuminated),
      completed,
      isNext,
      timeSec,
      motion,
    })
  ) {
    return;
  }
  const { y, opening, end } = getMontageDoorway(spec);
  const width = end - opening;
  const brass = { top: '#ddba7c', left: '#ad8253', right: '#714b37' };
  const enamel = { top: '#975c60', left: '#6b3444', right: '#482738' };
  drawIsoBox(ctx, opening - .16, y - .17, width + .32, .43, -.55, .55, brass);
  for (const edge of [opening - .14, end]) {
    drawIsoBox(ctx, edge, y - .19, .14, .38, 0, 30, enamel);
    drawIsoBox(ctx, edge + .025, y + .18, .085, .027, 2, 25, brass);
  }
  drawIsoBox(ctx, opening - .18, y - .22, width + .36, .47, 27.8, 4, enamel);
  const front = worldToIso(opening + width / 2, y + .25, 29.8);
  ctx.save();
  ctx.translate(front.x, front.y);
  ctx.transform(1, 11 / 26, 0, 1, 0, 0);
  ctx.beginPath();
  ctx.moveTo(-21.5, 2.6);
  ctx.lineTo(-21.5, -3.1);
  ctx.quadraticCurveTo(-21.5, -8, -16, -8);
  ctx.lineTo(16, -8);
  ctx.quadraticCurveTo(21.5, -8, 21.5, -3.1);
  ctx.lineTo(21.5, 2.6);
  ctx.closePath();
  ctx.fillStyle = '#743b49';
  ctx.fill();
  ctx.strokeStyle = '#d8b179';
  ctx.lineWidth = 1.1;
  ctx.stroke();
  for (const x of [-15, -10, -5, 0, 5, 10, 15]) {
    ctx.fillStyle = illuminated ? '#ffe8b4' : '#8a6b56';
    ctx.fillRect(x - 1.25, -5.6, 2.5, 2.1);
  }
  ctx.fillStyle = illuminated ? '#ffc87d' : '#6b5652';
  ctx.fillRect(-16, .1, 32, 1.1);
  ctx.restore();
}

export function drawMontageCornerSign(ctx, spec, working, { state = OFFICE_STATES.IDLE, isNext = false, timeSec = 0, motion = true, zoom = 1 } = {}) {
  const { minX: x, minY: y } = getOfficeFootprint(spec);
  const bronze = { top: '#bfab85', left: '#987351', right: '#5b4650' };
  const { width, height } = OFFICE_SIGN_SIZE;
  const board = worldToIso(x, y, 90);
  const bottom = board.y + height / 2;
  const isDone = state === OFFICE_STATES.COMPLETED;
  const isError = state === OFFICE_STATES.ERROR;
  const isDimmedIdle = !working && !isDone && !isError && !isNext;
  drawIsoBox(ctx, x - .038, y - .038, .28, .28, 43, 24, bronze);
  for (const [dx, dy] of [[.61, .04], [.04, .61]]) {
    const anchor = worldToIso(x + dx, y + dy, 48);
    drawIsoBox(ctx, x + dx, y + dy, .12, .12, 48, Math.max(1, anchor.y - bottom + 1.5), bronze);
  }
  drawIsoBox(ctx, x + .04, y + .04, .12, .12, 67, 12, bronze);

  // Front-facing enamel plaque with stepped brass wings and film-strip perforations.
  ctx.save();
  const scale = officeSignScale(zoom);
  ctx.translate(board.x, bottom - height * scale / 2);
  ctx.scale(scale, scale);
  if (
    drawOfficeSignSprite(ctx, spec, {
      state,
      working: Boolean(working),
      completed: isDone,
      isNext,
      timeSec,
      motion,
    })
  ) {
    ctx.restore();
    return;
  }
  if (isDimmedIdle) ctx.globalAlpha *= .92;
  if (working) drawOfficeSignHalo(ctx, width, spec.accent);
  else if (isDone) drawOfficeSignHalo(ctx, width * 0.72, '#10b981');
  else if (isNext) drawOfficeSignHalo(ctx, width * 0.72, '#63c5eb');
  const edge = width / 2;
  const outline = offset => {
    ctx.beginPath();
    ctx.moveTo(-edge + 7 + offset, -height / 2 + offset);
    for (const [px, py] of [
      [edge - 7, -13], [edge - 7, -10], [edge - 3, -10],
      [edge - 3, -7], [edge, -7], [edge, 7], [edge - 3, 7],
      [edge - 3, 10], [edge - 7, 10], [edge - 7, 13],
      [-edge + 7, 13], [-edge + 7, 10], [-edge + 3, 10],
      [-edge + 3, 7], [-edge, 7], [-edge, -7],
      [-edge + 3, -7], [-edge + 3, -10], [-edge + 7, -10],
    ]) ctx.lineTo(px + offset, py + offset);
    ctx.closePath();
  };
  outline(2.3);
  ctx.fillStyle = '#412b36';
  ctx.fill();
  outline(0);
  const enamel = ctx.createLinearGradient(0, -13, 0, 13);
  enamel.addColorStop(0, '#683652');
  enamel.addColorStop(.45, '#4e243a');
  enamel.addColorStop(1, '#341e30');
  ctx.fillStyle = enamel;
  ctx.fill();
  ctx.strokeStyle = working
    ? spec.accent
    : isDone
      ? '#34d399'
      : isError
        ? '#f87171'
        : isNext
          ? '#79ccee'
          : '#977d62';
  ctx.lineWidth = isDone || isNext || isError ? 1.65 : 1.38;
  ctx.stroke();

  for (let index = 0; index < 12; index++) {
    const perforationX = -38 + index * 6.65;
    for (const row of [-10.1, 8.95]) {
      ctx.fillStyle = working ? '#ffdd92' : '#9f805f';
      ctx.fillRect(perforationX, row, 2.85, 1.12);
    }
  }
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.arc(side * (edge - 6.5), 0, 2.05, 0, Math.PI * 2);
    ctx.fillStyle = working ? '#fff0ae' : '#ab8c67';
    ctx.fill();
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = OFFICE_SIGN_FONT;
  ctx.fillStyle = '#251923';
  ctx.fillText('MONTAJE', 13.65, 1.25, width - 46);
  drawOfficeSignTitle(ctx, 'MONTAJE', .15, width - 46, {
    x: 13, working, accent: spec.accent, ink: isDone || isNext ? '#ffffff' : '#d3bea2',
  });
  drawSignStepNumber(ctx, spec, width);
  drawSignStatusBadge(ctx, width, height, { state, isNext, timeSec, motion });
  ctx.restore();
}

function facet(ctx, coordinates, color) {
  const points = coordinates.map(([x, y, z]) => worldToIso(x, y, z));
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function machinedDeck(ctx, { x, y, w, d }, z, thickness, corner, colors) {
  const outline = [
    [x + corner, y], [x + w - corner, y], [x + w, y + corner],
    [x + w, y + d - corner], [x + w - corner, y + d],
    [x + corner, y + d], [x, y + d - corner], [x, y + corner],
  ];
  for (const [i, shade] of [[2, colors.left], [3, colors.top], [4, colors.right], [5, colors.left]]) {
    const from = outline[i];
    const to = outline[i + 1];
    facet(ctx, [[...from, z], [...to, z], [...to, z - thickness], [...from, z - thickness]], shade);
  }
  facet(ctx, outline.map(point => [...point, z]), colors.top);
}

function drawEditIsland(ctx, island, work) {
  const { x, y, w, d, height } = island;
  const steel = { top: '#abb6b6', left: '#64767e', right: '#41535b' };
  for (const column of [x + .14, x + w - .24]) {
    for (const row of [y + .12, y + d - .20]) {
      drawIsoBox(ctx, column - .04, row - .035, .17, .15, 0, 1, steel);
      drawIsoBox(ctx, column, row, .09, .083, 1, height - 2.55, steel);
    }
  }
  machinedDeck(ctx, island, height, 1.75, .13, steel);
  const top = { x: x + .053, y: y + .043, w: w - .106, d: d - .086 };
  machinedDeck(ctx, top, height + .07, .21, .10,
    { top: '#28383f', left: '#5b6970', right: '#354950' });

  const lamp = worldToIso(x + w / 2, y + d / 2, height);
  drawStudioTaskLight(ctx, lamp.x, lamp.y, 28, work.active ? .33 : .10);
  const lane = y + d * FILM_LANE;
  const lightPad = { x: x + w * .26, y: lane - .10, w: w * .48, d: .20 };
  machinedDeck(ctx, lightPad, height + .11, .08, .028, {
    top: work.mood === 'focused' ? '#ca905a' : '#79634b',
    left: '#865d43', right: '#503f34',
  });
  for (const edge of [lane - .113, lane + .113]) {
    drawIsoBox(ctx, lightPad.x + .03, edge, lightPad.w - .06, .029, height + .11, .42, steel);
  }
}

function projectedDisc(ctx, point, radius, color) {
  ctx.save();
  ctx.translate(point.x, point.y);
  ctx.transform(26, 11, -26, 11, 0, 0);
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function drawMountedReel(ctx, point, loaded, tint, detail, turn) {
  projectedDisc(ctx, point, .175, '#788a8e');
  projectedDisc(ctx, point, .155, '#111e26');
  projectedDisc(ctx, point, .136, loaded ? '#a8b5b3' : '#344a52');
  if (loaded && detail > .13) {
    for (let i = 0; i < 5; i++) {
      const angle = turn + i * Math.PI * .4;
      const x = Math.cos(angle) * .082;
      const y = Math.sin(angle) * .082;
      projectedDisc(ctx, { x: point.x + (x - y) * 26, y: point.y + (x + y) * 11 }, .027, '#273940');
    }
  }
  projectedDisc(ctx, point, .038, tint);
  projectedDisc(ctx, point, .016, '#eadabc');
}

function drawMountedPress(ctx, island, work) {
  const { x, y, w, d, height } = island;
  const lane = y + d * FILM_LANE;
  const base = { x: x + w * .5 - .145, y: lane - .115, w: .29, d: .23 };
  machinedDeck(ctx, base, height + .66, .5, .043,
    { top: '#819098', left: '#50646e', right: '#3d5159' });
  drawIsoBox(ctx, base.x + .045, base.y + .042, .20, .070, height + .65, 2.4,
    { top: '#cabd98', left: '#9e9277', right: '#6e6552' });
  drawIsoBox(ctx, base.x + .067, lane - .025, .155, .054, height + 2.2 - work.closed * 1.15, .8,
    { top: '#e5dbc0', left: '#c2b696', right: '#92876f' });
  if (work.detail > .18) {
    for (const side of [.035, base.w - .038]) {
      projectedDisc(ctx, worldToIso(base.x + side, base.y + base.d - .041, height + .67), .014, '#eee2bc');
    }
  }
  ctx.save();
  const pivot = worldToIso(x + w * .5, lane, height + 2.35);
  ctx.beginPath();
  ctx.moveTo(pivot.x, pivot.y);
  ctx.lineTo(work.lever.x, work.lever.y);
  ctx.strokeStyle = '#c5d0cf';
  ctx.lineWidth = 1.45;
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(work.lever.x, work.lever.y, 1.85, 1.1, .25, 0, Math.PI * 2);
  ctx.fillStyle = '#c7704e';
  ctx.fill();
  ctx.restore();
}

function drawFilmCabinet(ctx, bin, extension, tint, detail) {
  const { x, y, w, d, height } = bin;
  machinedDeck(ctx, bin, height, height, .048,
    { top: '#7e7161', left: '#71614f', right: '#463c36' });
  for (const z of [2.8, 5.5]) {
    drawIsoBox(ctx, x + .04, y - .016, w - .08, .03, z, 2,
      { top: '#aaa089', left: '#625347', right: '#3d3430' });
  }
  const drawer = { x: x + .04, y: y - extension * .14, w: w - .08, d: d * .7 };
  machinedDeck(ctx, drawer, height - .22, 2.2, .034,
    { top: '#332d26', left: '#9c8164', right: '#594435' });
  const pull = worldToIso(drawer.x + drawer.w / 2, drawer.y, height - 1);
  ctx.fillStyle = tint;
  ctx.beginPath();
  ctx.roundRect(pull.x - 2.9, pull.y - .63, 5.8, detail > .2 ? 1.5 : 1, .6);
  ctx.fill();
}

function drawDispatchDock(ctx, dock, work, { preparation, launch, drawPacket }) {
  const { x, y, w, d, height } = dock;
  const brass = { top: '#cda16b', left: '#9e754c', right: '#5e4936' };
  const iron = { top: '#687478', left: '#44565a', right: '#283a40' };
  machinedDeck(ctx, dock, 2.8, 2.8, .12, iron);
  machinedDeck(ctx, { x: x + .08, y: y + .08, w: w - .16, d: d - .16 },
    height - 2.5, height - 5, .1, iron);
  machinedDeck(ctx, dock, height, 4.1, .12, brass);
  machinedDeck(ctx, { x: x + .065, y: y + .10, w: w - .13, d: d - .2 },
    height + .12, .22, .073, { top: '#1e2525', left: '#635036', right: '#493524' });

  const clutch = preparation > 0 ? Math.sin(preparation * Math.PI) * .065 : 0;
  for (const edge of [y + .037 + clutch, y + d - .123 - clutch]) {
    drawIsoBox(ctx, x + .075, edge, w - .146, .083, height, 2.4, brass);
  }
  const outlet = worldToIso(x + w - .05, y + d / 2, height);
  const charge = Math.max(launch, preparation);
  const powered = work.mood === 'focused' || charge > 0;
  if (powered) {
    const pulse = ctx.createRadialGradient(outlet.x, outlet.y, 1, outlet.x, outlet.y, 13);
    pulse.addColorStop(0, charge > 0 ? '#fff0a9' : work.active ? '#e3ad65' : '#a5815a');
    pulse.addColorStop(1, '#f3b66300');
    ctx.save();
    ctx.globalAlpha *= .30 + charge * .65;
    ctx.fillStyle = pulse;
    ctx.fillRect(outlet.x - 13, outlet.y - 13, 26, 26);
    ctx.restore();
  }
  ctx.beginPath();
  ctx.ellipse(outlet.x, outlet.y, 4.4, 2.35, -.35, 0, Math.PI * 2);
  ctx.fillStyle = charge > 0 ? '#ffe2a0' : powered ? '#b67f4a' : '#38312d';
  ctx.fill();

  if (work.batch?.place === 'dock' && preparation === 0 && launch === 0) {
    drawMontageBatch(ctx, work.batch);
  }
  drawPacket?.();
}

function drawReelRack(ctx, rack, detail) {
  const { x, y, w, d, height } = rack;
  const wood = { top: '#9a8065', left: '#6d5545', right: '#473932' };
  for (const end of [y, y + d - .09]) drawIsoBox(ctx, x, end, w, .09, 0, height, wood);
  for (const shelf of [1, 10, 19, height]) {
    drawIsoBox(ctx, x, y, w, d, shelf, 1.25, wood);
    if (shelf === height) continue;
    for (let index = 0; index < 3; index++) {
      const p = worldToIso(x + w * .54, y + .31 + index * .45, shelf + 3.8);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(.37, .37);
      drawFilmReel(ctx, { x: 0, y: 0 }, detail, index % 2 ? '#cca980' : '#986342');
      ctx.restore();
    }
  }
}

function drawRewindBench(ctx, box, work) {
  const { x, y, w, d, height } = box;
  const iron = { top: '#8b7765', left: '#5c5148', right: '#453932' };
  drawIsoBox(ctx, x + .11, y + .1, w - .22, d - .15, 0, height - 2, iron);
  machinedDeck(ctx, box, height, 2.4, .08, iron);
  const packs = [.22, .75].map(fraction => worldToIso(x + w * fraction, y + .19, height + 3.2));
  drawFilmStrip(ctx, packs[0], packs[1], '#d9b985', work.detail, work.rewindTurns / 3);
  for (const [index, point] of packs.entries()) {
    ctx.save();
    ctx.translate(point.x, point.y);
    ctx.scale(.55, .65);
    drawFilmReel(ctx, { x: 0, y: 0 }, work.detail, MONTAGE_CLIP_COLORS[index], work.rewindTurns * (index ? -.75 : 1));
    ctx.restore();
  }
}

function drawFilmViewer(ctx, box, work) {
  const { x, y, w, d, height } = box;
  const iron = { top: '#ac9174', left: '#7b614d', right: '#544237' };
  drawIsoBox(ctx, x, y, w, d, 0, height - 1.5, iron);
  machinedDeck(ctx, box, height, 2, .07, iron);
  const lens = worldToIso(x + w * .54, y + d * .72, height + 3.2);
  ctx.save();
  ctx.translate(lens.x, lens.y);
  ctx.fillStyle = '#675342';
  ctx.beginPath();
  ctx.roundRect(-6.3, -5.8, 12.6, 7, 2.2);
  ctx.fill();
  const scanning = work.scan !== null;
  ctx.fillStyle = scanning ? '#fff2c1' : '#ae996c';
  ctx.fillRect(-4.7, -4.2, 9.3, 2.75);
  if (scanning) {
    ctx.fillStyle = '#a86b40';
    ctx.fillRect(-4.5 + work.scan * 7.7, -4.1, 1.4, 2.5);
  }
  if (work.detail > .2) {
    ctx.fillStyle = '#53493d';
    ctx.fillRect(-1, -4.2, .8, 2.75);
  }
  ctx.restore();
}

function drawStool(ctx, box) {
  const { x, y, w, d, height } = box;
  const iron = { top: '#98785c', left: '#684c3a', right: '#503b32' };
  drawIsoBox(ctx, x + .11, y + .10, w - .20, d - .20, 0, height - 1.2, iron);
  machinedDeck(ctx, box, height, 1.4, .07, iron);
}

function drawFilmCases(ctx, box) {
  const { x, y, w, d, height } = box;
  for (const z of [height * .5, height]) {
    machinedDeck(ctx, box, z, 2.6, .06, { top: '#667072', left: '#435059', right: '#313c40' });
    drawIsoBox(ctx, x + w * .44, y + d - .02, .08, .026, z - 1.5, .7,
      { top: '#d5bb8a', left: '#b99a6a', right: '#8d6e46' });
  }
}

export function compareMontageDepth(a, b) {
  const actor = a.position ?? b.position;
  const box = a.box ?? b.box;
  if (actor && box) {
    const left = worldToIso(box.x, box.y + box.d).x;
    const right = worldToIso(box.x + box.w, box.y).x;
    if (actor.x >= left && actor.x <= right) {
      const { gx, gy } = isoToWorld(actor.x, actor.y);
      const inFront = gx >= box.x + box.w || gy >= box.y + box.d;
      return (a.position ? 1 : -1) * (inFront ? 1 : -1);
    }
  }
  return a.depth - b.depth;
}

export function queueMontageWorkbench(ctx, work, drawables, dispatch) {
  const { island, bins, dock, rack, rewind, viewer, stool, cases } = work.layout;
  const add = (box, draw) => {
    const depth = worldToIso(box.x + box.w, box.y + box.d).y;
    drawables.push({ depth, draw, box });
  };
  add(dock, () => drawDispatchDock(ctx, dock, work, dispatch));
  add(rack, () => drawReelRack(ctx, rack, work.detail));
  add(rewind, () => drawRewindBench(ctx, rewind, work));
  add(viewer, () => drawFilmViewer(ctx, viewer, work));
  add(stool, () => drawStool(ctx, stool));
  add(cases, () => drawFilmCases(ctx, cases));
  bins.forEach((bin, index) => add(bin, () => {
    drawFilmCabinet(ctx, bin, work.drawers[index], MONTAGE_CLIP_COLORS[index], work.detail);
    const clip = work.clips[index];
    if (clip.place === 'cabinet' && (clip.spool ?? 1) > 0) {
      ctx.save();
      ctx.globalAlpha *= clip.spool ?? 1;
      drawMontageClip(ctx, clip.point, index, work.detail);
      ctx.restore();
    }
  }));
  add(island, () => drawMontageIsland(ctx, work));
}

function drawMontageIsland(ctx, work) {
  const { island } = work.layout;
  const { x, y, w, d, height } = island;
  const lane = y + d * FILM_LANE;
  const deck = worldToIso(x + w / 2, lane, height);
  const table = drawScenery(ctx, 'montage-workbench', deck.x, deck.y, (w + d) * ISO_HALF_W, {
    flipped: true, heightScale: 1.10, shear: .20, opacity: work.active ? 1 : .91,
  });
  if (!table) drawEditIsland(ctx, island, work);
  else drawStudioTaskLight(ctx, deck.x, deck.y, 25, work.active ? .24 : .08);
  const splice = worldToIso(x + w / 2, lane, height + .88);
  const guides = [.33, .67].map(fraction => worldToIso(x + w * fraction, lane, height + .93));
  const [leftReel, rightReel] = work.clips;
  const leftOnDeck = leftReel.place === 'island' && (leftReel.spool ?? 1) === 1;
  const rightOnDeck = rightReel.place === 'island' && (rightReel.spool ?? 1) === 1;
  if (leftOnDeck) drawFilmStrip(ctx, leftReel.point, guides[0], MONTAGE_CLIP_COLORS[0], work.detail, work.scan ?? 0, .59);
  if (rightOnDeck) drawFilmStrip(ctx, guides[1], rightReel.point, MONTAGE_CLIP_COLORS[1], work.detail, work.scan ?? 0, .59);
  if (leftOnDeck && rightOnDeck) {
    const film = work.complete ? 1 : work.film;
    drawFilmStrip(ctx, guides[0], mixPoint(guides[0], splice, film), MONTAGE_CLIP_COLORS[0], work.detail, work.scan ?? 0, .59);
    drawFilmStrip(ctx, mixPoint(guides[1], splice, film), guides[1], MONTAGE_CLIP_COLORS[1], work.detail, work.scan ?? 0, .59);
  }
  for (const fraction of [.33, .67]) {
    for (const side of [-.09, .09]) {
      const axle = x + w * fraction;
      drawIsoBox(ctx, axle - .022, lane + side - .035, .044, .070, height + .09, 1.05,
        { top: '#c3c4aa', left: '#768385', right: '#4e626b' });
      projectedDisc(ctx, worldToIso(axle, lane + side, height + 1.15), .035, '#e1d6b6');
    }
  }
  drawMountedPress(ctx, island, work);
  const dial = { x: x + w - .39, y: y + d * .66, w: .29, d: d * .25 };
  machinedDeck(ctx, dial, height + .42, .29, .043,
    { top: '#56666b', left: '#42515a', right: '#2d414b' });
  drawReviewWheel(ctx, work.hub, work.crank, work.detail);
  for (const [index, clip] of work.clips.entries()) {
    const mount = worldToIso(x + w * work.reelSlots[index], lane, height + 1);
    drawMountedReel(ctx, mount, false, MONTAGE_CLIP_COLORS[index], work.detail, 0);
    if (clip.place === 'island') {
      ctx.save();
      ctx.globalAlpha *= clip.spool ?? 1;
      drawMountedReel(ctx, { ...mount, y: mount.y + (1 - (clip.spool ?? 1)) * 1.7 },
        true, MONTAGE_CLIP_COLORS[index], work.detail, (work.scan ?? 0) * 7);
      ctx.restore();
    }
  }
  if (work.batch?.place === 'table') drawMontageBatch(ctx, work.batch);
}

export function drawMontageBatch(ctx, batch) {
  const { point, fill, encoded = 0, opacity = 1 } = batch;
  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.translate(point.x, point.y);
  ctx.transform(1, 11 / 26, -.53, .54, 0, 0);
  ctx.fillStyle = '#755443';
  ctx.fillRect(-10.5, -4.15, 21, 8.7);
  ctx.fillStyle = '#1c323c';
  ctx.fillRect(-9.5, -3.75, 19, 6.35);
  for (let index = 0; index < 5; index++) {
    const visibility = ease(ramp(fill, index / 6, (index + 1) / 6));
    if (visibility <= 0) continue;
    ctx.save();
    ctx.globalAlpha *= visibility;
    ctx.translate(-8.5 + index * 3.65, -2.65 - encoded * (index % 2 ? 2 : 1));
    ctx.fillStyle = encoded > .48 ? '#315969' : '#b17c51';
    ctx.fillRect(0, 0, 3.0, 5.05);
    ctx.fillStyle = encoded > .48 ? '#91ddd5' : '#e1bb83';
    ctx.fillRect(.53, .52, 1.95, 2.10);
    ctx.fillStyle = '#172c39';
    ctx.fillRect(.53, 3.22, 1.95, .67);
    ctx.restore();
  }
  ctx.restore();
}

export function drawMontageClip(ctx, point, index, detail) {
  drawFilmReel(ctx, point, detail, MONTAGE_CLIP_COLORS[index]);
}
