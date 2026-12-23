import { OFFICE_ARCHITECTURE, PAVILION_CYCLE, PAVILION_DEPOSIT, PAVILION_PROCESS, themedRestStations, themedWorkStations } from './office-layout.js';
/**
 * Entidades animadas de la Fábrica Autónoma:
 *  1. Robots operadores especializados dentro de cada oficina (trabajo real).
 *  2. Supervisores distinguibles que recorren pasillos físicos para el pase de posta.
 *  3. Pool de materiales audiovisuales tipados (hasta 160 piezas simultáneas de 8 formas).
 */

import {
  ASSEMBLY_DOCK,
  ASSEMBLY_CONSOLE,
  MATERIAL_SPECS,
  OFFICE_STATES,
  PLAZA_REST_POINTS,
  PLAZA_CHARGING_PADS,
  isOfficeWorking,
} from './catalog.js';
import {
  buildWirelessFlight,
  getOfficeFootprint,
  getOfficeDispatchModule,
  getOfficeTransmitter,
  getOfficeWorktableBounds,
  isoToWorld,
  officeWalkToStation,
  plazaWalkBetweenOffices,
  plazaWalkToOffice,
  pointInOfficeWorld,
  sample2DPolyline,
  worldToIso,
} from './iso-math.js';
import { hexToRgba } from './office-blueprints.js';
import { drawFlightParcel, drawParcelWake, RECEIVER_PARCEL_SIZE } from './flight-parcel.js';
import { isReceiverApproach } from './receiver-packet.js';
import { drawPipo, getCheerPose } from './robot-art.js';
import { PLAZA_FURNITURE } from './plaza-obstacles.js';
import { getMontageRestStations, getMontageWork, getMontageReturn, drawMontageClip, drawMontageBatch, MONTAGE_CYCLE, MONTAGE_DEPOSIT, MONTAGE_WAKE_DURATION } from './montage-workbench.js';
import { prepareRobotRoute, sampleRobotRoute } from './robot-route.js';

// Posiciones locales relativas dentro de cada oficina (0..1 sobre gw × gh)
const WORKSTATION_SLOTS = [
  { u: 0.25, v: 0.56, role: 'console' },
  { u: 0.60, v: 0.32, role: 'console' },
  { u: 0.43, v: 0.77, role: 'carrier' },
  { u: 0.73, v: 0.65, role: 'inspector' },
  { u: 0.22, v: 0.36, role: 'machine' },
  { u: 0.78, v: 0.44, role: 'machine' },
];

const SUPERVISOR_STATION = { u: .82, v: .24 };
const CREW_SPEED = 96;
const SUPERVISOR_SPEED = 108;

export const MAX_LIVE_MATERIALS = 160;
export const DISPATCH_BATCH_SIZE = 4;
const MAX_VISIBLE_PER_OFFICE = 3;
// Draw the tail of the group first so the lead packet stays readable.
const PACKET_GROUP = [
  [.19, 2], [.16, -15], [.145, 16], [.115, 25],
  [.10, -23], [.079, 12], [.061, -11], [.035, 2], [0, 0],
];
const FOLLOWER_SIZES = [12, 13, 14, 16, 14, 15, 19, 22];

const LAST_PACKET_DELAY = Math.max(...PACKET_GROUP.map(([delay]) => delay));

const rampBetween = (time, start, end) => Math.max(0, Math.min(1, (time - start) / (end - start)));
const easeRatio = value => value * value * (3 - 2 * value);
const flightGlide = progress => progress * (1 - .96 * (1 - progress) ** 5);

function packetGroupProgress(time, delay) {
  return (time - delay) / (1 - delay);
}

export function getLocalLaunchStrength(material) {
  const lift = material.flight?.liftProgress;
  if (!(lift > 0)) return 0;
  const tailTime = Math.max(0, packetGroupProgress(material.t, LAST_PACKET_DELAY));
  return 1 - rampBetween(flightGlide(tailTime), 0, lift);
}

function isLocalDispatch(material) {
  return !material.released || material.t <= 0 || getLocalLaunchStrength(material) > 0;
}

// Short ramps at each end leave a steady pace through the longer delivery aisle.
function carrierStride(amount) {
  const edge = .125;
  const span = 1 - edge;
  if (amount < edge) return amount * amount / (2 * edge * span);
  if (amount > span) return 1 - (1 - amount) ** 2 / (2 * edge * span);
  return (amount - edge / 2) / span;
}

function pavilionTaskPose(crew, index, phase) {
  const route = crew.taskRoutes?.[index];
  if (!route?.length) return null;
  let progress, walking, reverse = false;
  if (index === 0) {
    const out = rampBetween(phase, .70, 1.96);
    const back = rampBetween(phase, 3.94, 5.02);
    progress = easeRatio(out - back);
    reverse = back > 0;
    walking = out > 0 && out < 1 || back > 0 && back < 1;
  } else {
    const stops = crew.dispatchStops;
    if (!stops) return null;
    const intervals = [
      [3.64, 4.67, 0, stops.pickup],
      [5.24, 6.63, stops.pickup, stops.deposit],
      [7.62, 8.94, stops.deposit, 1],
    ];
    progress = 0;
    for (const [start, end, from, to] of intervals) {
      if (phase < start) break;
      const amount = rampBetween(phase, start, end);
      progress = from + (to - from) * carrierStride(amount);
      walking = amount > 0 && amount < 1;
    }
  }
  return { ...sampleRobotRoute(route, progress, reverse), progress, walking: Boolean(walking) };
}

function dockingProgress(progress) {
  const approach = Math.max(0, Math.min(1, (progress - .84) / .16));
  return approach * approach * (3 - 2 * approach);
}

function flightSpread(progress) {
  return (.19 + .81 * Math.sin(Math.PI * progress)) * (1 - dockingProgress(progress));
}

function drawSoftShadow(ctx, x, y, radius, opacity, reflectedColor, reflection = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, .39);
  const shadow = ctx.createRadialGradient(0, 0, radius * .08, 0, 0, radius);
  shadow.addColorStop(0, hexToRgba('#020711', opacity));
  shadow.addColorStop(.52, hexToRgba('#020711', opacity * .58));
  shadow.addColorStop(1, '#02071100');
  ctx.fillStyle = shadow;
  ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
  if (reflection > .01) {
    const bounce = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    bounce.addColorStop(0, hexToRgba(reflectedColor, reflection));
    bounce.addColorStop(.44, hexToRgba(reflectedColor, reflection * .5));
    bounce.addColorStop(1, hexToRgba(reflectedColor, 0));
    ctx.fillStyle = bounce;
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
  }
  ctx.restore();
}

function crewRoute(office, index, station, catalog) {
  const site = PLAZA_REST_POINTS[office.order - 1] || PLAZA_REST_POINTS[0];
  const origin = { x: site[0] + (index % 3 - 1) * 17, y: site[1] + Math.floor(index / 3) * 17 };
  const outdoor = plazaWalkToOffice(origin, office, catalog);
  const indoor = officeWalkToStation(office, station);
  const blocked = !outdoor.length || !indoor.length;
  const route = prepareRobotRoute(blocked ? [isoToWorld(origin.x, origin.y)] : [...outdoor, ...indoor.slice(1)]);
  return {
    ...route,
    blocked,
    delay: (office.order - 1) * .082 + index * .13,
    duration: Math.max(1.2, route.length / CREW_SPEED),
    entry: blocked ? 0 : route.points[outdoor.length - 2].distance / route.length,
  };
}

function drawTravelingRobot(ctx, route, progress, options) {
  const { x, y, ...stride } = sampleRobotRoute(route, progress);
  drawWorkerRobot(ctx, x, y, { ...options, ...stride, walking: progress > 0 });
}

export function drawWorkerRobot(ctx, x, y, {
  state = OFFICE_STATES.IDLE, phase = 0, role, lod = 1, fine, motion = true, walking = false,
  direction = 1, errorFlash = false, walkDistance, heading, handTarget, mood, tablet = false, railTravel, workstation = false, carry = false, cheerPose = null,
}) {
  const inspector = role === 'inspector';
  const working = isOfficeWorking(state);
  const action = walking ? 'walk' : working ? (inspector ? 'inspect' : 'work') : 'idle';
  const signal = state === OFFICE_STATES.ERROR ? (errorFlash ? '#ffc1b6' : '#f4756d') : '#83f0df';

  drawPipo(ctx, x, y, {
    color: inspector ? 'yellow' : 'white',
    scale: (inspector ? 1.18 : workstation ? 1.04 : .92) * (lod === 0 ? 1.14 : 1),
    action, phase, motion, direction, signal, walkDistance, heading, handTarget, mood: cheerPose ? 'happy' : mood, tablet, railTravel, carry, cheerPose, detail: fine ?? (lod === 2 ? 1 : lod === 1 ? .35 : .14),
  });
}

export function drawSupervisorBot(ctx, x, y, {
  accent, working = false, isWalking = false, phase = 0, lod = 1, handoffPulse = 0, motion = true, direction = 1, walkDistance, heading, mood, tablet, handTarget, carry,
}) {
  drawWorkerRobot(ctx, x, y, {
    state: working || handoffPulse > 0 ? OFFICE_STATES.ACTIVE : OFFICE_STATES.IDLE,
    role: 'inspector', walking: isWalking, phase, lod, motion, direction, walkDistance, heading, mood, tablet, handTarget, carry,
  });
  if (handoffPulse <= 0) return;

  const radius = 10 + (1 - handoffPulse) * 24;
  ctx.save();
  ctx.strokeStyle = hexToRgba(accent, handoffPulse * .78);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.ellipse(x, y - 7, radius, radius * .55, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/**
 * Dibuja un material audiovisual tipado en tránsito (8 formas totalmente
 * diferenciadas que reflejan su contenido real).
 */
export function drawTypedMaterial(ctx, item, lod, timeSec) {
  const spec = MATERIAL_SPECS[item.kind] || MATERIAL_SPECS.remotion_asset;
  const x = item.x;
  const y = item.y;

  ctx.save();
  ctx.translate(x, y);

  if (lod === 0) ctx.scale(1.32, 1.32);

  // Halo suave detrás del material
  ctx.fillStyle = spec.glow;
  ctx.beginPath();
  ctx.arc(0, 0, 6.2, 0, Math.PI * 2);
  ctx.fill();

  switch (item.kind) {
    case 'script_sheet': {
      // Hoja holográfica inclinada con renglones luminosos
      ctx.rotate(item.angle * 0.25 - 0.14);
      ctx.fillStyle = 'rgba(14, 30, 48, 0.9)';
      ctx.strokeStyle = spec.color;
      ctx.lineWidth = 1;
      ctx.fillRect(-5.5, -7, 11, 14);
      ctx.strokeRect(-5.5, -7, 11, 14);
      ctx.fillStyle = '#bae6fd';
      ctx.fillRect(-3.6, -4.5, 7.2, 1.2);
      ctx.fillRect(-3.6, -1.5, 5.4, 1.2);
      ctx.fillRect(-3.6, 1.5, 6.6, 1.2);
      ctx.fillRect(-3.6, 4.2, 4.0, 1.2);
      break;
    }
    case 'audio_wave': {
      // Onda 3D / cinta espectral ámbar
      ctx.rotate(item.angle * 0.35);
      ctx.strokeStyle = spec.color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = -3; i <= 3; i++) {
        const bx = i * 2.5;
        const bh = 2.5 + Math.abs(Math.sin(timeSec * 12 + item.seed + i * 1.1)) * 5.2;
        ctx.moveTo(bx, -bh);
        ctx.lineTo(bx, bh);
      }
      ctx.stroke();
      break;
    }
    case 'storyboard_card': {
      // Tarjeta 9:16 con mini viñeta de encuadre
      ctx.fillStyle = '#0e2230';
      ctx.strokeStyle = spec.color;
      ctx.lineWidth = 1.1;
      ctx.fillRect(-4.8, -7.8, 9.6, 15.6);
      ctx.strokeRect(-4.8, -7.8, 9.6, 15.6);
      ctx.fillStyle = hexToRgba(spec.color, 0.45);
      ctx.fillRect(-3.2, -5.8, 6.4, 6.8);
      ctx.fillStyle = '#ecfeff';
      ctx.beginPath();
      ctx.arc(0, -3.2, 1.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(-3.2, 2.8, 6.4, 1.2);
      ctx.fillRect(-3.2, 5.0, 4.2, 1.1);
      break;
    }
    case 'flow_clip': {
      // Tira de película perforada con 3 fotogramas
      ctx.rotate(item.angle * 0.45);
      ctx.fillStyle = '#1d1433';
      ctx.strokeStyle = spec.color;
      ctx.lineWidth = 1;
      ctx.fillRect(-9.5, -5.5, 19, 11);
      ctx.strokeRect(-9.5, -5.5, 19, 11);
      ctx.fillStyle = hexToRgba('#ddd6fe', 0.72);
      ctx.fillRect(-7.2, -3.1, 4.2, 6.2);
      ctx.fillRect(-2.1, -3.1, 4.2, 6.2);
      ctx.fillRect(3.0, -3.1, 4.2, 6.2);
      // Perforaciones
      ctx.fillStyle = '#090b12';
      for (let i = -7; i <= 7; i += 3.5) {
        ctx.fillRect(i, -4.8, 1.4, 1);
        ctx.fillRect(i, 3.8, 1.4, 1);
      }
      break;
    }
    case 'montage_segment': {
      // Segmento de timeline con empalme y marca de sincronización
      ctx.rotate(item.angle * 0.35);
      ctx.fillStyle = '#0f2922';
      ctx.strokeStyle = spec.color;
      ctx.lineWidth = 1.1;
      ctx.fillRect(-9, -4.5, 18, 9);
      ctx.strokeRect(-9, -4.5, 18, 9);
      ctx.fillStyle = spec.color;
      ctx.fillRect(-7.5, -2.5, 6.5, 2.2);
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(-7.5, 0.8, 15, 1.6);
      ctx.fillStyle = '#a7f3d0';
      ctx.fillRect(0.8, -2.5, 6.5, 2.2);
      break;
    }
    case 'direction_cue': {
      // Prisma marcador de corte / polaridad
      ctx.rotate(timeSec * 3.5 + item.seed);
      ctx.fillStyle = 'rgba(42, 16, 36, 0.92)';
      ctx.strokeStyle = spec.color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0, -7.2);
      ctx.lineTo(6.6, 0);
      ctx.lineTo(0, 7.2);
      ctx.lineTo(-6.6, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fbcfe8';
      ctx.beginPath();
      ctx.arc(0, 0, 2, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'remotion_asset': {
      // 3 capas transparentes apiladas en perspectiva (componentes/cutouts)
      for (let layer = 2; layer >= 0; layer--) {
        const off = (layer - 1) * 2.8;
        ctx.fillStyle = hexToRgba(spec.color, 0.22 + (2 - layer) * 0.14);
        ctx.strokeStyle = layer === 0 ? '#dbeafe' : spec.color;
        ctx.lineWidth = 0.9;
        ctx.fillRect(-5.5 + off, -5.5 - off * 0.7, 11, 8.5);
        ctx.strokeRect(-5.5 + off, -5.5 - off * 0.7, 11, 8.5);
      }
      break;
    }
    case 'render_frame':
    default: {
      // Paquete de fotograma final 9:16 con estela coral energética
      ctx.fillStyle = '#2d120c';
      ctx.strokeStyle = spec.color;
      ctx.lineWidth = 1.3;
      ctx.fillRect(-5.2, -8.2, 10.4, 16.4);
      ctx.strokeRect(-5.2, -8.2, 10.4, 16.4);
      ctx.fillStyle = '#ffedd5';
      ctx.fillRect(-3.2, -6.0, 6.4, 8.4);
      ctx.fillStyle = spec.color;
      ctx.fillRect(-3.2, 3.6, 6.4, 2.4);
      break;
    }
  }

  ctx.restore();
}

/**
 * Administra el ciclo de vida animado de robots, caminatas de supervisores
 * y el pool de materiales tipados en vuelo.
 */
export class FactoryEntitySystem {
  constructor(orchestrator, { onMaterialLanded = null } = {}) {
    this.orchestrator = orchestrator;
    this.onMaterialLanded = onMaterialLanded;
    this.supervisorWalks = []; // pase de posta en curso
    this.materials = []; // pool de materiales en vuelo (<= MAX_LIVE_MATERIALS)
    this._materialIdSeq = 1;
    this._followedMaterialId = null;
    this.crewElapsed = null;
    this.operationTime = 0;
    this.crews = new Map();
  }

  reset() {
    this.supervisorWalks = [];
    this.materials = [];
    this._followedMaterialId = null;
    this.crewElapsed = null;
    this.operationTime = 0;
    this.crews.clear();
  }

  crewFor(office) {
    if (!this.crews.has(office.id)) {
      const stations = office.id === 'montage_edit' ? getMontageRestStations(office)
        : OFFICE_ARCHITECTURE[office.id] ? themedRestStations(office)
          : { workers: WORKSTATION_SLOTS, supervisor: SUPERVISOR_STATION };
      const { minX, minY } = getOfficeFootprint(office);
      const routeBetween = (a, b) => prepareRobotRoute(officeWalkToStation(office, b,
        { gx: minX + a.u * office.gw, gy: minY + a.v * office.gh }));
      const workStations = OFFICE_ARCHITECTURE[office.id] ? themedWorkStations(office).workers : null;
      const targets = [{ u: 1.29 / office.gw, v: 1.83 / office.gh }, { u: 3.12 / office.gw, v: 1.25 / office.gh }];
      const workers = stations.workers.map((station, index) => crewRoute(office, index, station, this.orchestrator.catalog));
      const supervisor = crewRoute(office, 7, stations.supervisor, this.orchestrator.catalog);
      // Reserve the indoor aisle until the preceding robot reaches its rest dock.
      if (OFFICE_ARCHITECTURE[office.id]) {
        let nextCrossing = 0;
        for (const route of [supervisor, ...workers]) {
          if (route.blocked) continue;
          const toDoor = route.entry * route.duration;
          route.delay = Math.max(route.delay, nextCrossing - toDoor);
          nextCrossing = route.delay + route.duration + .16;
        }
      }
      let taskRoutes;
      let dispatchStops;
      if (workStations) {
        const delivery = { u: 3.55 / office.gw, v: 3.12 / office.gh };
        const legs = [routeBetween(workStations[1], targets[1]), routeBetween(targets[1], delivery),
          routeBetween(delivery, workStations[1])];
        const carrier = legs.every(leg => leg.length > 0)
          ? prepareRobotRoute(legs.flatMap((leg, index) => index ? leg.waypoints.slice(1) : leg.waypoints))
          : prepareRobotRoute([]);
        if (carrier.length) dispatchStops = {
          pickup: legs[0].length / carrier.length,
          deposit: (legs[0].length + legs[1].length) / carrier.length,
        };
        taskRoutes = [routeBetween(workStations[0], targets[0]), carrier];
      }
      this.crews.set(office.id, {
        spec: office,
        stations: stations.workers,
        workRoutes: workStations?.map((station, index) => routeBetween(stations.workers[index], station)),
        taskRoutes,
        dispatchStops,
        workers,
        supervisor,
      });
    }
    return this.crews.get(office.id);
  }

  pavilionCrewPose(crew, index, timeSec, motion, working) {
    const route = crew.workRoutes[index];
    if (!route.length) return null;
    const transition = crew.workTransition ??= { active: false, since: timeSec, progress: 0, task: [0, 0], returnTask: [0, 0], delay: 0 };
    const step = at => Math.max(0, Math.min(1, transition.progress +
      Math.max(0, at - transition.since - transition.delay) * (transition.active ? .66 : -.72)));
    if (working !== transition.active) {
      transition.progress = step(timeSec);
      transition.since = timeSec;
      transition.active = working;
      transition.returnTask = working ? [0, 0] : [...transition.task];
      transition.returnEnds = transition.returnTask.map((progress, worker) => worker === 1 && progress > .5 ? 1 : 0);
      transition.delay = Math.max(...transition.returnTask.map((progress, worker) => {
        const distance = Math.abs(transition.returnEnds[worker] - progress) * (crew.taskRoutes[worker]?.length ?? 0);
        return distance < .10 ? 0 : Math.max(.30, distance / 65);
      }));
    }
    const task = crew.taskRoutes[index];
    if (motion && !working && transition.delay && timeSec - transition.since < transition.delay && task?.length) {
      const start = transition.returnTask[index];
      const finish = transition.returnEnds[index];
      const progress = start + (finish - start) * easeRatio(rampBetween(timeSec, transition.since, transition.since + transition.delay));
      return { ...sampleRobotRoute(task, progress, finish < start), walking: Math.abs(finish - progress) > .001, mood: 'focused' };
    }
    const fraction = motion ? step(timeSec) : Number(working);
    const eased = fraction * fraction * (3 - 2 * fraction);
    const waiting = !working && fraction === 0;
    const pose = sampleRobotRoute(route, eased, !working);
    if (fraction < 1 || !working) {
      transition.task[index] = 0;
      return { ...pose, walking: motion && fraction > 0 && fraction < 1, mood: waiting ? 'sleep' : 'focused' };
    }
    if (!motion || !task?.length) return { ...pose, mood: 'focused', atWork: true };
    const local = Math.max(0, timeSec - transition.since - 1.55) % PAVILION_CYCLE;
    const activity = pavilionTaskPose(crew, index, local);
    if (!activity) return { ...pose, mood: 'focused', atWork: true };
    transition.task[index] = activity.progress;
    return { ...activity, mood: 'focused', atWork: true, operationTime: local };
  }

  pavilionMaterial(crew, timeSec) {
    const transition = crew.workTransition;
    if (!transition?.active) return null;
    timeSec = Math.min(timeSec, crew.pavilionStopAt ?? timeSec);
    const elapsed = timeSec - transition.since - 1.55;
    if (elapsed < 0) return null;
    const spec = crew.spec;
    const recipe = PAVILION_PROCESS[spec.id];
    if (!recipe || !crew.taskRoutes.every(route => route.length > 0)) return null;
    const phase = elapsed % PAVILION_CYCLE;
    const { minX, minY } = getOfficeFootprint(spec);
    const input = worldToIso(minX + 1.24, minY + .64, 13.5);
    const intake = worldToIso(spec.cx - .54, spec.cy - .26, recipe.contactZ);
    const work = worldToIso(spec.cx - .08, spec.cy - .23, recipe.contactZ + .35);
    const result = worldToIso(spec.cx + .43, spec.cy - .25, recipe.outputZ);
    const module = getOfficeDispatchModule(spec);
    const outlet = worldToIso(module.x + module.w * .43, module.y + module.d * .35, module.height + .35);
    const pointLerp = (a, b, t) => ({
      x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t,
    });
    const carried = (index, from, to, lift, start, end, release, kind) => {
      const actor = pavilionTaskPose(crew, index, phase);
      const length = Math.hypot(actor.heading.x, actor.heading.y);
      const offset = length > .001 ? actor.heading.x / length * 6.4 : actor.direction * 6.4;
      const palm = { x: actor.x + offset, y: actor.y - 8.8 };
      const grip = phase < start ? easeRatio(rampBetween(phase, lift, start))
        : 1 - easeRatio(rampBetween(phase, end, release));
      return {
        point: pointLerp(phase < start ? from : to, palm, grip),
        owner: index, kind, opacity: 1,
        moving: phase > start && phase < end,
        grip: Math.min(1, grip * 2.7),
      };
    };
    if (phase < .30) return { point: input, kind: recipe.input, opacity: 1, place: 'input' };
    if (phase < 2.36) return carried(0, input, intake, .30, .70, 1.96, 2.36, recipe.input);
    if (phase < 3.64) return {
      point: pointLerp(intake, work, easeRatio(rampBetween(phase, 2.36, 3.47))),
      kind: recipe.input, opacity: 1, place: 'machine', processing: true, owner: null,
    };
    if (phase < 4.78) return {
      point: pointLerp(work, result, easeRatio(rampBetween(phase, 3.64, 4.38))),
      kind: spec.materialType, previousKind: recipe.input, shapeMix: easeRatio(rampBetween(phase, 3.64, 3.94)), opacity: 1, place: 'machine',
    };
    if (phase < 7.12) return carried(1, result, outlet, 4.78, 5.24, 6.63, 7.12, spec.materialType);
    return {
      point: pointLerp(outlet, getOfficeTransmitter(spec), easeRatio(rampBetween(phase, 7.12, PAVILION_DEPOSIT))),
      kind: spec.materialType, opacity: 1 - easeRatio(rampBetween(phase, 7.83, 8.57)), place: 'emitter',
    };
  }

  drawPavilionMaterial(ctx, material, timeSec, scale = material?.processing ? .56 : .64) {
    if (!material || material.opacity <= .005) return;
    ctx.save();
    ctx.translate(material.point.x, material.point.y);
    ctx.scale(scale, scale);
    ctx.globalAlpha *= material.opacity;
    const alpha = ctx.globalAlpha;
    if (material.previousKind && material.previousKind !== material.kind && material.shapeMix < 1) {
      ctx.globalAlpha = alpha * (1 - material.shapeMix);
      drawTypedMaterial(ctx, { kind: material.previousKind, x: 0, y: 0, seed: 2, angle: 0 }, 2, timeSec);
      ctx.globalAlpha = alpha * material.shapeMix;
    }
    drawTypedMaterial(ctx, { kind: material.kind, x: 0, y: 0, seed: material.seed ?? 2, angle: 0 }, 2, timeSec);
    ctx.restore();
  }

  montageCrewReady(motion) {
    const office = this.orchestrator.offices.get('montage_edit');
    if (!office) return false;
    const crew = this.crewFor(office.spec);
    return [...crew.workers, crew.supervisor].every(route => this.crewProgress(route, motion) >= 1);
  }

  dispatchCrews() {
    this.crewElapsed ??= 0;
  }

  crewProgress(route, motion = true) {
    if (this.crewElapsed === null || route.blocked) return 0;
    if (!motion) return 1;
    return Math.min(1, Math.max(0, (this.crewElapsed - route.delay) / route.duration));
  }

  officeDoorOpening(office, motion) {
    if (!motion || this.crewElapsed === null) return 0;
    const crew = this.crewFor(office);
    const routes = [...crew.workers.slice(0, office.baseWorkers), crew.supervisor];
    let opening = 0;
    for (const route of routes) {
      if (route.blocked) continue;
      const elapsed = this.crewElapsed - route.delay - route.entry * route.duration;
      if (elapsed >= -.46 && elapsed <= .50) {
        const t = Math.min(1, (elapsed + .46) / .29, (.50 - elapsed) / .28);
        opening = Math.max(opening, t * t * (3 - 2 * t));
      }
    }
    return opening;
  }

  hasCurrentDelivery(material) {
    const office = this.orchestrator.offices.get(material.officeId);
    return Boolean(office) && office.deliveryRevision === material.deliveryRevision;
  }

  visibleMaterials() {
    return this.materials.filter(material =>
      material.visible && material.t > 0 && material.t < 1 && this.hasCurrentDelivery(material));
  }

  pendingDeliveryOfficeIds() {
    return new Set(this.materials.filter(material => this.hasCurrentDelivery(material)).map(material => material.officeId));
  }

  localDispatchOfficeIds() {
    return new Set(this.materials.filter(item => isLocalDispatch(item) &&
      this.hasCurrentDelivery(item)).map(item => item.officeId));
  }

  pendingCountForOffice(officeId) {
    let total = 0;
    for (const item of this.materials) {
      if (item.officeId === officeId && this.hasCurrentDelivery(item) && !item.released) {
        total += 1;
      }
    }
    return total;
  }

  get hasPendingDeliveries() {
    return this.materials.some(material => this.hasCurrentDelivery(material));
  }

  spawnSupervisorHandoff(fromOfficeId, toOfficeId) {
    const fromOffice = this.orchestrator.offices.get(fromOfficeId)?.spec;
    const toOffice = this.orchestrator.offices.get(toOfficeId)?.spec;
    if (!fromOffice || !toOffice) return;

    const outdoor = plazaWalkBetweenOffices(fromOffice, toOffice, this.orchestrator.catalog);
    const baseStation = fromOffice.id === 'montage_edit' ? getMontageRestStations(fromOffice).supervisor
      : OFFICE_ARCHITECTURE[fromOffice.id] ? themedRestStations(fromOffice).supervisor : SUPERVISOR_STATION;
    const fromIndoor = officeWalkToStation(fromOffice, baseStation);
    const toStation = toOffice.id === 'montage_edit' || OFFICE_ARCHITECTURE[toOffice.id] ? { u: .83, v: .62 } : { u: .73, v: .79 };
    const toIndoor = officeWalkToStation(toOffice, toStation);
    if (!outdoor.length || !fromIndoor.length || !toIndoor.length) return;

    const route = prepareRobotRoute([...fromIndoor.slice().reverse(), ...outdoor.slice(1), ...toIndoor.slice(1)]);
    this.supervisorWalks.push({
      id: `walk_${fromOfficeId}_${toOfficeId}_${Date.now()}`,
      fromOfficeId,
      toOfficeId,
      accent: fromOffice.accent,
      ...route,
      fromExit: route.points[fromIndoor.length].distance / route.length,
      toEntry: route.points[fromIndoor.length + outdoor.length - 3].distance / route.length,
      progress: 0,
      phase: 'queued',
      handoffTimer: 0,
      speed: SUPERVISOR_SPEED / route.length,
    });
  }

  /**
   * Emite miniaturas audiovisuales por aire, con separación en el mismo emisor.
   */
  spawnMaterialBurst(officeId, { count = 4, materialKind = null, targetTrack = null, meta = null } = {}) {
    const officeNode = this.orchestrator.offices.get(officeId);
    if (!officeNode || !isOfficeWorking(officeNode.state) || this.orchestrator.completedDeliverable) return;
    this.materials = this.materials.filter(material => this.hasCurrentDelivery(material));
    const spec = officeNode.spec;
    const resolvedKind = materialKind || spec.materialType;
    const matSpec = MATERIAL_SPECS[resolvedKind] || MATERIAL_SPECS.remotion_asset;
    const flight = buildWirelessFlight(spec, ASSEMBLY_DOCK);
    const resolvedTrack = targetTrack || flight.port?.trackId || matSpec.targetTrack || spec.targetTrack;

    // Velocidad ágil y uniforme por carril (en px/seg -> fracción t/seg) para evitar adelantamientos y choques
    const pxSpeed = Math.max(275 + (spec.channel || 0) * 15, flight.totalLength / 2.25);
    const speedT = pxSpeed / flight.totalLength;
    // Reserve space on the lane before the emitter starts preparing the next packet.
    const gapT = Math.max(speedT * .66, 1 / MAX_VISIBLE_PER_OFFICE + speedT * .04);

    // Calcular posición t del paquete más retrasado actualmente en este carril
    let tailT = Infinity;
    for (const existing of this.materials) {
      if (existing.officeId !== officeId) continue;
      tailT = Math.min(tailT, existing.t);
    }
    const prepT = .52 * speedT;
    const nextStartT = Math.min(-prepT, tailT - gapT);

    const available = MAX_LIVE_MATERIALS - this.materials.length;
    const safeCount = Math.min(available, 20, Math.max(1, count));
    for (let i = 0; i < safeCount; i++) {
      const startT = nextStartT - i * gapT;
      const startPt = flight.points[0];
      this.materials.push({
        id: this._materialIdSeq++,
        officeId,
        deliveryRevision: officeNode.deliveryRevision,
        kind: resolvedKind,
        targetTrack: resolvedTrack,
        sceneId: meta?.sceneId || null,
        color: matSpec.color,
        points: flight.points,
        flight,
        t: startT,
        released: false,
        speed: speedT,
        gap: gapT,
        x: startPt.x,
        y: startPt.y,
        altitude: startPt.altitude,
        angle: 0,
        seed: (this._materialIdSeq * 1.7) % 100,
      });
    }
  }

  preparingPacket(officeId) {
    for (const item of this.materials) {
      if (item.officeId !== officeId || !item.released || item.t > 0 || !this.hasCurrentDelivery(item)) continue;
      const seconds = -item.t / item.speed;
      if (seconds <= .52) return { item, progress: Math.min(1, .001 + 1 - seconds / .52) };
    }
    return null;
  }

  dispatchPreparation(officeId) {
    return this.preparingPacket(officeId)?.progress ?? 0;
  }

  drawPreparingPacket(ctx, packet, timeSec) {
    const { item, progress } = packet;
    const point = item.points[0];
    this.drawPavilionMaterial(ctx, { kind: item.kind, seed: item.seed,
      point: { x: point.x, y: point.y + (1 - easeRatio(progress)) * 2 },
      opacity: .35 + .65 * easeRatio(progress) }, timeSec);
  }

  montageElapsed(crew, motion = true) {
    if (!motion) return 0;
    if (crew.montageSettled !== undefined) return crew.montageSettled;
    const elapsed = this.operationTime - (crew.montageStarted ?? this.operationTime);
    return elapsed * 1.9;
  }

  montageVisualWork(node, detail, timeSec, motion) {
    const crew = this.crewFor(node.spec);
    const close = motion ? this.montageReturnTiming(crew) : null;
    if (close) return getMontageReturn(node, detail, timeSec, true, close.elapsed, close.restTravel);
    // The last packet can land after the crew was advanced for this frame.
    const presentation = motion && crew.montageStarted != null && !isOfficeWorking(node.state)
      ? { ...node, state: OFFICE_STATES.FINALIZING } : node;
    return getMontageWork(presentation, detail, timeSec, motion, this.montageElapsed(crew, motion), true);
  }

  montageReturnTiming(crew) {
    const data = crew.montageReturn;
    if (!data) return null;
    const age = this.operationTime - data.at;
    const restTravel = age - data.tail;
    if (restTravel >= MONTAGE_WAKE_DURATION) return null;
    return { elapsed: data.elapsed + Math.min(age, data.tail), restTravel };
  }

  advanceOfficeOperations(dtSec) {
    this.operationTime += dtSec;
    const queued = new Map();
    const dispatching = new Set();
    for (const material of this.materials) {
      if (!this.hasCurrentDelivery(material)) continue;
      if (isLocalDispatch(material)) dispatching.add(material.officeId);
      if (material.released) continue;
      if (!queued.has(material.officeId)) queued.set(material.officeId, []);
      queued.get(material.officeId).push(material);
    }
    for (const node of this.orchestrator.offices.values()) {
      const waiting = queued.get(node.id);
      const active = isOfficeWorking(node.state);
      const busy = active || dispatching.has(node.id);
      const finishing = !active && busy && !waiting?.length;
      if (!busy && !this.crews.has(node.id)) continue;
      const crew = this.crewFor(node.spec);
      const ready = [...crew.workers, crew.supervisor].every(route => this.crewProgress(route) >= 1);
      const working = busy && ready;
      let cycle;
      if (node.id === 'montage_edit') {
        if (working) {
          crew.montageReturn = null;
          if (!finishing) {
            crew.montageStopAt = undefined;
            crew.montageSettled = undefined;
          }
          crew.montageStarted ??= this.operationTime;
          const elapsed = this.montageElapsed(crew);
          if (finishing) {
            const cycleEnd = MONTAGE_WAKE_DURATION + (Math.max(0, crew.lastDeposit ?? 0) + 1) * MONTAGE_CYCLE - .025;
            crew.montageStopAt ??= Math.max(elapsed, cycleEnd);
            crew.montageSettled = elapsed >= crew.montageStopAt ? crew.montageStopAt : undefined;
          }
        } else {
          if (crew.montageStarted !== null && crew.montageStarted !== undefined && crew.lastDeposit >= 0) {
            const elapsed = this.montageElapsed(crew);
            const cycleEnd = MONTAGE_WAKE_DURATION + (crew.lastDeposit + 1) * MONTAGE_CYCLE - .025;
            const tail = Math.max(0, cycleEnd - elapsed);
            crew.montageReturn = { at: this.operationTime, elapsed, tail };
          }
          crew.montageStarted = null;
        }
        cycle = Math.floor((this.montageElapsed(crew) - MONTAGE_DEPOSIT) / MONTAGE_CYCLE);
      } else if (crew.workRoutes) {
        const rate = 2.8;
        if (finishing && working && crew.lastDeposit >= 0 && crew.workTransition?.active) {
          const normalElapsed = (this.operationTime - crew.workTransition.since) * rate - 1.55;
          const endOfTurn = (Math.floor(Math.max(0, normalElapsed) / PAVILION_CYCLE) + 1) * PAVILION_CYCLE - .025;
          crew.pavilionStopAt ??= crew.workTransition.since + (1.55 + endOfTurn) / rate;
        } else crew.pavilionStopAt = undefined;
        const poseTime = Math.min(this.operationTime, crew.pavilionStopAt ?? this.operationTime);
        crew.workPoses = crew.workRoutes.map((_, index) => this.pavilionCrewPose(crew, index, poseTime, true, working));
        const elapsed = (poseTime - crew.workTransition.since) * rate - 1.55;
        cycle = Math.floor((elapsed - PAVILION_DEPOSIT) / PAVILION_CYCLE);
      }
      if (!working) {
        crew.lastDeposit = -1;
        continue;
      }
      if (cycle >= 0 && cycle > (crew.lastDeposit ?? -1)) {
        crew.lastDeposit = cycle;
        const batch = waiting?.slice(0, DISPATCH_BATCH_SIZE) ?? [];
        if (batch.length) {
          let tail = Infinity;
          for (const item of this.materials) {
            if (item.officeId === node.id && item.released && this.hasCurrentDelivery(item)) tail = Math.min(tail, item.t);
          }
          for (const material of batch) {
            material.t = Math.min(-.52 * material.speed, tail - material.gap);
            material.released = true;
            material.depositCycle = cycle;
            tail = material.t;
          }
        }
      }
    }
  }

  pickMaterialToFollow() {
    if (this._followedMaterialId) {
      const existing = this.materials.find((m) => m.id === this._followedMaterialId && m.t >= 0 && m.t < 1 && this.hasCurrentDelivery(m));
      if (existing) return existing;
    }
    const candidates = this.visibleMaterials().filter(m => m.t >= .05 && m.t < .72);
    if (candidates.length === 0) return null;
    const chosen = candidates[Math.floor(candidates.length * 0.5)];
    this._followedMaterialId = chosen.id;
    return chosen;
  }

  followMaterial(material) {
    this._followedMaterialId = material.id;
  }

  clearFollowMaterial() {
    this._followedMaterialId = null;
  }

  update(dtSec) {
    if (this.crewElapsed === null && (this.hasPendingDeliveries ||
      (!this.orchestrator.completedDeliverable && [...this.orchestrator.offices.values()].some(office =>
        isOfficeWorking(office.state))))) this.dispatchCrews();
    if (this.crewElapsed !== null) this.crewElapsed += dtSec;

    // 1. Actualizar caminatas de supervisores (pase de posta)
    for (let i = this.supervisorWalks.length - 1; i >= 0; i--) {
      const walk = this.supervisorWalks[i];
      if (walk.phase === 'queued') {
        const office = this.orchestrator.offices.get(walk.fromOfficeId);
        if (!office) {
          this.supervisorWalks.splice(i, 1);
          continue;
        }
        const crewRoute = this.crewFor(office.spec).supervisor;
        if (crewRoute.blocked) {
          this.supervisorWalks.splice(i, 1);
          continue;
        }
        const busy = this.supervisorWalks.some((other, index) => other !== walk &&
          other.fromOfficeId === walk.fromOfficeId && (other.phase !== 'queued' || index < i));
        const dispatching = this.materials.some(material => material.officeId === walk.fromOfficeId &&
          isLocalDispatch(material) && this.hasCurrentDelivery(material));
        if (busy || dispatching || this.crewProgress(crewRoute) < 1) continue;
        walk.phase = 'outbound';
      }
      if (walk.phase === 'outbound') {
        walk.progress += dtSec * walk.speed;
        if (walk.progress >= 1) {
          walk.progress = 1;
          walk.phase = 'handoff';
          walk.handoffTimer = 0.75;
        }
      } else if (walk.phase === 'handoff') {
        walk.handoffTimer -= dtSec;
        if (walk.handoffTimer <= 0) {
          walk.phase = 'returning';
        }
      } else {
        walk.progress -= dtSec * (walk.speed * 1.15);
        if (walk.progress <= 0) {
          this.supervisorWalks.splice(i, 1);
        }
      }
    }

    this.advanceOfficeOperations(dtSec);

    // 2. Actualizar las miniaturas visibles durante el vuelo.
    for (let i = this.materials.length - 1; i >= 0; i--) {
      const m = this.materials[i];
      if (!this.hasCurrentDelivery(m)) {
        if (m.id === this._followedMaterialId) this._followedMaterialId = null;
        this.materials.splice(i, 1);
        continue;
      }
      if (!m.released) continue;
      const office = this.orchestrator.offices.get(m.officeId);
      if (m.t <= 0 && this.crewElapsed !== null && office) {
        const entry = this.crewFor(office.spec).workers[0];
        if (!entry.blocked && this.crewProgress(entry) < 1) continue;
      }
      const queued = m.t <= 0;
      m.t += dtSec * m.speed;
      if (m.t >= 1) {
        const followed = this._followedMaterialId === m.id;
        if (followed) this._followedMaterialId = null;
        this.onMaterialLanded?.({
          officeId: m.officeId,
          trackId: m.targetTrack,
          color: m.color,
          kind: m.kind,
          seed: m.seed,
          sceneId: m.sceneId,
          visible: Boolean(m.visible),
          followed,
        });
        this.materials.splice(i, 1);
        continue;
      }
      if (m.t >= 0) {
        if (queued && m.t > 0) {
          m.visible = true;
        }
        const t = Math.max(0, Math.min(1, m.t));
        const sample = sample2DPolyline(m.points, flightGlide(t), m.flight);
        m.x = sample.x;
        m.y = sample.y;
        m.angle = sample.angle;
        m.altitude = sample.altitude;
      }
    }
  }

  /**
   * Dibuja los robots operadores y el supervisor en base dentro de una oficina.
   */
  drawOfficeCharacters(ctx, officeNode, lod, timeSec, motion, level, behindTable, montageWork, drawables) {
    const spec = officeNode.spec;
    const fp = getOfficeFootprint(spec);
    const isActive = isOfficeWorking(officeNode.state);
    const isError = officeNode.state === OFFICE_STATES.ERROR;
    const errorFlash = Math.sin(timeSec * 4.2) > 0;
    const crew = this.crewFor(spec);
    const count = Math.max(1, Math.min(crew.workers.length, officeNode.activeWorkers || spec.baseWorkers));
    const payload = isActive ? this.materials.find(material => material.officeId === officeNode.id && material.t >= 0 && material.t < .16 && this.hasCurrentDelivery(material)) : null;
    const tableDepth = worldToIso(spec.cx, spec.cy).y;
    const table = getOfficeWorktableBounds(spec);
    const worktop = worldToIso(spec.cx - .12, table.maxY + .20);
    const isInLayer = position => drawables || (position.y < tableDepth) === behindTable;
    const drawAt = (position, draw) => {
      if (drawables) drawables.push({ position, depth: position.y, draw });
      else draw();
    };

    for (let i = 0; i < count; i++) {
      const slot = crew.stations[i];
      const route = crew.workers[i];
      const progress = this.crewProgress(route, motion);
      if (route.blocked || progress < route.entry) continue;
      const options = {
        state: officeNode.state, phase: timeSec + i * 1.37, role: slot.role, lod, motion,
        fine: level?.fine, errorFlash: isError && errorFlash,
      };
      if (progress < 1) {
        const pos = sampleRobotRoute(route, progress);
        if (isInLayer(pos)) drawAt(pos, () => drawWorkerRobot(ctx, pos.x, pos.y, { ...options, ...pos, walking: true }));
        continue;
      }

      const home = worldToIso(fp.minX + slot.u * spec.gw, fp.minY + slot.v * spec.gh);
      if (montageWork) {
        const actor = montageWork.operators[i] ?? home;
        if (!isInLayer(actor)) continue;
        drawAt(actor, () => {
          drawWorkerRobot(ctx, actor.x, actor.y, { ...options, ...actor, workstation: true, mood: actor.mood ?? montageWork.mood });
          const clip = montageWork.clips[i];
          if (clip?.owner === i) drawMontageClip(ctx, clip.point, i, montageWork.detail);
        });
        continue;
      }
      if (crew.workRoutes) {
        const ready = [...crew.workers, crew.supervisor].every(entry => this.crewProgress(entry, motion) >= 1);
        const actor = (motion ? crew.workPoses?.[i] : null) ?? home;
        if (!isInLayer(actor)) continue;
        const material = motion && isActive && ready ? this.pavilionMaterial(crew, this.operationTime) : null;
        const holding = material?.owner === i;
        const workingPiece = material?.processing && i === 0;
        const target = holding || workingPiece ? material.point : null;
        drawAt(actor, () => {
          drawWorkerRobot(ctx, actor.x, actor.y, {
            ...options, ...actor, carry: Boolean(holding && material.moving),
            direction: target && !actor.walking ? (target.x < actor.x ? -1 : 1) : actor.direction,
            handTarget: target && (holding || !actor.walking) && level?.activity > .01
              ? { ...target, grip: holding ? material.grip : .62 + Math.sin(timeSec * 6) * .2 } : null,
          });
          if (holding) this.drawPavilionMaterial(ctx, material, timeSec);
        });
        continue;
      }
      const carrying = slot.role === 'carrier' && Boolean(payload);
      const delivery = carrying ? Math.sin(Math.PI * payload.t / .16) ** 2 : 0;
      const moving = carrying && motion && delivery > 0;
      const reach = { x: worktop.x - home.x, y: worktop.y - home.y };
      const returning = payload?.t > .08;
      const sign = returning ? -1 : 1;
      const pos = moving ? { x: home.x + reach.x * delivery, y: home.y + reach.y * delivery } : home;
      if (!isInLayer(pos)) continue;
      drawWorkerRobot(ctx, pos.x, pos.y, {
        ...options, walking: moving, direction: moving ? (reach.x * sign < 0 ? -1 : 1) : (slot.u > .5 ? -1 : 1),
        heading: { x: reach.x * sign, y: reach.y * sign },
        walkDistance: Math.hypot(reach.x, reach.y) * (returning ? 1 - delivery : delivery),
      });
      if (carrying && level?.activity > .01) {
        ctx.save();
        ctx.translate(pos.x + 8, pos.y - 9);
        ctx.scale(.48, .48);
        ctx.globalAlpha *= level.activity * delivery;
        drawTypedMaterial(ctx, { kind: payload.kind, seed: payload.seed, x: 0, y: 0, angle: 0 }, 1, timeSec);
        ctx.restore();
      }
    }

    const isOutWalking = this.supervisorWalks.some(walk => walk.fromOfficeId === officeNode.id && walk.phase !== 'queued');
    const progress = this.crewProgress(crew.supervisor, motion);
    if (!crew.supervisor.blocked && !isOutWalking && progress >= crew.supervisor.entry) {
      const actor = progress === 1 ? montageWork?.inspector : null;
      const pos = actor ?? sampleRobotRoute(crew.supervisor, progress);
      if (isInLayer(pos)) drawAt(pos, () => {
        drawSupervisorBot(ctx, pos.x, pos.y, {
          ...pos, accent: spec.accent, working: isActive, isWalking: progress < 1 || Boolean(actor?.walking),
          phase: timeSec + spec.order, lod, motion,
          direction: actor?.direction ?? (montageWork ? -1 : 1),
          mood: progress === 1 ? (actor?.mood ?? montageWork?.mood ?? (crew.workRoutes && !isActive ? 'sleep' : undefined)) : undefined,
          handTarget: actor?.handTarget, carry: actor?.carry,
          tablet: progress === 1 && !actor?.walking && !actor?.carry && !actor?.handTarget && Boolean(montageWork?.detail > .1 && isActive),
        });
        if (actor && montageWork.batch?.place === 'hands') drawMontageBatch(ctx, montageWork.batch);
      });
    }
    if (motion) this.drawWalkingSupervisors(ctx, lod, timeSec, officeNode.id, isInLayer, drawAt);
  }

  drawPlazaCrews(ctx, offices, lod, timeSec, motion) {
    for (const { spec, activeWorkers } of offices) {
      const crew = this.crewFor(spec);
      const count = Math.min(crew.workers.length, activeWorkers || spec.baseWorkers);
      for (const [i, route] of crew.workers.slice(0, count).entries()) {
        const progress = this.crewProgress(route, motion);
        if (!route.blocked && progress >= route.entry) continue;
        drawTravelingRobot(ctx, route, progress, {
          phase: timeSec + i, role: crew.stations[i].role, lod, motion,
        });
      }
      const progress = this.crewProgress(crew.supervisor, motion);
      if (!crew.supervisor.blocked && progress >= crew.supervisor.entry) continue;
      const pos = sampleRobotRoute(crew.supervisor, progress);
      drawSupervisorBot(ctx, pos.x, pos.y, {
        ...pos, accent: spec.accent, isWalking: progress > 0, phase: timeSec + spec.order, lod, motion,
      });
    }
  }

  drawRestingRobots(ctx, lod, timeSec, motion, isVisible) {
    for (const { x, y, flip, rider, kind } of PLAZA_FURNITURE) {
      if (!rider || !isVisible(x, y, 40)) continue;
      const curved = kind === 'curvedSeat';
      const seatX = curved ? x + (flip ? 10 : -10) : x;
      drawPipo(ctx, seatX, y - (curved ? 3 : 4), {
        action: 'sit', color: rider === 'supervisor' ? 'yellow' : 'white',
        direction: flip ? 1 : -1, scale: 1.07, detail: lod === 2 ? 1 : .36, phase: timeSec + x, motion,
      });
    }
    const [x, y] = PLAZA_CHARGING_PADS[1];
    if (isVisible(x, y, 40)) {
      drawPipo(ctx, x, y - 3, { color: 'yellow', signal: '#5feaff', scale: 1.07,
        detail: lod === 2 ? 1 : .36, phase: timeSec, motion });
    }
  }

  drawControlOperators(ctx, lod, { working, timeSec, motion, deliveryAge = null }) {
    const pose = motion && deliveryAge !== null ? getCheerPose(deliveryAge) : null;
    const cheerPose = pose && (pose.arms > 0 || pose.jump > 0) ? pose : null;
    const { x, y } = ASSEMBLY_CONSOLE;
    const stations = [[x - 63, y + 14], [x + 62, y + 17]];
    for (const [i, [sx, sy]] of stations.entries()) {
      drawWorkerRobot(ctx, sx, sy, {
        state: working ? OFFICE_STATES.ACTIVE : OFFICE_STATES.IDLE,
        phase: cheerPose ? deliveryAge : timeSec + i * .74,
        cheerPose,
        direction: i ? -1 : 1,
        role: 'console',
        lod, motion,
      });
    }
  }

  /**
   * Dibuja los supervisores que están cruzando pasillos físicos en este instante.
   */
  drawWalkingSupervisors(ctx, lod, timeSec, officeId = null, isInLayer = () => true, drawAt = (_pos, draw) => draw()) {
    for (const walk of this.supervisorWalks) {
      if (walk.phase === 'queued') continue;
      const indoorOfficeId = walk.progress <= walk.fromExit ? walk.fromOfficeId
        : walk.progress >= walk.toEntry ? walk.toOfficeId : null;
      if (officeId !== indoorOfficeId) continue;
      const pos = sampleRobotRoute(walk, walk.progress, walk.phase === 'returning');
      if (!isInLayer(pos)) continue;
      drawAt(pos, () => drawSupervisorBot(ctx, pos.x, pos.y, {
        ...pos, accent: walk.accent, isWalking: walk.phase !== 'handoff',
        phase: timeSec, lod,
        handoffPulse: walk.phase === 'handoff' ? walk.handoffTimer / .75 : 0,
      }));
    }
  }

  drawFlyingShadows(ctx, isVisible = () => true) {
    const offices = [...this.orchestrator.offices.values()];
    for (const item of this.visibleMaterials()) {
      const companionProgress = packetGroupProgress(item.t, .115);
      const companion = companionProgress > 0
        ? sample2DPolyline(item.points, flightGlide(companionProgress), item.flight)
        : null;
      for (const [point, progress, main] of [[item, item.t, true], [companion, companionProgress, false]]) {
        const fade = easeRatio(rampBetween(progress, 0, .15)) * (1 - dockingProgress(progress));
        if (!point || fade < .025) continue;
        const height = Math.min(145, point.altitude);
        const x = point.x + height * .13;
        const y = point.y + point.altitude + height * .055;
        if (!isVisible(x, y, 48)) continue;
        const { gx, gy } = isoToWorld(x, y);
        if (offices.some(({ spec }) => pointInOfficeWorld(gx, gy, spec, .15))) continue;
        const radius = (main ? 15 : 8) + height * .14 + flightSpread(progress) * 5;
        const opacity = (.76 - height * .0029) * fade * (main ? 1 : .53);
        const reflection = main ? .23 * (1 - height / 164) * fade : 0;
        drawSoftShadow(ctx, x, y, radius, opacity, item.color, reflection);
      }
    }
  }

  /** Cada formación representa un envío y comparte una sola recepción en la torre. */
  drawFlyingMaterials(ctx, lod, timeSec, { officeId = null, detail = 0, isVisible = () => true } = {}) {
    for (const item of this.visibleMaterials()) {
      const rhythm = item.kind === 'audio_wave' ? 13 : 4.7;
      const inlet = item.points.at(-1);
      for (const [index, [delay, spread]] of PACKET_GROUP.entries()) {
        const lead = delay === 0;
        const progress = packetGroupProgress(item.t, delay);
        if (progress <= 0 || (lead && isReceiverApproach(item))) continue;
        const along = flightGlide(progress);
        const point = lead ? item : sample2DPolyline(item.points, along, item.flight);
        if (!isVisible(point.x, point.y, 76)) continue;
        const docking = dockingProgress(progress);
        const lift = easeRatio(rampBetween(progress, 0, .15));
        const visible = 1 - detail * (item.officeId === officeId ? .10 : .78) * lift * (1 - docking * .92);
        const inletDistance = Math.hypot(inlet.x - point.x, inlet.y - point.y);
        const gather = easeRatio(rampBetween(inletDistance, 8, 68));
        const cruise = easeRatio(rampBetween(along, item.flight.liftProgress * .80, item.flight.liftProgress + .10));
        const formation = cruise * gather;
        const opacity = lead ? visible : visible * (.92 - .32 * cruise) * gather * easeRatio(rampBetween(progress, 0, .024));
        if (opacity < .01) continue;
        const seed = lead ? item.seed : item.seed + index;
        const bob = Math.sin(timeSec * rhythm + seed) * 3 * formation;
        const angle = Math.max(-.22, Math.min(.22, point.angle * .32)) * lift * (1 - docking) * gather;
        const overview = lod === 0 ? 1.30 : 1;
        const cruiseSize = lead ? 43 : FOLLOWER_SIZES[index];
        const launchSize = lead ? 19 : 11;
        const openSize = (launchSize + (cruiseSize - launchSize) * cruise) * overview;
        const settle = 1 - easeRatio(rampBetween(inletDistance, 28, 94));
        const size = lead ? openSize + (RECEIVER_PARCEL_SIZE - openSize) * settle
          : openSize * (1 - docking * .41);
        ctx.save();
        ctx.translate(point.x, point.y + spread * formation + bob);
        ctx.rotate(angle);
        ctx.globalAlpha = opacity;
        const pulse = .86 + Math.sin(timeSec * 8.5 + seed) * .14;
        const wakeStrength = (.24 * lift + .84 * cruise) * gather * pulse;
        drawParcelWake(ctx, item.color, size, point.angle - angle, lead ? wakeStrength : wakeStrength * .72, {
          timeSec,
          seed,
          lead,
        });
        if (!drawFlightParcel(ctx, item.kind, size)) {
          ctx.scale(size / 19, size / 19);
          drawTypedMaterial(ctx, { kind: item.kind, seed, angle: 0, x: 0, y: 0 }, 2, timeSec);
        }
        // Destello estelar nítido en la esquina del paquete para sensación de energía viva
        if (cruise > .15 && (lead || index % 2 === 0) && typeof ctx.stroke === 'function') {
          const glint = Math.pow(0.5 + 0.5 * Math.sin(timeSec * 10 + seed * 1.7), 2) * cruise * gather;
          if (glint > .18) {
            const gx = size * .22;
            const gy = -size * .22;
            const arm = (lead ? 5.8 : 3.6) * glint;
            ctx.strokeStyle = hexToRgba('#ffffff', Math.min(1, glint * .95));
            ctx.lineWidth = lead ? 1.35 : 1.0;
            ctx.beginPath();
            ctx.moveTo(gx - arm, gy);
            ctx.lineTo(gx + arm, gy);
            ctx.moveTo(gx, gy - arm);
            ctx.lineTo(gx, gy + arm);
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }
  }
}
