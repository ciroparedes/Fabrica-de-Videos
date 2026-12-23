import { getOfficeArtworkTransform, getOfficeEntrance, officeArtworkPoint, worldToIso } from './iso-math.js';
import { hexToRgba } from './office-blueprints.js';
import { OFFICE_STATES, isOfficeWorking } from './catalog.js';
import { drawThemedOfficeExterior } from './office-exteriors.js';
import { getOfficeStepNumber } from './plaza-conduits.js';

const WORKING_LIGHT = Object.freeze({ working: true, completed: false, interior: 1, trim: 1, structure: 1.12 });
const WAITING_LIGHT = Object.freeze({ working: false, completed: false, interior: .34, trim: .12, structure: .54 });
const READY_LIGHT = Object.freeze({ working: false, completed: true, interior: .86, trim: .46, structure: .88 });
const ERROR_LIGHT = Object.freeze({ working: false, completed: false, interior: .74, trim: .42, structure: .82 });

export function getOfficePresentation(office, hasPendingDelivery) {
  if (office.state !== OFFICE_STATES.COMPLETED || !hasPendingDelivery) return office;
  return { ...office, state: OFFICE_STATES.FINALIZING, delivering: true, statusDetail: 'Enviando los últimos paquetes' };
}

export function getOfficeLighting(state) {
  if (isOfficeWorking(state)) return WORKING_LIGHT;
  if (state === OFFICE_STATES.COMPLETED) return READY_LIGHT;
  if (state === OFFICE_STATES.ERROR) return ERROR_LIGHT;
  return WAITING_LIGHT;
}

function strokeLine(ctx, from, to, color, width) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
}

export function drawOfficeModule(ctx, node, artwork, { approach, panoramic, timeSec, motion, lighting }) {
  const matrix = getOfficeArtworkTransform(node.spec);
  const { normal, dimmed, normalOverview, dimmedOverview } = artwork;
  const artworkSource = lighting.working || lighting.completed
    ? (panoramic ? normalOverview : normal)
    : (panoramic ? dimmedOverview : dimmed);
  ctx.save();
  ctx.transform(...matrix);
  ctx.drawImage(artworkSource, 0, 0, normal.naturalWidth, normal.naturalHeight);
  ctx.restore();

  const tint = node.spec.accent;
  const [west, corner, east] = [[308, 284], [772, 64], [1226, 284]].map(([x, y]) => officeArtworkPoint(matrix, x, y));
  for (const [from, to] of [[west, corner], [corner, east]]) {
    if (lighting.working) strokeLine(ctx, from, to, hexToRgba(tint, .24), 4.1);
    strokeLine(ctx, from, to, hexToRgba(tint, lighting.trim), 1.25);
  }

  // La rampa conserva luz de paso aun cuando la oficina está en espera.
  for (const [x0, y0, x1, y1] of [[241, 862, 343, 773], [388, 925, 486, 835]]) {
    const from = officeArtworkPoint(matrix, x0, y0);
    const to = officeArtworkPoint(matrix, x1, y1);
    const strength = lighting.trim * .66 + approach * .19;
    if (lighting.working) strokeLine(ctx, from, to, hexToRgba(tint, .19), 3.8);
    strokeLine(ctx, from, to, hexToRgba(tint, strength), 1.25);
  }

  ctx.save();
  ctx.globalAlpha *= lighting.interior;
  drawThemedOfficeExterior(ctx, node, { panoramic, timeSec, motion, intensity: lighting.trim });
  ctx.restore();
}

export function drawOfficeFasciaName(ctx, node, hasShell, { selected, hovered, lighting }) {
  const office = node.spec;
  const matrix = getOfficeArtworkTransform(office);
  if (office.id === 'montage_edit') return;
  const a = hasShell ? officeArtworkPoint(matrix, 687, 941)
    : worldToIso(office.cx + office.gw / 2, office.cy + office.gh / 2, -9);
  const b = hasShell ? officeArtworkPoint(matrix, 1251, 697)
    : worldToIso(office.cx + office.gw / 2, office.cy - office.gh / 2, -9);
  const width = b.x - a.x;
  if (width < 1) return;
  const label = [getOfficeStepNumber(office), office.shortName.toLocaleUpperCase('es')].filter(Boolean).join(' ');

  ctx.save();
  ctx.translate(a.x, a.y);
  ctx.transform(1, (b.y - a.y) / width, 0, 1, 0, 0);
  // La placa sube sobre el zócalo sin cambiar el plano ni la entrada de la oficina.
  const plate = ctx.createLinearGradient(0, -23, 0, 4);
  plate.addColorStop(0, lighting.working ? '#5a728a' : '#334557');
  plate.addColorStop(.17, lighting.working ? '#2c455a' : '#202f40');
  plate.addColorStop(1, '#101c2a');
  ctx.beginPath();
  ctx.moveTo(-4, -17);
  ctx.lineTo(2, -23);
  ctx.lineTo(width - 2, -23);
  ctx.lineTo(width + 3, -18);
  ctx.lineTo(width + 3, 4);
  ctx.lineTo(-4, 4);
  ctx.closePath();
  ctx.fillStyle = plate;
  ctx.fill();
  const faceEdge = lighting.working ? '#8b9fad' : '#516172';
  ctx.strokeStyle = selected ? '#a2bbca' : hovered ? '#8194a8' : faceEdge;
  ctx.lineWidth = .85;
  ctx.stroke();
  const trimStart = { x: 3, y: -22.5 };
  const trimEnd = { x: width - 3, y: -22.5 };
  if (lighting.working) strokeLine(ctx, trimStart, trimEnd, hexToRgba(office.accent, .25), 4.6);
  strokeLine(ctx, trimStart, trimEnd, hexToRgba(office.accent, lighting.trim), lighting.working ? 1.9 : 1.25);

  ctx.translate(width / 2, -.7);
  ctx.font = '780 23px "StudioGeist", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const compression = Math.min(1, (width - 10) / Math.max(1, ctx.measureText(label).width));
  ctx.scale(compression, 1);
  ctx.fillStyle = '#050d19';
  ctx.fillText(label, .6, 1.2);
  ctx.fillStyle = selected || lighting.working ? '#f5fbff' : '#b5c4d4';
  ctx.fillText(label, 0, 0);
  ctx.restore();
}

export function drawFallbackRamp(ctx, office, approach) {
  const entry = getOfficeEntrance(office);
  const a = worldToIso(entry.approach.gx, entry.approach.gy);
  const b = worldToIso(entry.inside.gx, entry.inside.gy);
  strokeLine(ctx, a, b, '#455666', 26);
  strokeLine(ctx, { x: a.x, y: a.y - 7 }, { x: b.x, y: b.y - 7 }, hexToRgba(office.accent, .48 + approach * .5), 1.8);
}
