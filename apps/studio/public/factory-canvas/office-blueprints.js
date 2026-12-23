import { drawScenery } from './scenery.js';
/**
 * Arquitectura 2.5D de la plaza, sus oficinas y la Torre de Control audiovisual.
 *
 * Estética: metal oscuro, vidrio translúcido con corte arquitectónico (cutaway),
 * pantallas holográficas, circuitos sutiles y 3 niveles de LOD según zoom.
 */

import { ASSEMBLY_FOUNDATION, OFFICE_STATES, PLAZA_CHARGING_PADS } from './catalog.js';
import {
  getAssemblyChassis,
  getAssemblyPanelBounds,
  getOfficeDispatchModule,
  getOfficeEntrance,
  getOfficeFootprint,
  getOfficeTransmitter,
  getOfficeWorktableBounds,
  ISO_HALF_H,
  ISO_HALF_W,
  isoToWorld,
  worldToIso,
} from './iso-math.js';

import { INPUT_OPEN_SEC, INPUT_PROJECTION_SEC } from './assembly-inputs.js';
import { PLAZA_FURNITURE } from './plaza-obstacles.js';

export function hexToRgba(hex, alpha = 1) {
  const clean = String(hex || '#38bdf8').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return `rgba(56, 189, 248, ${alpha})`;
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function officeSurfaceColor(hex, brightness) {
  const value = Number.parseInt(hex.slice(1), 16);
  const [red, green, blue] = [16, 8, 0].map(shift =>
    Math.min(255, Math.round(((value >> shift) & 255) * brightness)));
  return `rgb(${red}, ${green}, ${blue})`;
}

export function drawOfficeSignHalo(ctx, width, accent) {
  const radius = width * .72;
  ctx.save();
  ctx.scale(1, .35);
  const halo = ctx.createRadialGradient(0, 0, 3, 0, 0, radius);
  halo.addColorStop(0, hexToRgba(accent, .46));
  halo.addColorStop(.50, hexToRgba(accent, .32));
  halo.addColorStop(.80, hexToRgba(accent, .09));
  halo.addColorStop(1, hexToRgba(accent, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
  ctx.restore();
}

export function drawOfficeSignTitle(ctx, text, y, width, { x = 0, working, accent, ink }) {
  ctx.save();
  ctx.fillStyle = working ? '#fffdf8' : ink;
  if (working) {
    ctx.lineJoin = 'round';
    ctx.lineWidth = 1.75;
    ctx.strokeStyle = accent;
    ctx.shadowColor = accent;
    ctx.shadowBlur = 7;
    ctx.strokeText(text, x, y, width);
    ctx.shadowBlur = 0;
  }
  ctx.fillText(text, x, y, width);
  ctx.restore();
}

function drawIsoPoly(ctx, points, fillStyle, strokeStyle = null, lineWidth = 1) {
  if (!points.length) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(points[i].x, points[i].y);
  }
  ctx.closePath();
  if (fillStyle) {
    ctx.fillStyle = fillStyle;
    ctx.fill();
  }
  if (strokeStyle) {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

export function drawIsoBox(ctx, gx, gy, gw, gh, gzBase, height, colors) {
  const p00 = worldToIso(gx, gy, gzBase);
  const p10 = worldToIso(gx + gw, gy, gzBase);
  const p11 = worldToIso(gx + gw, gy + gh, gzBase);
  const p01 = worldToIso(gx, gy + gh, gzBase);

  const t00 = worldToIso(gx, gy, gzBase + height);
  const t10 = worldToIso(gx + gw, gy, gzBase + height);
  const t11 = worldToIso(gx + gw, gy + gh, gzBase + height);
  const t01 = worldToIso(gx, gy + gh, gzBase + height);

  // Cara frontal izquierda (y = gy + gh)
  drawIsoPoly(ctx, [p01, p11, t11, t01], colors.left, colors.stroke, colors.lineWidth || 0.8);
  // Cara frontal derecha (x = gx + gw)
  drawIsoPoly(ctx, [p10, p11, t11, t10], colors.right, colors.stroke, colors.lineWidth || 0.8);
  // Cara superior
  drawIsoPoly(ctx, [t00, t10, t11, t01], colors.top, colors.stroke, colors.lineWidth || 0.8);
}

export function drawGroundGlow(ctx, x, y, radius, aspect, [core, middle]) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, aspect);
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
  glow.addColorStop(0, core);
  glow.addColorStop(.46, middle);
  glow.addColorStop(1, '#0000');
  ctx.fillStyle = glow;
  ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
  ctx.restore();
}

const PLAZA_PROPS = {
  tree: { name: 'plaza-tree', widthRatio: 2.25, heightScale: .92 },
  bench: { name: 'plaza-bench', widthRatio: 2, heightScale: .79 },
  curvedSeat: { name: 'plaza-lounge', widthRatio: 1.85, heightScale: .67 },
  garden: { name: 'plaza-garden', widthRatio: 2, heightScale: .75 },
  table: { name: 'plaza-table', widthRatio: 2, heightScale: .65 },
};

export function drawCampusFurniture(ctx, isVisible) {
  for (const { x, y, rx, ry, kind, flip } of PLAZA_FURNITURE) {
    if (!isVisible(x, y, rx + 60)) continue;
    const { name, widthRatio, heightScale } = PLAZA_PROPS[kind];
    drawGroundGlow(ctx, x + 5, y + 5, rx * 1.52, .42, ['#070b13af', '#070b1367']);
    drawGroundGlow(ctx, x + 1, y + ry * .19, rx * .96, .33, ['#03070de0', '#03070d91']);
    drawScenery(ctx, name, x, y, rx * widthRatio, { flipped: flip, heightScale });
  }
  for (const [x, y] of PLAZA_CHARGING_PADS) {
    if (!isVisible(x, y, 46)) continue;
    drawGroundGlow(ctx, x, y, 32, .48, ['#57d7f142', '#57d7f115']);
    drawCampusChargingPad(ctx, x, y);
  }
}

export function drawCampusChargingPad(ctx, x, y) {
  const { gx, gy } = isoToWorld(x, y);
  ctx.save();
  ctx.translate(x, y + 3);
  ctx.scale(1, .47);
  const shadow = ctx.createRadialGradient(0, 0, 4, 0, 0, 27);
  shadow.addColorStop(0, '#050a13ba');
  shadow.addColorStop(1, '#050a1300');
  ctx.fillStyle = shadow;
  ctx.fillRect(-27, -27, 54, 54);
  ctx.restore();

  drawIsoBox(ctx, gx - .46, gy - .46, .92, .92, 0, 4,
    { top: '#63788c', left: '#2d4054', right: '#18293b', stroke: '#536578', lineWidth: .6 });
  drawIsoBox(ctx, gx - .39, gy - .39, .78, .78, 4, 1.6,
    { top: '#213345', left: '#506779', right: '#374e62' });

  const top = [[-.31, -.31], [.31, -.31], [.31, .31], [-.31, .31]]
    .map(([dx, dy]) => worldToIso(gx + dx, gy + dy, 5.6));
  const glass = ctx.createLinearGradient(x - 14, y - 12, x + 9, y + 1);
  glass.addColorStop(0, '#2b5162');
  glass.addColorStop(.55, '#162c3c');
  glass.addColorStop(1, '#1e3e50');
  drawIsoPoly(ctx, top, glass, '#698b9b', .6);

  for (const offset of [-.108, .108]) {
    const left = worldToIso(gx + offset - .047, gy - .155, 5.7);
    const right = worldToIso(gx + offset - .047, gy + .135, 5.7);
    ctx.beginPath();
    ctx.moveTo(left.x, left.y);
    ctx.lineTo(right.x, right.y);
    ctx.lineWidth = 1.45;
    ctx.strokeStyle = '#8cc8d7';
    ctx.stroke();
  }
  const indicator = worldToIso(gx + .43, gy + .19, 2.8);
  ctx.fillStyle = '#f2bd7b';
  ctx.fillRect(indicator.x - 1.4, indicator.y - .65, 2.8, 1.3);
}

const INPUT_RELEASE_SEC = INPUT_PROJECTION_SEC + .14;

function intakeEase(value) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

export function getTowerReceiverAperture(slot, { transfers = [], approach = 0, motion = true } = {}) {
  let open = motion ? intakeEase(approach * 1.15) : 0;
  if (motion) {
    for (const { age } of transfers.slice(-2)) {
      const opening = .82 + .18 * intakeEase(age / INPUT_OPEN_SEC);
      const closing = intakeEase((age - INPUT_PROJECTION_SEC) / (INPUT_RELEASE_SEC - INPUT_PROJECTION_SEC));
      open = Math.max(open, opening * (1 - closing));
    }
  }

  const { inletX, outletX, y, direction } = slot;
  const insideX = inletX + (outletX - inletX) * .49;
  const endX = outletX - direction * 3;
  const half = 2.45 + 5.65 * open;
  const depthHalf = half * .65;
  return [
    { x: inletX, y: y - half },
    { x: insideX, y: y - depthHalf },
    { x: endX, y: y - depthHalf },
    { x: endX, y: y + depthHalf },
    { x: insideX, y: y + depthHalf },
    { x: inletX, y: y + half },
  ];
}

function drawAssemblyInput(ctx, slot, transfers, complete, approach, motion) {
  const { y, accent } = slot;
  const active = transfers.at(-1);
  const receiving = Boolean(active && active.age < INPUT_RELEASE_SEC);
  const color = receiving ? active.material.color || accent : accent;
  const contact = receiving
    ? (motion ? 1 - intakeEase((active.age - INPUT_OPEN_SEC) / (INPUT_RELEASE_SEC - INPUT_OPEN_SEC)) : .72)
    : 0;
  const light = Math.max(contact, motion ? .28 * intakeEase(approach) : 0);
  const cavity = getTowerReceiverAperture(slot, { transfers, approach, motion });
  const [mouthTop, insideTop, endTop, endBottom, insideBottom, mouthBottom] = cavity;
  const mouthX = mouthTop.x;
  const edgeX = endTop.x + 1.8;
  const chamber = ctx.createLinearGradient(mouthX, y, endTop.x, y);
  chamber.addColorStop(0, '#0a1119');
  chamber.addColorStop(.37, '#02060b');
  chamber.addColorStop(.84, '#07101a');
  chamber.addColorStop(1, '#142533');
  drawIsoPoly(ctx, cavity, chamber);

  const hood = ctx.createLinearGradient(0, mouthTop.y - 3, 0, insideTop.y);
  hood.addColorStop(0, '#536979');
  hood.addColorStop(.39, '#334858');
  hood.addColorStop(1, '#111c27');
  drawIsoPoly(ctx, [
    { x: mouthX, y: mouthTop.y - 2.7 },
    { x: insideTop.x - 2.1, y: insideTop.y - 4 },
    { x: edgeX, y: endTop.y - 3.2 },
    endTop, insideTop, mouthTop,
  ], hood);
  const lip = ctx.createLinearGradient(0, insideBottom.y, 0, mouthBottom.y + 2.85);
  lip.addColorStop(0, '#111c27');
  lip.addColorStop(.56, '#364959');
  lip.addColorStop(1, '#647a8b');
  drawIsoPoly(ctx, [
    mouthBottom, insideBottom, endBottom,
    { x: edgeX, y: endBottom.y + 3.1 },
    { x: insideBottom.x - 2.1, y: insideBottom.y + 3.7 },
    { x: mouthX, y: mouthBottom.y + 2.5 },
  ], lip);
  drawIsoPoly(ctx, [
    endTop, { x: edgeX, y: endTop.y - 3.2 },
    { x: edgeX, y: endBottom.y + 3.1 }, endBottom,
  ], '#374b5b');

  if (light > 0) {
    // El brillo queda sobre el metal de la ranura, fuera del vidrio.
    const halo = ctx.createRadialGradient(mouthX + 5, y, 1, mouthX + 5, y, 15);
    halo.addColorStop(0, hexToRgba(color, .62 * light));
    halo.addColorStop(.48, hexToRgba(color, .28 * light));
    halo.addColorStop(1, hexToRgba(color, 0));
    ctx.fillStyle = halo;
    ctx.fillRect(mouthX - 6, y - 15, edgeX - mouthX + 8, 30);

    const interior = ctx.createLinearGradient(mouthX, y, endTop.x, y);
    interior.addColorStop(0, hexToRgba(color, .72 * light));
    interior.addColorStop(.52, hexToRgba(color, .46 * light));
    interior.addColorStop(1, hexToRgba(color, .64 * light));
    ctx.save();
    ctx.lineJoin = 'round';
    drawIsoPoly(ctx, cavity, interior, hexToRgba(color, .96 * light), 1.8);
    ctx.strokeStyle = hexToRgba('#fffaff', .78 * light);
    ctx.lineWidth = .85;
    ctx.stroke();
    ctx.restore();
  }

  ctx.fillStyle = hexToRgba(accent, complete ? .69 : .32);
  ctx.fillRect(insideBottom.x + 1, insideBottom.y + 1.5, endBottom.x - insideBottom.x - 2, 1.25);
}

function drawReceiverPorts(ctx, inputs, { slots, completedIds, approaching, motion }) {
  for (const slot of inputs) {
    drawAssemblyInput(ctx, slot, slots.get(slot.officeId) || [],
      completedIds.has(slot.officeId), approaching?.get(slot.officeId) ?? 0, motion);
  }
}

function drawTowerReceivers(ctx, slots, state) {
  ctx.save();
  drawReceiverPorts(ctx, slots.filter(slot => slot.edge === 'left'), state);
  ctx.restore();

  const rightInputs = slots.filter(slot => slot.edge === 'right');
  const mirror = rightInputs[0].inletX * 2;
  ctx.save();
  ctx.translate(mirror, 0);
  ctx.scale(-1, 1);
  drawReceiverPorts(ctx, rightInputs.map(slot => ({
    ...slot,
    direction: 1,
    outletX: mirror - slot.outletX,
  })), state);
  ctx.restore();
}

export function drawOfficeEntranceLight(ctx, spec, working, opening = 0, {
  isNext = false,
  completed = false,
  timeSec = 0,
  motion = true,
} = {}) {
  const { door } = getOfficeEntrance(spec);
  const halfW = spec.id === 'montage_edit' ? 0.92 : 0.58;
  const nextPulse = isNext
    ? (motion ? 0.44 + 0.56 * (0.5 + 0.5 * Math.sin(timeSec * 2.9)) : 0.85)
    : 0;
  const amount = working
    ? .74 + opening * .16
    : isNext
      ? .38 + nextPulse * .62
      : completed
        ? .42 + opening * .18
        : .12 + opening * .24;

  // Luz 100% difusa frente al umbral exacto de la puerta (sin polígonos duros ni bolitas sueltas)
  const threshold = worldToIso(door.gx, door.gy + 0.04);
  const spillMid = worldToIso(door.gx, door.gy + 0.44);
  const spillFar = worldToIso(door.gx, door.gy + 0.82);

  if (isNext) {
    const accent = '#7dd3fc';
    const core = '#e0f2fe';

    // 1. Derrame atmosférico radial multicapa (100% difuso, cero cortes rectos en el piso)
    drawGroundGlow(ctx, spillFar.x, spillFar.y, 74 + nextPulse * 18, .44, [
      hexToRgba('#38bdf8', .11 + nextPulse * .16),
      hexToRgba('#38bdf8', .03 + nextPulse * .06),
    ]);
    drawGroundGlow(ctx, spillMid.x, spillMid.y, 52 + nextPulse * 14, .46, [
      hexToRgba(accent, .22 + nextPulse * .28),
      hexToRgba('#38bdf8', .07 + nextPulse * .12),
    ]);
    drawGroundGlow(ctx, threshold.x, threshold.y, 28 + nextPulse * 8, .48, [
      hexToRgba(core, .30 + nextPulse * .36),
      hexToRgba(accent, .12 + nextPulse * .18),
    ]);

    // 2. Filo LED empotrado exactamente entre las dos patas del portal (en el eje isométrico 11/26)
    ctx.save();
    const ledL = worldToIso(door.gx - halfW * 0.72, door.gy + 0.01);
    const ledR = worldToIso(door.gx + halfW * 0.72, door.gy + 0.01);
    const ledGrad = ctx.createLinearGradient(ledL.x, ledL.y, ledR.x, ledR.y);
    ledGrad.addColorStop(0, hexToRgba(accent, 0));
    ledGrad.addColorStop(0.18, hexToRgba(core, .58 + nextPulse * .38));
    ledGrad.addColorStop(0.82, hexToRgba(core, .58 + nextPulse * .38));
    ledGrad.addColorStop(1, hexToRgba(accent, 0));
    ctx.strokeStyle = hexToRgba(accent, .28 + nextPulse * .36);
    ctx.lineWidth = 5.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(ledL.x, ledL.y);
    ctx.lineTo(ledR.x, ledR.y);
    ctx.stroke();
    ctx.strokeStyle = ledGrad;
    ctx.lineWidth = 1.75;
    ctx.stroke();

    // 3. Dos arcos finos de luz difusa deslizándose hacia la entrada
    for (let i = 0; i < 2; i++) {
      const t = motion ? ((timeSec * 0.64 + i * 0.5) % 1) : (0.28 + i * 0.42);
      const depth = 0.86 * (1 - t) + 0.08;
      const spread = halfW * (0.62 + (1 - t) * 0.22);
      const alpha = Math.sin(t * Math.PI) * (0.34 + nextPulse * 0.48);
      if (alpha <= 0.03) continue;
      const pL = worldToIso(door.gx - spread, door.gy + depth);
      const pR = worldToIso(door.gx + spread, door.gy + depth);
      const pMid = worldToIso(door.gx, door.gy + depth - 0.12);
      const lineGrad = ctx.createLinearGradient(pL.x, pL.y, pR.x, pR.y);
      lineGrad.addColorStop(0, hexToRgba(accent, 0));
      lineGrad.addColorStop(0.5, hexToRgba(core, alpha));
      lineGrad.addColorStop(1, hexToRgba(accent, 0));
      ctx.strokeStyle = lineGrad;
      ctx.lineWidth = 1.45;
      ctx.beginPath();
      ctx.moveTo(pL.x, pL.y);
      ctx.quadraticCurveTo(pMid.x, pMid.y, pR.x, pR.y);
      ctx.stroke();
    }
    ctx.restore();
  } else {
    const glowPrimary = completed ? '#6ee7b7' : '#ffb774';
    const glowSecondary = completed ? '#10b981' : '#ff964a';
    drawGroundGlow(ctx, spillMid.x, spillMid.y, working ? 80 : completed ? 58 : 38, .42, [
      hexToRgba(glowPrimary, amount * .40), hexToRgba(glowSecondary, amount * .18),
    ]);
  }
}

export function drawStudioTaskLight(ctx, x, y, radius, intensity) {
  drawGroundGlow(ctx, x, y, radius, .46, [
    hexToRgba('#c6e9ff', intensity), hexToRgba('#7cafe3', intensity * .46),
  ]);
}

export function drawInstalledOfficeLight(ctx, spec, launch = 0) {
  const { minX, minY, maxX, maxY } = getOfficeFootprint(spec);
  const desk = getOfficeWorktableBounds(spec);
  const work = worldToIso((desk.minX + desk.maxX) / 2, (desk.minY + desk.maxY) / 2);
  const dispatch = getOfficeDispatchModule(spec);
  const floor = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]]
    .map(([x, y]) => worldToIso(x, y));

  ctx.save();
  drawIsoPoly(ctx, floor, null);
  ctx.clip();
  ctx.globalCompositeOperation = 'screen';
  drawStudioTaskLight(ctx, work.x, work.y, 96, .33);
  if (dispatch) {
    const bay = worldToIso(dispatch.x + dispatch.w / 2, dispatch.y + dispatch.d / 2);
    drawGroundGlow(ctx, bay.x, bay.y, 53 + launch * 14, .43, [
      hexToRgba(spec.accent, .26 + launch * .29), hexToRgba('#99caff', .11 + launch * .14),
    ]);
  }
  ctx.restore();
}

export function drawAssemblyFoundation(ctx, artwork) {
  const { x, y, width, height } = ASSEMBLY_FOUNDATION;
  drawGroundGlow(ctx, x + width * .53, y + height * .92, width * .60, .15, ['#02050be0', '#02050b9e']);
  drawGroundGlow(ctx, x + width * .5, y + height * .94, width * .49, .08, ['#010308f5', '#010308b0']);
  ctx.drawImage(artwork, x, y, width, height);
}

export function drawAssemblyChassis(ctx, artwork, { slots, completedIds, approaching, finished = false, motion = true }) {
  const { x, y, width, height } = getAssemblyPanelBounds();
  const chassis = getAssemblyChassis();
  const centerX = x + width / 2;
  const standY = chassis.y + chassis.bodyHeight;
  const footY = standY + chassis.baseHeight;
  drawGroundGlow(ctx, centerX + 5, footY - 4, chassis.width * .5, .13, ['#020711df', '#02071180']);
  for (const lightX of [x - 17, x + width + 17]) {
    drawGroundGlow(ctx, lightX, footY - 7, 44, .33, ['#f6aa5b53', '#dd8b3321']);
  }

  if (artwork.complete && artwork.naturalWidth > 0) {
    const sourceWidth = artwork.naturalWidth;
    const baseRows = artwork.naturalHeight - chassis.baseRow;
    ctx.drawImage(artwork, 0, 0, sourceWidth, chassis.baseRow,
      chassis.x, chassis.y, chassis.width, chassis.bodyHeight);
    ctx.drawImage(artwork, 0, chassis.baseRow, sourceWidth, baseRows,
      chassis.x, standY, chassis.width, chassis.baseHeight);
  } else {
    roundRectPath(ctx, x - 32, standY - 10, width + 64, chassis.baseHeight + 10, 13);
    ctx.fillStyle = '#252e3b';
    ctx.fill();
    roundRectPath(ctx, x - 28, y - 18, width + 56, height + 32, 27);
    ctx.fillStyle = '#323d49';
    ctx.fill();
  }

  ctx.save();
  ctx.font = '700 20px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = '#3cadbc';
  ctx.shadowBlur = 6;
  ctx.fillStyle = '#b1ecf0';
  ctx.fillText('VIDEO', centerX, standY + chassis.baseHeight * .55);

  roundRectPath(ctx, x - 1, y - 1, width + 2, height + 2, 23);
  ctx.lineWidth = 1.4;
  ctx.shadowColor = finished ? '#72efc7' : '#41e5fb';
  ctx.shadowBlur = 5;
  ctx.strokeStyle = finished ? '#81ebc6cc' : '#58e4f4bd';
  ctx.stroke();
  ctx.restore();

  drawTowerReceivers(ctx, chassis.slots, { slots, completedIds, approaching, motion });
}

function getStateLighting(state, accent, timeSec) {
  if (state === OFFICE_STATES.ACTIVE) {
    const pulse = 0.78 + 0.22 * Math.sin(timeSec * 3.1);
    return {
      rimColor: accent,
      rimAlpha: 0.9 * pulse,
      floorGlow: 0.24,
      badgeBg: hexToRgba(accent, 0.22),
      badgeText: accent,
      statusLabel: 'ACTIVA',
    };
  }
  if (state === OFFICE_STATES.FINALIZING) {
    const pulse = 0.72 + 0.28 * Math.sin(timeSec * 2.2);
    return {
      rimColor: '#fbbf24',
      rimAlpha: 0.85 * pulse,
      floorGlow: 0.18,
      badgeBg: 'rgba(251, 191, 36, 0.2)',
      badgeText: '#fbbf24',
      statusLabel: 'FINALIZANDO',
    };
  }
  if (state === OFFICE_STATES.COMPLETED) {
    return {
      rimColor: '#10b981',
      rimAlpha: 0.72,
      floorGlow: 0.14,
      badgeBg: 'rgba(16, 185, 129, 0.2)',
      badgeText: '#34d399',
      statusLabel: 'LISTA',
    };
  }
  if (state === OFFICE_STATES.ERROR) {
    // Pulso seguro (< 1.5 Hz para cumplir WCAG 2.3.1)
    const pulse = 0.65 + 0.35 * Math.sin(timeSec * 4.2);
    return {
      rimColor: '#ef4444',
      rimAlpha: 0.95 * pulse,
      floorGlow: 0.28,
      badgeBg: 'rgba(239, 68, 68, 0.24)',
      badgeText: '#f87171',
      statusLabel: 'ERROR',
    };
  }
  return {
    rimColor: '#475569',
    rimAlpha: 0.42,
    floorGlow: 0.04,
    badgeBg: 'rgba(71, 85, 105, 0.26)',
    badgeText: '#94a3b8',
    statusLabel: 'EN ESPERA',
  };
}

/**
 * Capa trasera y suelo de una oficina (se dibuja ANTES que los robots internos
 * para mantener profundidad 2.5D real).
 */
export function drawOfficeShellBack(ctx, officeNode, { selected = false, hovered = false, lod = 1, timeSec = 0, equipment = true } = {}) {
  const spec = officeNode.spec;
  const fp = getOfficeFootprint(spec);
  const light = getStateLighting(officeNode.state, spec.accent, timeSec);
  const slabDepth = 14;
  const isActive = officeNode.state === OFFICE_STATES.ACTIVE || officeNode.state === OFFICE_STATES.FINALIZING;
  const isIdle = officeNode.state === OFFICE_STATES.IDLE;

  // Sombra ambiental proyectada
  const s00 = worldToIso(fp.minX, fp.minY, -slabDepth - 4);
  const s10 = worldToIso(fp.maxX, fp.minY, -slabDepth - 4);
  const s11 = worldToIso(fp.maxX, fp.maxY, -slabDepth - 4);
  const s01 = worldToIso(fp.minX, fp.maxY, -slabDepth - 4);
  drawIsoPoly(ctx, [s00, s10, s11, s01], 'rgba(0, 0, 0, 0.5)');

  // Zócalo / base estructural metálica
  const b01 = worldToIso(fp.minX, fp.maxY, -slabDepth);
  const b11 = worldToIso(fp.maxX, fp.maxY, -slabDepth);
  const b10 = worldToIso(fp.maxX, fp.minY, -slabDepth);
  const f00 = worldToIso(fp.minX, fp.minY, 0);
  const f10 = worldToIso(fp.maxX, fp.minY, 0);
  const f11 = worldToIso(fp.maxX, fp.maxY, 0);
  const f01 = worldToIso(fp.minX, fp.maxY, 0);

  drawIsoPoly(ctx, [b01, b11, f11, f01], '#34465a', '#586b81', 1.2);
  drawIsoPoly(ctx, [b10, b11, f11, f10], '#223043', '#4a5a6e', 1.2);

  // Suelo técnico interior
  drawIsoPoly(
    ctx,
    [f00, f10, f11, f01],
    isIdle ? '#283545' : '#3d5064',
    selected ? '#f8fafc' : hovered ? hexToRgba(spec.accent, 0.9) : hexToRgba(light.rimColor, light.rimAlpha),
    selected ? 2.2 : hovered ? 1.6 : 1.1,
  );

  // Resplandor ambiental en el suelo según estado
  if (light.floorGlow > 0.05) {
    drawIsoPoly(ctx, [f00, f10, f11, f01], hexToRgba(spec.accent, isActive ? 0.25 : 0.11));
  }

  // Baldosas técnicas en el suelo.
  ctx.save();
  ctx.strokeStyle = hexToRgba(spec.accent, isActive ? 0.27 : 0.13);
  ctx.lineWidth = 0.7;
  for (let x = fp.minX + 0.9; x < fp.maxX; x += 0.9) {
    const a = worldToIso(x, fp.minY, 0);
    const b = worldToIso(x, fp.maxY, 0);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  for (let y = fp.minY + 0.75; y < fp.maxY; y += 0.75) {
    const a = worldToIso(fp.minX, y, 0);
    const b = worldToIso(fp.maxX, y, 0);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();

  // Paredes traseras sólidas (arista minX y arista minY)
  const w00 = worldToIso(fp.minX, fp.minY, spec.wallZ);
  const w10 = worldToIso(fp.maxX, fp.minY, spec.wallZ);
  const w01 = worldToIso(fp.minX, fp.maxY, spec.wallZ);

  drawIsoPoly(ctx, [f00, f01, w01, w00], isIdle ? '#293747' : '#4b5d72', '#64758b', 1.2);
  drawIsoPoly(ctx, [f00, f10, w10, w00], isIdle ? '#253141' : '#384a60', '#67798f', 1.2);
  const wallTint = hexToRgba(spec.accent, isActive ? 0.22 : isIdle ? 0.04 : 0.12);
  drawIsoPoly(ctx, [f00, f01, w01, w00], wallTint);
  drawIsoPoly(ctx, [f00, f10, w10, w00], wallTint);

  // Remate de metal y paneles estructurales visibles en el corte.
  ctx.save();
  ctx.strokeStyle = isIdle ? '#5a687b' : '#8e9eb2';
  ctx.lineWidth = 4.4;
  ctx.beginPath();
  ctx.moveTo(w01.x, w01.y);
  ctx.lineTo(w00.x, w00.y);
  ctx.lineTo(w10.x, w10.y);
  ctx.stroke();
  ctx.restore();

  for (let side = 0.35; side < spec.gh - 0.3; side += 0.82) {
    const base = worldToIso(fp.minX, fp.minY + side, 5);
    const top = worldToIso(fp.minX, fp.minY + side, spec.wallZ - 10);
    ctx.strokeStyle = 'rgba(12, 22, 35, 0.48)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(base.x, base.y);
    ctx.lineTo(top.x, top.y);
    ctx.stroke();
  }

  // Luz de trabajo bajo el remate de la pared.
  const stripZ = spec.wallZ - 6;
  const sA = worldToIso(fp.minX + 0.1, fp.maxY - 0.15, stripZ);
  const sB = worldToIso(fp.minX + 0.1, fp.minY + 0.1, stripZ);
  const sC = worldToIso(fp.maxX - 0.15, fp.minY + 0.1, stripZ);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(sA.x, sA.y);
  ctx.lineTo(sB.x, sB.y);
  ctx.lineTo(sC.x, sC.y);
  ctx.strokeStyle = hexToRgba(spec.accent, isActive ? 0.95 : isIdle ? 0.2 : 0.5);
  ctx.lineWidth = isActive ? 3.6 : 1.8;
  ctx.stroke();
  ctx.restore();

  // Mobiliario y maquinaria temática por oficina.
  if (equipment) drawOfficeEquipment(ctx, officeNode, fp, lod, timeSec);
}

/**
 * Dibuja mobiliario específico e inmediatamente reconocible dentro de cada sala.
 */
function drawOfficeEquipment(ctx, officeNode, fp, lod, timeSec) {
  const id = officeNode.id;
  const accent = officeNode.spec.accent;
  const isActive =
    officeNode.state === OFFICE_STATES.ACTIVE || officeNode.state === OFFICE_STATES.FINALIZING;
  const isDone = officeNode.state === OFFICE_STATES.COMPLETED;
  const energy = isActive ? 1 : isDone ? .82 : .61;

  // Pantalla holográfica en pared trasera derecha (común con contenido distinto por sala)
  const wall = (u, z) => worldToIso(fp.minX + .31 + (fp.maxX - fp.minX - .62) * u, fp.minY + .1, z);
  const pane = (from, to, bottom, top, color, edge) => drawIsoPoly(ctx,
    [wall(from, bottom), wall(to, bottom), wall(to, top), wall(from, top)], color, edge);
  pane(0, 1, 13, officeNode.spec.wallZ - 9, '#101e30', hexToRgba(accent, .68 * energy));

  {
    // Micro-gráficos animados en la pantalla trasera según especialidad
    ctx.save();
    ctx.strokeStyle = hexToRgba(accent, 0.85 * energy);
    ctx.lineWidth = 2;
    if (id === 'voice_audio') {
      // Onda de audio viva
      ctx.beginPath();
      for (let i = 0; i <= 14; i++) {
        const u = i / 14;
        const gx = fp.minX + 0.65 + u * (fp.maxX - fp.minX - 1.3);
        const amp = Math.sin(i * 1.72 + (isActive ? timeSec * 8 : 0)) * (3 + (i * 11 % 7));
        const p = worldToIso(gx, fp.minY + 0.12, 29 + amp);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    } else if (id === 'story_script') {
      // Renglones de guion desplazándose
      for (let row = 0; row < 4; row++) {
        const len = 0.5 + 0.45 * ((row * 37 + Math.floor(timeSec * (isActive ? 4 : 0))) % 10) / 10;
        const p1 = worldToIso(fp.minX + 0.7, fp.minY + 0.12, 37 - row * 5.5);
        const p2 = worldToIso(fp.minX + 0.7 + (fp.maxX - fp.minX - 1.5) * len, fp.minY + 0.12, 37 - row * 5.5);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }
    } else if (id === 'visual_story' || id === 'flow_gen') {
      for (let col = 0; col < 3; col++) {
        const x = .07 + col * .30;
        const lit = isActive && Math.floor(timeSec * 2.5) % 3 === col;
        pane(x, x + .25, 18, 41, hexToRgba(accent, lit ? .45 : .14), hexToRgba(accent, .7 * energy));
        drawIsoPoly(ctx, [wall(x + .076, 23), wall(x + .185, 29), wall(x + .076, 35)], hexToRgba(accent, .8 * energy));
      }
    } else if (id === 'direction') {
      for (const [i, color] of ['#75d1fa', '#f499d4', '#ffc37a'].entries()) {
        const center = wall(.20 + .3 * i, 29);
        ctx.strokeStyle = hexToRgba(color, energy);
        ctx.beginPath();
        ctx.ellipse(center.x, center.y, 6, 10, .32, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (id === 'montage_edit') {
      for (let lane = 0; lane < 3; lane++) {
        for (let clip = 0; clip < 4; clip++) {
          const x = .08 + clip * .21 + .04 * (lane % 2);
          const y = 18 + lane * 8;
          pane(x, x + .16, y, y + 4, hexToRgba(accent, (.44 + .13 * (lane % 2)) * energy));
        }
      }
    } else if (id === 'render_qa') {
      drawIsoPoly(ctx, [wall(.34, 24), wall(.60, 33), wall(.34, 42)], hexToRgba(accent, .81 * energy));
      pane(.13, .92, 17, 20, hexToRgba(accent, .23 * energy));
      pane(.13, .13 + officeNode.progress * .79, 17, 20, hexToRgba(accent, .9 * energy));
    } else {
      for (let row = 0; row < 3; row++) pane(.13 + row * .08, .68 + row * .08, 18 + row * 8, 22 + row * 8,
        hexToRgba(accent, (.38 + row * .10) * energy), hexToRgba(accent, .48 * energy));
    }
    ctx.restore();
  }

  // Maquinaria / mobiliario principal de cada sala sobre el suelo
  const baseColors = {
    top: isActive ? '#a1b1c2' : '#788ca2',
    left: '#405268',
    right: '#2b3b4e',
    stroke: hexToRgba(accent, 0.35 * energy + 0.12),
    lineWidth: 0.8,
  };

  // Bandejas y estantes junto a la pared larga, detrás del área de trabajo.
  for (let level = 0; level < 3; level++) {
    drawIsoBox(ctx, fp.minX + 0.08, fp.minY + 1.55, 0.38, 1.1, 5 + level * 11, 3, baseColors);
    drawIsoBox(ctx, fp.minX + 0.13, fp.minY + 1.66 + level * 0.15, 0.25, 0.38, 8 + level * 11, 6, {
      top: hexToRgba(accent, 0.82),
      left: '#afbdce',
      right: '#64748a',
    });
  }

  if (id === 'story_script') {
    // Escritorios de guion con documentos apilados.
    drawIsoBox(ctx, fp.minX + 0.55, fp.minY + 0.9, 1.0, 0.7, 0, 12, baseColors);
    drawIsoBox(ctx, fp.minX + 2.25, fp.minY + 0.95, 1.35, 0.8, 0, 12, baseColors);
    drawIsoBox(ctx, fp.minX + 2.48, fp.minY + 1.08, 0.7, 0.52, 12, 4, {
      top: '#f2f0df', left: '#9da5a5', right: '#728595',
    });
    if (isActive) {
      const h = worldToIso(fp.minX + 1.05, fp.minY + 1.25, 22 + Math.sin(timeSec * 3) * 2);
      ctx.fillStyle = hexToRgba(accent, 0.45);
      ctx.fillRect(h.x - 9, h.y - 5, 18, 10);
    }
  } else if (id === 'voice_audio') {
    // Cabina de voz acristalada + consola de mezcla
    drawIsoBox(ctx, fp.minX + 0.4, fp.minY + 0.5, 1.15, 1.15, 0, 30, {
      top: hexToRgba(accent, 0.18 * energy + 0.06),
      left: hexToRgba(accent, 0.12 * energy + 0.04),
      right: hexToRgba(accent, 0.08 * energy + 0.04),
      stroke: hexToRgba(accent, 0.65 * energy),
      lineWidth: 1,
    });
    drawIsoBox(ctx, fp.minX + 2.1, fp.minY + 1.1, 1.85, 1.0, 0, 11, baseColors);
    for (let fader = 0; fader < 6; fader++) {
      const gx = fp.minX + 2.23 + fader * 0.25;
      drawIsoBox(ctx, gx, fp.minY + 1.26, 0.10, 0.55, 11.3, 1.4, {
        top: fader % 2 ? '#ffc884' : '#e5edf4', left: '#29384a', right: '#29384a',
      });
    }
  } else if (id === 'visual_story') {
    // Mesa luminosa de storyboard central
    drawIsoBox(ctx, fp.minX + 0.95, fp.minY + 0.85, 1.7, 1.2, 0, 12, {
      ...baseColors,
      top: hexToRgba(accent, 0.25 * energy + 0.08),
    });
  } else if (id === 'flow_gen') {
    // Dos cápsulas de generación audiovisual Flow con núcleo luminoso
    for (let i = 0; i < 2; i++) {
      const gx = fp.minX + 0.55 + i * 1.25;
      drawIsoBox(ctx, gx, fp.minY + 0.6, 0.85, 0.85, 0, 28, {
        top: '#2a2244',
        left: hexToRgba(accent, 0.22 * energy + 0.08),
        right: '#171329',
        stroke: hexToRgba(accent, 0.72 * energy),
        lineWidth: 1,
      });
      if (isActive) {
        const core = worldToIso(gx + 0.42, fp.minY + 1.02, 16 + Math.sin(timeSec * 5 + i) * 4);
        ctx.fillStyle = hexToRgba('#c4b5fd', 0.85);
        ctx.beginPath();
        ctx.arc(core.x, core.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (id === 'montage_edit') {
    // Consola lineal larga de montaje multipista
    drawIsoBox(ctx, fp.minX + 0.55, fp.minY + 0.95, 2.45, 0.8, 0, 12, baseColors);
    if (lod >= 1) {
      const pL = worldToIso(fp.minX + 0.75, fp.minY + 1.35, 13.5);
      const pR = worldToIso(fp.minX + 2.8, fp.minY + 1.35, 13.5);
      ctx.strokeStyle = hexToRgba(accent, 0.8 * energy);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(pL.x, pL.y);
      ctx.lineTo(pR.x, pR.y);
      ctx.stroke();
    }
  } else if (id === 'direction') {
    // Mesa táctica circular/octagonal de dirección con holograma central
    drawIsoBox(ctx, fp.minX + 1.05, fp.minY + 0.9, 1.45, 1.15, 0, 12, baseColors);
    if (isActive || isDone) {
      const c = worldToIso(fp.minX + 1.77, fp.minY + 1.47, 23);
      ctx.strokeStyle = hexToRgba(accent, 0.75 * energy);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, 13, 6.5, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (id === 'assets_remotion') {
    // Bóveda de capas transparentes + escáner óptico
    drawIsoBox(ctx, fp.minX + 0.55, fp.minY + 0.7, 1.0, 0.9, 0, 14, baseColors);
    for (let layer = 0; layer < 3; layer++) {
      const z = 14 + layer * 7 + (isActive ? Math.sin(timeSec * 3.2 + layer) * 1.8 : 0);
      const a = worldToIso(fp.minX + 1.95, fp.minY + 0.8, z);
      const b = worldToIso(fp.minX + 2.85, fp.minY + 0.8, z);
      const c = worldToIso(fp.minX + 2.85, fp.minY + 1.55, z);
      const d = worldToIso(fp.minX + 1.95, fp.minY + 1.55, z);
      drawIsoPoly(ctx, [a, b, c, d], hexToRgba(accent, 0.18 * energy), hexToRgba(accent, 0.7 * energy), 0.9);
    }
  } else if (id === 'render_qa') {
    // Núcleo de renderizado 1080×1920 con anillo giratorio
    drawIsoBox(ctx, fp.minX + 1.05, fp.minY + 0.8, 1.45, 1.3, 0, 18, {
      top: '#321c18',
      left: '#241412',
      right: '#1a0f0e',
      stroke: hexToRgba(accent, 0.8 * energy),
      lineWidth: 1.1,
    });
    const core = worldToIso(fp.minX + 1.77, fp.minY + 1.45, 29);
    ctx.strokeStyle = hexToRgba(accent, 0.9 * energy);
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.ellipse(core.x, core.y, 14, 7, 0, timeSec * (isActive ? 3 : 0.4), timeSec * (isActive ? 3 : 0.4) + Math.PI * 1.45);
    ctx.stroke();
  }
}

/**
 * Umbral bajo para dejar a la vista las estaciones de trabajo y los robots.
 */
export function drawOfficeShellFront(ctx, officeNode, { timeSec = 0 } = {}) {
  const spec = officeNode.spec;
  const fp = getOfficeFootprint(spec);
  const light = getStateLighting(officeNode.state, spec.accent, timeSec);
  const frontGlassH = 7;

  const f10 = worldToIso(fp.maxX, fp.minY, 0);
  const f11 = worldToIso(fp.maxX, fp.maxY, 0);
  const f01 = worldToIso(fp.minX, fp.maxY, 0);

  const g10 = worldToIso(fp.maxX, fp.minY, frontGlassH);
  const g11 = worldToIso(fp.maxX, fp.maxY, frontGlassH);
  const g01 = worldToIso(fp.minX, fp.maxY, frontGlassH);

  // Borde frontal de la plataforma.
  drawIsoPoly(
    ctx,
    [f01, f11, g11, g01],
    'rgba(65, 85, 108, 0.58)',
    hexToRgba(light.rimColor, light.rimAlpha * 0.65),
    1,
  );
  drawIsoPoly(
    ctx,
    [f10, f11, g11, g10],
    'rgba(45, 63, 83, 0.52)',
    hexToRgba(light.rimColor, light.rimAlpha * 0.55),
    1,
  );
  const { left, door } = getOfficeEntrance(spec);
  const a = worldToIso(door.gx - (left ? .33 : 0), door.gy - (left ? 0 : .33), 0);
  const b = worldToIso(door.gx + (left ? .33 : 0), door.gy + (left ? 0 : .33), 0);
  ctx.strokeStyle = hexToRgba(spec.accent, .76);
  ctx.lineWidth = 2.25;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y + 2);
  ctx.lineTo(a.x, a.y - 20);
  ctx.lineTo(b.x, b.y - 20);
  ctx.lineTo(b.x, b.y + 2);
  ctx.stroke();

  const emitter = getOfficeTransmitter(spec);
  roundRectPath(ctx, emitter.x - 4, emitter.y - 10, 8, 16, 2);
  ctx.fillStyle = hexToRgba(spec.accent, officeNode.state === OFFICE_STATES.ACTIVE ? .91 : .43);
  ctx.fill();
}

export function drawOfficeLabel(ctx, officeNode, { selected, hovered, lod, zoom, timeSec }) {
  const spec = officeNode.spec;
  const fp = getOfficeFootprint(spec);
  const light = getStateLighting(officeNode.state, spec.accent, timeSec);
  const headerZ = spec.wallZ + (spec.gw + spec.gh) * ISO_HALF_H * 0.5 + 4;
  const headerPos = spec.label || worldToIso(spec.cx, spec.cy, headerZ);
  const scale = Math.max(1, 0.84 / zoom);
  ctx.save();
  ctx.translate(headerPos.x, headerPos.y);
  ctx.scale(scale, scale);
  ctx.font = '650 13px "StudioGeist", system-ui, sans-serif';
  const titleText = spec.shortName;
  const textW = ctx.measureText(titleText).width;
  const pillW = textW + 33;
  const pillH = 26;
  const px = -pillW * 0.5;
  const py = -pillH * 0.5;

  ctx.fillStyle = '#101823';
  ctx.strokeStyle = selected ? '#f8fafc' : hovered ? spec.accent : '#748498';
  ctx.lineWidth = selected ? 2.2 : 1.4;
  roundRectPath(ctx, px, py, pillW, pillH, 5);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = light.badgeText;
  ctx.beginPath();
  ctx.arc(px + 11, 0, 3.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f1f5f9';
  ctx.textBaseline = 'middle';
  ctx.fillText(titleText, px + 21, 0.5);

  if (officeNode.progress > 0 && officeNode.progress < 1) {
    const barW = pillW - 12;
    const barX = px + 6;
    const barY = py + pillH - 3.5;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.fillRect(barX, barY, barW, 2.2);
    ctx.fillStyle = light.badgeText;
    ctx.fillRect(barX, barY, barW * officeNode.progress, 2.2);
  }

  ctx.restore();
  ctx.save();
  ctx.textBaseline = 'middle';

  // Etiqueta discreta de estado debajo del bloque frontal en LOD >= 1
  if (lod >= 1) {
    const badgePos = worldToIso(fp.maxX, fp.maxY, -2);
    ctx.font = '700 8.5px "StudioMono", ui-monospace, monospace';
    const stText =
      officeNode.state === OFFICE_STATES.ACTIVE
        ? `${Math.round(officeNode.progress * 100)}%`
        : light.statusLabel;
    const stW = ctx.measureText(stText).width + 12;
    ctx.fillStyle = light.badgeBg;
    roundRectPath(ctx, badgePos.x - stW * 0.5, badgePos.y + 8, stW, 14, 4);
    ctx.fill();
    ctx.fillStyle = light.badgeText;
    ctx.textAlign = 'center';
    ctx.fillText(stText, badgePos.x, badgePos.y + 15.5);
    ctx.textAlign = 'left';
  }

  ctx.restore();
}

export function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}
