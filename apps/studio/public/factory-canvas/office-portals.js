import { OFFICE_STATES } from './catalog.js';
import { getOfficeEntrance, getMontageDoorway, worldToIso } from './iso-math.js';
import { hexToRgba } from './office-blueprints.js';

const CELL_SIZE = 256;
const ATLAS_COLUMNS = 4;

const PORTAL_INDEX = {
  story_script: 0,
  voice_audio: 1,
  visual_story: 2,
  flow_gen: 3,
  montage_edit: 4,
  assets_remotion: 5,
  direction: 6,
  render_qa: 7,
};

const PORTAL_ACCENT = {
  story_script: '#5eead4',
  voice_audio: '#fbbf24',
  visual_story: '#38bdf8',
  flow_gen: '#c084fc',
  montage_edit: '#fb923c',
  assets_remotion: '#60a5fa',
  direction: '#f472b6',
  render_qa: '#ff8a5b',
};

const atlas = typeof Image === 'function' ? new Image() : null;
if (atlas) {
  atlas.decoding = 'async';
  // Recurso gráfico opcional omitido en la edición pública.
}

function getDoorGeometry(spec) {
  if (spec.id === 'montage_edit') {
    const { y, opening, end } = getMontageDoorway(spec);
    return {
      gx: (opening + end) / 2,
      gy: y - 0.03,
      halfW: (end - opening) / 2,
      archH: 29,
    };
  }
  const { door } = getOfficeEntrance(spec);
  return {
    gx: door.gx,
    gy: door.gy - 0.03,
    halfW: 0.61,
    archH: 27,
  };
}

function drawDoorEnergyVeil(ctx, geom, {
  color,
  alpha,
  timeSec,
  motion,
  mode, // 'working' | 'next' | 'completed'
}) {
  const { gx, gy, halfW, archH } = geom;
  const bl = worldToIso(gx - halfW * 0.72, gy, 0.5);
  const br = worldToIso(gx + halfW * 0.72, gy, 0.5);
  const tr = worldToIso(gx + halfW * 0.72, gy, archH * 0.86);
  const tl = worldToIso(gx - halfW * 0.72, gy, archH * 0.86);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(bl.x, bl.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(tr.x, tr.y);
  ctx.lineTo(tl.x, tl.y);
  ctx.closePath();

  const cx = (bl.x + br.x) * 0.5;
  const topY = (tl.y + tr.y) * 0.5;
  const botY = (bl.y + br.y) * 0.5;

  const grad = ctx.createLinearGradient(cx, topY, cx, botY);
  if (mode === 'working') {
    grad.addColorStop(0, hexToRgba('#ffffff', alpha * 0.34));
    grad.addColorStop(0.38, hexToRgba(color, alpha * 0.42));
    grad.addColorStop(1, hexToRgba(color, alpha * 0.14));
  } else if (mode === 'next') {
    grad.addColorStop(0, hexToRgba(color, alpha * 0.08));
    grad.addColorStop(0.5, hexToRgba(color, alpha * 0.26));
    grad.addColorStop(1, hexToRgba('#e0f2fe', alpha * 0.34));
  } else {
    grad.addColorStop(0, hexToRgba('#a7f3d0', alpha * 0.12));
    grad.addColorStop(1, hexToRgba('#10b981', alpha * 0.24));
  }
  ctx.fillStyle = grad;
  ctx.fill();

  // Clip para líneas holográficas de escaneo / energía dentro del vano de la puerta
  ctx.clip();
  if (mode === 'next' || mode === 'working') {
    const scanSpeed = mode === 'working' ? 1.15 : 0.62;
    const scanT = motion ? ((timeSec * scanSpeed) % 1) : 0.45;
    const scanZ = (mode === 'next' ? (1 - scanT) : scanT) * archH * 0.88;
    const sl = worldToIso(gx - halfW * 0.82, gy, scanZ);
    const sr = worldToIso(gx + halfW * 0.82, gy, scanZ);
    ctx.strokeStyle = hexToRgba('#ffffff', alpha * 0.88);
    ctx.lineWidth = mode === 'working' ? 2.1 : 1.7;
    ctx.beginPath();
    ctx.moveTo(sl.x, sl.y);
    ctx.lineTo(sr.x, sr.y);
    ctx.stroke();

    ctx.strokeStyle = hexToRgba(color, alpha * 0.55);
    ctx.lineWidth = 5.5;
    ctx.stroke();
  }

  if (mode === 'working') {
    // 4 hebras luminosas verticales ascendiendo dentro del umbral activo
    for (let i = 0; i < 4; i++) {
      const frac = -0.5 + (i + 0.5) * 0.33;
      const rise = motion ? ((timeSec * 1.4 + i * 0.27) % 1) : (0.2 + i * 0.2);
      const p0 = worldToIso(gx + halfW * frac, gy, rise * archH * 0.65);
      const p1 = worldToIso(gx + halfW * frac, gy, Math.min(archH * 0.9, (rise + 0.28) * archH * 0.65));
      ctx.strokeStyle = hexToRgba('#ffffff', Math.sin(rise * Math.PI) * alpha * 0.8);
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }
  }
  ctx.restore();

  // Pequeños destellos en el dintel / umbral
  if (mode === 'working' || mode === 'next' || mode === 'completed') {
    const lintelL = worldToIso(gx - halfW * 0.72, gy, archH * 0.92);
    const lintelR = worldToIso(gx + halfW * 0.72, gy, archH * 0.92);
    ctx.save();
    ctx.strokeStyle = hexToRgba(mode === 'completed' ? '#6ee7b7' : color, alpha * 0.85);
    ctx.lineWidth = mode === 'working' ? 2.4 : 1.8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(lintelL.x, lintelL.y);
    ctx.lineTo(lintelR.x, lintelR.y);
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * Dibuja la puerta temática desde el sprite atlas único (`office-portals.webp`, 4×2)
 * con efectos animados de estado (trabajando, siguiente a punto de empezar, terminada o standby).
 * Devuelve true si dibujó el sprite; false para mantener fallback geométrico si aún no carga.
 */
export function drawOfficePortalSprite(ctx, spec, {
  state = OFFICE_STATES.IDLE,
  working = false,
  completed = false,
  isNext = false,
  timeSec = 0,
  motion = true,
} = {}) {
  if (!atlas?.complete || !atlas.naturalWidth) return false;
  const idx = PORTAL_INDEX[spec.id];
  if (idx === undefined) return false;

  const geom = getDoorGeometry(spec);
  const baseCenter = worldToIso(geom.gx, geom.gy, 0);
  const leftPost = worldToIso(geom.gx - geom.halfW, geom.gy, 0);
  const rightPost = worldToIso(geom.gx + geom.halfW, geom.gy, 0);
  // En office-portals.webp las 8 puertas tienen distancia horizontal entre centros de pies ≈ 112px
  // y punto medio de pies anclado exactamente en (128, 216) de cada celda 256×256 con pendiente 11/26.
  const footSpanX = Math.abs(rightPost.x - leftPost.x);
  const drawSize = Math.max(58, footSpanX * (256 / 112));

  const isError = state === OFFICE_STATES.ERROR;
  const accent = isError
    ? '#f87171'
    : completed
      ? '#34d399'
      : isNext
        ? '#7dd3fc'
        : (PORTAL_ACCENT[spec.id] || spec.accent || '#38bdf8');
  const pulse = motion ? 0.65 + 0.35 * Math.sin(timeSec * (working ? 4.4 : 2.9) + (spec.order || 0) * 0.7) : 0.88;

  // 1. Halo ambiental detrás de la puerta según estado
  if (working || isNext || completed || isError) {
    const auraCenter = worldToIso(geom.gx, geom.gy, geom.archH * 0.52);
    const auraR = drawSize * (working ? 0.68 : isNext ? 0.58 : 0.50);
    const aura = ctx.createRadialGradient(auraCenter.x, auraCenter.y, auraR * 0.08, auraCenter.x, auraCenter.y, auraR);
    const auraAlpha = working ? 0.44 * pulse : isNext ? 0.36 * pulse : isError ? 0.36 * pulse : 0.26;
    aura.addColorStop(0, hexToRgba(accent, auraAlpha));
    aura.addColorStop(0.55, hexToRgba(accent, auraAlpha * 0.38));
    aura.addColorStop(1, hexToRgba(accent, 0));
    ctx.save();
    ctx.fillStyle = aura;
    ctx.fillRect(auraCenter.x - auraR, auraCenter.y - auraR, auraR * 2, auraR * 2);
    ctx.restore();
  }

  // 2. Cortina holográfica / energética dentro del vano de la puerta
  if (working) {
    drawDoorEnergyVeil(ctx, geom, { color: accent, alpha: 0.9 * pulse, timeSec, motion, mode: 'working' });
  } else if (isNext) {
    drawDoorEnergyVeil(ctx, geom, { color: '#7dd3fc', alpha: 0.82 * pulse, timeSec, motion, mode: 'next' });
  } else if (completed) {
    drawDoorEnergyVeil(ctx, geom, { color: '#34d399', alpha: 0.42, timeSec, motion, mode: 'completed' });
  }

  // 3. Sprite único recortado del atlas 4×2 anclado exacto en el punto medio de pies (0.50, 216/256)
  const cellW = atlas.naturalWidth / ATLAS_COLUMNS;
  const cellH = atlas.naturalHeight / 2;
  const sx = (idx % ATLAS_COLUMNS) * cellW;
  const sy = Math.floor(idx / ATLAS_COLUMNS) * cellH;
  const drawX = baseCenter.x - drawSize * (128 / 256);
  const drawY = baseCenter.y - drawSize * (216 / 256);

  ctx.save();
  if (!working && !completed && !isNext && !isError) {
    ctx.globalAlpha *= 0.68;
  }
  ctx.drawImage(atlas, sx, sy, cellW, cellH, drawX, drawY, drawSize, drawSize);

  // Reflejo luminoso superior sobre la puerta cuando está activa o lista para empezar
  if (working || isNext) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = working ? 0.22 * pulse : 0.16 * pulse;
    ctx.drawImage(atlas, sx, sy, cellW, cellH, drawX, drawY, drawSize, drawSize);
  }
  ctx.restore();

  // 4. Chispas sutiles en la base de ambos pilares mientras trabaja activamente
  if (working && motion) {
    ctx.save();
    for (const side of [-0.66, 0.66]) {
      for (let k = 0; k < 2; k++) {
        const life = ((timeSec * 1.35 + k * 0.5 + (side > 0 ? 0.25 : 0)) % 1);
        const pt = worldToIso(geom.gx + side, geom.gy + 0.08, 3 + life * 24);
        const a = Math.sin(life * Math.PI) * 0.85;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 1.5 * (1 - life * 0.4), 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba('#ffffff', a);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  return true;
}
