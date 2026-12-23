/**
 * Zócalos arquitectónicos, numeración integrada en los rótulos y balizas de estado.
 */

import { OFFICE_STATES, OFFICES_CATALOG, isOfficeWorking } from './catalog.js';
import { getAssemblyPanelBounds, getControlDeckY, getOfficeFootprint, worldToIso } from './iso-math.js';

function hexToRgba(hex, alpha = 1) {
  const clean = String(hex || '#38bdf8').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return `rgba(56, 189, 248, ${alpha})`;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export const STATION_ORDER = Object.freeze([
  'story_script',
  'voice_audio',
  'visual_story',
  'flow_gen',
  'montage_edit',
  'assets_remotion',
  'direction',
  'render_qa',
]);

export const STATION_STEP_NUMBER = Object.freeze(
  Object.fromEntries(STATION_ORDER.map((id, idx) => [id, String(idx + 1).padStart(2, '0')])),
);

export function getOfficeStepNumber(office) {
  return STATION_STEP_NUMBER[office.id] ?? (Number.isInteger(office.order) ? String(office.order).padStart(2, '0') : '');
}

/**
 * Calcula de forma puramente visual la siguiente estación recomendada
 * en Pipeline Real sin mutar jamás office.state ni office.progress.
 */
export function getRecommendedNextOfficeId(orchestrator) {
  if (!orchestrator || orchestrator.previewState?.kind === 'preview') return null;
  const offices = orchestrator.offices;
  if (!offices) return null;

  for (const office of offices.values()) {
    if (isOfficeWorking(office.state) || office.state === OFFICE_STATES.ERROR) {
      return null;
    }
  }

  for (const id of STATION_ORDER) {
    const office = offices.get(id);
    if (!office || office.state !== OFFICE_STATES.IDLE) continue;
    const deps = typeof orchestrator.getDependencies === 'function'
      ? orchestrator.getDependencies(id)
      : (office.spec?.dependsOn || []);
    const depsMet = deps.every((depId) => offices.get(depId)?.state === OFFICE_STATES.COMPLETED);
    if (depsMet) return id;
  }

  return null;
}

function getOfficeFootprintPoly(spec, pad = 0) {
  const fp = getOfficeFootprint(spec);
  return [
    worldToIso(fp.minX - pad, fp.minY - pad),
    worldToIso(fp.maxX + pad, fp.minY - pad),
    worldToIso(fp.maxX + pad, fp.maxY + pad),
    worldToIso(fp.minX - pad, fp.maxY + pad),
  ];
}

/**
 * Capa estática sobre el pavimento del campus:
 * plintos individuales con sombra de contacto bajo cada oficina y luz cálida en la base de la Torre.
 * Sin cables ni líneas en el suelo para preservar el vuelo inalámbrico original de paquetes.
 */
export function drawStaticPlazaConduits(ctx, catalog = OFFICES_CATALOG) {
  ctx.save();

  // 1. Plintos rebajados + sombra de contacto bajo cada oficina
  for (const spec of catalog) {
    const shadowPoly = getOfficeFootprintPoly(spec, 0.24).map(({ x, y }) => ({ x: x + 2, y: y + 6.5 }));
    ctx.beginPath();
    ctx.moveTo(shadowPoly[0].x, shadowPoly[0].y);
    for (let i = 1; i < shadowPoly.length; i++) ctx.lineTo(shadowPoly[i].x, shadowPoly[i].y);
    ctx.closePath();
    ctx.fillStyle = 'rgba(4, 7, 13, 0.48)';
    ctx.fill();

    const plinthPoly = getOfficeFootprintPoly(spec, 0.16);
    ctx.beginPath();
    ctx.moveTo(plinthPoly[0].x, plinthPoly[0].y);
    for (let i = 1; i < plinthPoly.length; i++) ctx.lineTo(plinthPoly[i].x, plinthPoly[i].y);
    ctx.closePath();
    ctx.fillStyle = 'rgba(18, 24, 34, 0.52)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(138, 156, 182, 0.18)';
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }

  // 2. Halo cálido ambiental bajo la base de la Torre 9:16
  const panel = getAssemblyPanelBounds();
  const deckY = getControlDeckY();
  const towerGlowX = panel.x + panel.width * 0.45;
  const towerGlowY = deckY + 20;
  ctx.save();
  ctx.translate(towerGlowX, towerGlowY);
  ctx.scale(1, 0.34);
  const glow = ctx.createRadialGradient(0, 0, 14, 0, 0, 220);
  glow.addColorStop(0, 'rgba(255, 168, 92, 0.18)');
  glow.addColorStop(0.55, 'rgba(94, 182, 232, 0.08)');
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(-220, -220, 440, 440);
  ctx.restore();

  ctx.restore();
}

/**
 * Halos perimetrales de zócalo sincronizados con el estado de cada oficina.
 */
export function drawLivePlazaConduits(ctx, offices, {
  timeSec = 0,
  motion = true,
  recommendedNextId = null,
  selectedOfficeId = null,
  hoveredOfficeId = null,
} = {}) {
  ctx.save();

  for (const node of offices) {
    const isDone = node.state === OFFICE_STATES.COMPLETED;
    const isWorking = isOfficeWorking(node.state);
    const isError = node.state === OFFICE_STATES.ERROR;
    const isNext = node.id === recommendedNextId;
    const isSelected = node.id === selectedOfficeId;
    const isHovered = node.id === hoveredOfficeId;

    drawOfficePlinthStatus(ctx, node, {
      isDone,
      isWorking,
      isError,
      isNext,
      isSelected,
      isHovered,
      timeSec,
      motion,
    });
  }

  ctx.restore();
}

function samplePolygonPerimeter(poly, t) {
  const wrapped = ((t % 1) + 1) % 1;
  const edges = [];
  let total = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    edges.push({ a, b, len });
    total += len;
  }
  let target = wrapped * total;
  for (const edge of edges) {
    if (target <= edge.len || edge === edges[edges.length - 1]) {
      const f = edge.len > 0 ? Math.min(1, target / edge.len) : 0;
      return { x: edge.a.x + (edge.b.x - edge.a.x) * f, y: edge.a.y + (edge.b.y - edge.a.y) * f };
    }
    target -= edge.len;
  }
  return poly[0];
}

function drawPolygonPath(ctx, poly) {
  ctx.beginPath();
  ctx.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y);
  ctx.closePath();
}

function drawOfficePlinthStatus(ctx, node, {
  isDone, isWorking, isError, isSelected, isHovered, timeSec, motion,
}) {
  // Las oficinas pendientes (incluida la siguiente, que solo palpita en su rampa de entrada) no iluminan el zócalo completo.
  if (!isDone && !isWorking && !isError && !isSelected && !isHovered) return;

  const spec = node.spec;
  const poly = getOfficeFootprintPoly(spec, 0.19);
  const pulse = motion ? 0.62 + 0.38 * Math.sin(timeSec * 2.8 + spec.order * 0.7) : 0.85;
  const center = worldToIso(spec.cx, spec.cy);

  const color = isError
    ? '#ef4444'
    : isWorking
      ? '#ff6e4d'
      : isDone
        ? '#10b981'
        : '#e2e8f0';

  // Foco ambiental en el suelo alrededor de la oficina
  if (isDone || isWorking || isError) {
    ctx.save();
    ctx.translate(center.x, center.y + 8);
    ctx.scale(1, 0.44);
    const radius = isWorking ? 176 : isDone ? 162 : 152;
    const glow = ctx.createRadialGradient(0, 0, 22, 0, 0, radius);
    const strength = isWorking ? 0.28 * pulse : isError ? 0.24 * pulse : 0.21;
    glow.addColorStop(0, hexToRgba(color, strength));
    glow.addColorStop(0.58, hexToRgba(color, strength * 0.42));
    glow.addColorStop(1, hexToRgba(color, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
    ctx.restore();
  }

  // Onda lenta expansiva en el piso para estaciones YA TERMINADAS (2 anillos serenos en ciclo de 3.8s)
  if (isDone) {
    const cycleSec = 3.8;
    const ripples = motion ? [0, 0.5] : [0.22];
    ctx.save();
    for (const offset of ripples) {
      const progress = motion ? ((timeSec / cycleSec + spec.order * 0.17 + offset) % 1) : offset;
      const eased = 1 - Math.pow(1 - progress, 2);
      const pad = 0.2 + eased * 0.82;
      const alpha = Math.sin(progress * Math.PI) * (1 - progress * 0.35) * 0.58;
      if (alpha <= 0.02) continue;
      const ripplePoly = getOfficeFootprintPoly(spec, pad);
      drawPolygonPath(ctx, ripplePoly);
      ctx.strokeStyle = hexToRgba('#34d399', alpha * 0.36);
      ctx.lineWidth = 4.6;
      ctx.stroke();
      ctx.strokeStyle = hexToRgba('#6ee7b7', alpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();
  }

  // Contorno perimetral nítido sobre el zócalo
  ctx.save();
  drawPolygonPath(ctx, poly);

  if (isSelected) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.strokeStyle = hexToRgba(isDone ? '#34d399' : '#ff6e4d', 0.42);
    ctx.lineWidth = 6.5;
    ctx.stroke();
  } else if (isWorking || isError) {
    ctx.strokeStyle = hexToRgba(color, 0.36 * pulse);
    ctx.lineWidth = 6.5;
    ctx.stroke();
    ctx.strokeStyle = hexToRgba(color, 0.94);
    ctx.lineWidth = 2.25;
    ctx.stroke();

    // Destellos veloces recorriendo el perímetro mientras trabaja activamente
    if (isWorking && motion) {
      for (const phaseOffset of [0, 0.5]) {
        const headT = (timeSec * 0.46 + spec.order * 0.13 + phaseOffset) % 1;
        for (let step = 0; step < 7; step++) {
          const pt = samplePolygonPerimeter(poly, headT - step * 0.016);
          const fade = 1 - step / 7;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 1.6 + fade * 2.2, 0, Math.PI * 2);
          ctx.fillStyle = hexToRgba(step === 0 ? '#fff3e6' : '#ff9d7a', fade * 0.86);
          ctx.fill();
        }
      }
    }
  } else if (isDone) {
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.30)';
    ctx.lineWidth = 5.6;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(110, 231, 183, 0.88)';
    ctx.lineWidth = 2.0;
    ctx.stroke();
  } else if (isHovered) {
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.52)';
    ctx.lineWidth = 1.8;
    ctx.stroke();
  }
  ctx.restore();
}

const COMPLETED_MOTE_COLORS = ['#6ee7b7', '#a7f3d0', '#34d399', '#fde68a'];
const COMPLETED_MOTE_SEEDS = Array.from({ length: 14 }, (_, idx) => ({
  perimeterT: (idx / 14 + ((idx * 37) % 19) * 0.004) % 1,
  phaseOffset: ((idx * 0.29) % 1),
  speed: 0.21 + (idx % 4) * 0.045,
  rise: 46 + (idx % 5) * 14,
  sway: 3.5 + (idx % 3) * 2.4,
  size: 1.55 + (idx % 3) * 0.65,
  color: COMPLETED_MOTE_COLORS[idx % COMPLETED_MOTE_COLORS.length],
}));

/**
 * Partículas luminosas diminutas ascendiendo suavemente alrededor de las estaciones
 * completadas — inconfundible desde vista panorámica sin ningún ícono flotante.
 */
export function drawCompletedOfficeParticles(ctx, node, { timeSec = 0, motion = true } = {}) {
  if (!node || node.state !== OFFICE_STATES.COMPLETED) return;
  const spec = node.spec;
  const poly = getOfficeFootprintPoly(spec, 0.14);

  ctx.save();
  for (let i = 0; i < COMPLETED_MOTE_SEEDS.length; i++) {
    const seed = COMPLETED_MOTE_SEEDS[i];
    const life = motion
      ? ((timeSec * seed.speed + seed.phaseOffset + spec.order * 0.11) % 1)
      : (0.2 + (i % 5) * 0.15);
    const base = samplePolygonPerimeter(poly, seed.perimeterT);
    const swayX = motion ? Math.sin(timeSec * 1.45 + i * 1.9) * seed.sway : 0;
    const x = base.x + swayX;
    const y = base.y - 4 - life * seed.rise;
    // Fade-in rápido al despegar del zócalo y fade-out suave sobre el techo
    const alpha = Math.sin(Math.pow(life, 0.72) * Math.PI) * 0.92;
    if (alpha <= 0.04) continue;

    const haloR = seed.size * 3.2;
    const halo = ctx.createRadialGradient(x, y, 0, x, y, haloR);
    halo.addColorStop(0, hexToRgba(seed.color, alpha * 0.72));
    halo.addColorStop(1, hexToRgba(seed.color, 0));
    ctx.fillStyle = halo;
    ctx.fillRect(x - haloR, y - haloR, haloR * 2, haloR * 2);

    ctx.beginPath();
    ctx.arc(x, y, seed.size * (1 - life * 0.28), 0, Math.PI * 2);
    ctx.fillStyle = hexToRgba('#ecfdf5', alpha);
    ctx.fill();
  }
  ctx.restore();
}

export function drawSignStepNumber(ctx, office, width) {
  const step = getOfficeStepNumber(office);
  if (!step) return;
  const x = -width / 2 + 23;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x - 10.5, -8, 21, 16, 2.5);
  ctx.fillStyle = '#1b2430';
  ctx.fill();
  ctx.strokeStyle = hexToRgba(office.accent, .74);
  ctx.lineWidth = .8;
  ctx.stroke();
  ctx.font = '800 12.5px "StudioMono", ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#edf6fa';
  ctx.fillText(step, x, .6);
  ctx.restore();
}

/**
 * Mantiene el export por compatibilidad, sin pintar círculos ni flechas flotantes
 * sobre los carteles: los 3 estados se comunican por luz, sombras y efectos en el campus.
 */
export function drawSignStatusBadge() {}
