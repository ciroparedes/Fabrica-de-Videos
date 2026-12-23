import { OFFICE_STATES } from './catalog.js';
import { hexToRgba } from './office-blueprints.js';
import { getOfficeStepNumber } from './plaza-conduits.js';

const ATLAS_COLUMNS = 2;
const ATLAS_ROWS = 4;

// Orden exacto 2×4 en scenery/office-signs.webp y scenery/office-signs-glow.webp (1360×672 HD)
const SIGN_INDEX = {
  story_script: 0,
  voice_audio: 1,
  visual_story: 2,
  flow_gen: 3,
  montage_edit: 4,
  assets_remotion: 5,
  direction: 6,
  render_qa: 7,
};

// Paleta neón calibrada para cada estación
const SIGN_NEON = {
  story_script:    { neon: '#2dd4bf', core: '#ccfbf1' },
  voice_audio:     { neon: '#fbbf24', core: '#fef3c7' },
  visual_story:    { neon: '#38bdf8', core: '#e0f2fe' },
  flow_gen:        { neon: '#c084fc', core: '#f3e8ff' },
  montage_edit:    { neon: '#fb923c', core: '#ffedd5' },
  assets_remotion: { neon: '#60a5fa', core: '#dbeafe' },
  direction:       { neon: '#f472b6', core: '#fce7f3' },
  render_qa:       { neon: '#ff7b54', core: '#ffedd5' },
};

// Proporción exacta de celda HD 680×168 (4.05:1), centrada en y = 84px (0.50).
// Al usar escala física 1:1 (officeSignScale = 1), este tamaño resulta legible en vista
// panorámica (45%) y 100% coherente con los postes y la oficina al acercar hasta 400%.
const DRAW_W = 166;
const DRAW_H = 41;
const BODY_CENTER_FRAC_Y = 0.5;

const SIGN_TITLE_FONT = '800 13.4px "StudioGeist", system-ui, sans-serif';
const SIGN_STEP_FONT = '800 10.6px "StudioMono", ui-monospace, monospace';

const atlas = typeof Image === 'function' ? new Image() : null;
if (atlas) {
  atlas.decoding = 'async';
  // Recurso gráfico opcional omitido en la edición pública.
}

const glowAtlas = typeof Image === 'function' ? new Image() : null;
if (glowAtlas) {
  glowAtlas.decoding = 'async';
  // Recurso gráfico opcional omitido en la edición pública.
}

// Lienzo auxiliar HD para pulsos eléctricos que recorren únicamente los tubos nativos del sprite
let fxCanvas = null;
let fxCtx = null;
function getFxBuffer() {
  if (fxCtx) return { canvas: fxCanvas, ctx: fxCtx };
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
  fxCanvas = document.createElement('canvas');
  fxCanvas.width = 340;
  fxCanvas.height = 84;
  fxCtx = fxCanvas.getContext('2d');
  return fxCtx ? { canvas: fxCanvas, ctx: fxCtx } : null;
}

function traceRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, rad);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawVolumetricSignBloom(ctx, color, coreColor, {
  strength = 1,
  wideScale = 1,
  downwardSpill = false,
}) {
  // 1. Halo atmosférico amplio detrás del letrero
  ctx.save();
  ctx.scale(1, 0.36);
  const outerR = 104 * wideScale;
  const outer = ctx.createRadialGradient(0, 0, 10, 0, 0, outerR);
  outer.addColorStop(0, hexToRgba(color, Math.min(1, 0.52 * strength)));
  outer.addColorStop(0.42, hexToRgba(color, Math.min(1, 0.25 * strength)));
  outer.addColorStop(0.76, hexToRgba(color, Math.min(1, 0.07 * strength)));
  outer.addColorStop(1, hexToRgba(color, 0));
  ctx.fillStyle = outer;
  ctx.fillRect(-outerR, -outerR, outerR * 2, outerR * 2);
  ctx.restore();

  // 2. Núcleo concentrado detrás del marco
  ctx.save();
  ctx.scale(1, 0.28);
  const innerR = 72 * wideScale;
  const inner = ctx.createRadialGradient(0, 0, 5, 0, 0, innerR);
  inner.addColorStop(0, hexToRgba(coreColor, Math.min(1, 0.36 * strength)));
  inner.addColorStop(0.55, hexToRgba(color, Math.min(1, 0.28 * strength)));
  inner.addColorStop(1, hexToRgba(color, 0));
  ctx.fillStyle = inner;
  ctx.fillRect(-innerR, -innerR, innerR * 2, innerR * 2);
  ctx.restore();

  // 3. Derrame luminoso sobre los postes debajo del letrero activo
  if (downwardSpill) {
    ctx.save();
    ctx.translate(0, 17);
    ctx.scale(1, 0.34);
    const spillR = 62;
    const spill = ctx.createRadialGradient(0, 0, 4, 0, 0, spillR);
    spill.addColorStop(0, hexToRgba(color, Math.min(1, 0.34 * strength)));
    spill.addColorStop(0.6, hexToRgba(color, Math.min(1, 0.11 * strength)));
    spill.addColorStop(1, hexToRgba(color, 0));
    ctx.fillStyle = spill;
    ctx.fillRect(-spillR, -spillR, spillR * 2, spillR * 2);
    ctx.restore();
  }
}

/**
 * Ilumina EXCLUSIVAMENTE los tubos neón / focos / tiras LED internos nativos
 * del sprite mediante `office-signs-glow.webp`.
 * - Activa: encendido neón saturado + núcleo blanco + pulso eléctrico deslizándose por los tubos.
 * - Completada: brillo nativo sobrio y respetuoso con el metal de la estación (sin teñir de verde neón el latón/oro).
 * - Siguiente / Error: acento sutil sobre el tubo interno.
 */
function drawNativeTrimGlow(ctx, {
  idx,
  drawX,
  drawY,
  working,
  completed,
  isNext,
  isError,
  neon,
  core,
  pulse,
  timeSec,
  motion,
  seed,
}) {
  if (!glowAtlas?.complete || !glowAtlas.naturalWidth) return;
  const cellW = glowAtlas.naturalWidth / ATLAS_COLUMNS;
  const cellH = glowAtlas.naturalHeight / ATLAS_ROWS;
  const sx = (idx % ATLAS_COLUMNS) * cellW;
  const sy = Math.floor(idx / ATLAS_COLUMNS) * cellH;

  if (working) {
    // Pase 1: Encendido neón limpio y definido sobre el tubo nativo exacto
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.shadowColor = neon;
    ctx.shadowBlur = 11;
    ctx.globalAlpha = Math.min(1, 0.88 * pulse);
    ctx.drawImage(glowAtlas, sx, sy, cellW, cellH, drawX, drawY, DRAW_W, DRAW_H);

    // Pase 2: Filamento brillante nítido sin quemar el metal alrededor
    ctx.shadowColor = core;
    ctx.shadowBlur = 3.5;
    ctx.globalAlpha = Math.min(1, 0.62 * pulse);
    ctx.drawImage(glowAtlas, sx, sy, cellW, cellH, drawX, drawY, DRAW_W, DRAW_H);
    ctx.restore();

    // Pase 3: Pulso eléctrico suave viajando estrictamente por los tubos nativos
    if (motion) {
      const fx = getFxBuffer();
      if (fx) {
        const { canvas: buf, ctx: bctx } = fx;
        const bw = buf.width;
        const bh = buf.height;
        bctx.clearRect(0, 0, bw, bh);
        bctx.globalCompositeOperation = 'source-over';
        bctx.drawImage(glowAtlas, sx, sy, cellW, cellH, 0, 0, bw, bh);

        const sweep = (timeSec * 0.58 + seed * 0.19) % 1;
        const waveX = -bw * 0.25 + sweep * (bw * 1.5);
        const grad = bctx.createLinearGradient(waveX - 52, 0, waveX + 52, bh * 0.3);
        grad.addColorStop(0, 'rgba(255,255,255,0)');
        grad.addColorStop(0.5, 'rgba(255,255,255,0.92)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        bctx.globalCompositeOperation = 'source-in';
        bctx.fillStyle = grad;
        bctx.fillRect(0, 0, bw, bh);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.shadowColor = '#ffffff';
        ctx.shadowBlur = 6;
        ctx.globalAlpha = 0.82;
        ctx.drawImage(buf, 0, 0, bw, bh, drawX, drawY, DRAW_W, DRAW_H);
        ctx.restore();
      }
    }
    return;
  }

  if (completed) {
    // En estado Completada conservamos la identidad cromática noble del marco
    // (sin pintar de verde chillón placas doradas/púrpura): solo un encendido sutil del tubo nativo.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.shadowColor = neon;
    ctx.shadowBlur = 4;
    ctx.globalAlpha = 0.34;
    ctx.drawImage(glowAtlas, sx, sy, cellW, cellH, drawX, drawY, DRAW_W, DRAW_H);
    ctx.restore();
    return;
  }

  const tintColor = isError ? '#f87171' : isNext ? '#7dd3fc' : null;
  if (!tintColor) return;

  const fx = getFxBuffer();
  if (!fx) return;
  const { canvas: buf, ctx: bctx } = fx;
  const bw = buf.width;
  const bh = buf.height;
  bctx.clearRect(0, 0, bw, bh);
  bctx.globalCompositeOperation = 'source-over';
  bctx.drawImage(glowAtlas, sx, sy, cellW, cellH, 0, 0, bw, bh);
  bctx.globalCompositeOperation = 'source-in';
  bctx.fillStyle = tintColor;
  bctx.fillRect(0, 0, bw, bh);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.shadowColor = isError ? '#ef4444' : '#38bdf8';
  ctx.shadowBlur = isError ? 8 : 5;
  ctx.globalAlpha = isError ? 0.78 * pulse : 0.48 * pulse;
  ctx.drawImage(buf, 0, 0, bw, bh, drawX, drawY, DRAW_W, DRAW_H);
  ctx.restore();
}

function drawStepPill(ctx, spec, { working, completed, isNext, isError, neon }) {
  const step = getOfficeStepNumber(spec);
  if (!step) return;
  const cx = -43.5;
  const cy = 0;
  const pw = 20;
  const ph = 13.5;

  ctx.save();
  traceRoundedRect(ctx, cx - pw / 2, cy - ph / 2, pw, ph, 2.8);
  if (working) {
    ctx.fillStyle = hexToRgba(neon, 0.22);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(neon, 0.92);
    ctx.lineWidth = 1.05;
    ctx.shadowColor = neon;
    ctx.shadowBlur = 6;
    ctx.stroke();
  } else if (isError) {
    ctx.fillStyle = 'rgba(239, 68, 68, 0.22)';
    ctx.fill();
    ctx.strokeStyle = '#f87171';
    ctx.lineWidth = 1.0;
    ctx.stroke();
  } else if (completed) {
    ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.72)';
    ctx.lineWidth = 0.85;
    ctx.stroke();
  } else if (isNext) {
    ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.75)';
    ctx.lineWidth = 0.85;
    ctx.stroke();
  } else {
    ctx.fillStyle = 'rgba(15, 23, 35, 0.72)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = 0.75;
    ctx.stroke();
  }

  ctx.shadowBlur = working ? 4 : 0;
  ctx.shadowColor = working ? neon : 'transparent';
  ctx.font = SIGN_STEP_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = working ? '#ffffff' : completed ? '#a7f3d0' : isNext ? '#e0f2fe' : '#94a3b8';
  ctx.fillText(step, cx, cy + 0.5);
  ctx.restore();
}

function drawNeonSignTitle(ctx, title, { working, completed, isNext, isError, neon }) {
  const tx = 11.2;
  const ty = 0.25;
  const maxW = 86;

  ctx.save();
  ctx.font = SIGN_TITLE_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (working) {
    // Pass 1: resplandor exterior de tubo neón
    ctx.shadowColor = neon;
    ctx.shadowBlur = 12;
    ctx.fillStyle = hexToRgba(neon, 0.90);
    ctx.fillText(title, tx, ty, maxW);

    // Pass 2: contorno neón cercano
    if (typeof ctx.strokeText === 'function') {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 1.45;
      ctx.strokeStyle = hexToRgba(neon, 0.84);
      ctx.shadowBlur = 4.5;
      ctx.strokeText(title, tx, ty, maxW);
    }

    // Pass 3: núcleo blanco ultra-nítido
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(title, tx, ty, maxW);
  } else if (isError) {
    ctx.shadowColor = '#ef4444';
    ctx.shadowBlur = 7;
    ctx.fillStyle = '#fee2e2';
    ctx.fillText(title, tx, ty, maxW);
  } else if (completed) {
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(title, tx, ty, maxW);
  } else if (isNext) {
    ctx.shadowColor = 'rgba(56, 189, 248, 0.45)';
    ctx.shadowBlur = 3.5;
    ctx.fillStyle = '#f0f9ff';
    ctx.fillText(title, tx, ty, maxW);
  } else {
    ctx.fillStyle = 'rgba(203, 213, 225, 0.78)';
    ctx.fillText(title, tx, ty, maxW);
  }
  ctx.restore();
}

/**
 * Dibuja el letrero temático HD (`office-signs.webp`, 1360×672) a escala física 1:1
 * acoplada al edificio e ilumina exclusivamente sus tubos neón internos (`office-signs-glow.webp`).
 */
export function drawOfficeSignSprite(ctx, spec, {
  state = OFFICE_STATES.IDLE,
  working = false,
  completed = false,
  isNext = false,
  timeSec = 0,
  motion = true,
} = {}) {
  if (!atlas?.complete || !atlas.naturalWidth) return false;
  const idx = SIGN_INDEX[spec.id];
  if (idx === undefined) return false;

  const palette = SIGN_NEON[spec.id] || {
    neon: spec.accent || '#38bdf8',
    core: '#e0f2fe',
  };
  const isError = state === OFFICE_STATES.ERROR;
  const isIdle = !working && !completed && !isNext && !isError;
  const seed = (spec.order || 1) * 1.13;
  const pulse = motion
    ? 0.85 + 0.15 * Math.sin(timeSec * (working ? 3.8 : 2.4) + seed)
    : 0.94;

  // 1. Halo ambiental DETRÁS del letrero
  if (working) {
    drawVolumetricSignBloom(ctx, palette.neon, palette.core, {
      strength: 1.05 * pulse,
      wideScale: 1.05,
      downwardSpill: true,
    });
  } else if (isError) {
    drawVolumetricSignBloom(ctx, '#ef4444', '#fee2e2', {
      strength: 0.80 * pulse,
      wideScale: 0.94,
      downwardSpill: false,
    });
  } else if (completed) {
    drawVolumetricSignBloom(ctx, '#10b981', '#a7f3d0', {
      strength: 0.36,
      wideScale: 0.78,
      downwardSpill: false,
    });
  } else if (isNext) {
    drawVolumetricSignBloom(ctx, '#38bdf8', '#e0f2fe', {
      strength: 0.44 * pulse,
      wideScale: 0.80,
      downwardSpill: false,
    });
  }

  // 2. Placa ilustrada HD recortada del sprite sheet 2×4 (centrada exactamente en y = 0)
  const cellW = atlas.naturalWidth / ATLAS_COLUMNS;
  const cellH = atlas.naturalHeight / ATLAS_ROWS;
  const sx = (idx % ATLAS_COLUMNS) * cellW;
  const sy = Math.floor(idx / ATLAS_COLUMNS) * cellH;
  const drawX = -DRAW_W * 0.5;
  const drawY = -DRAW_H * BODY_CENTER_FRAC_Y;

  ctx.save();
  if (isIdle) ctx.globalAlpha *= 0.70;
  ctx.drawImage(atlas, sx, sy, cellW, cellH, drawX, drawY, DRAW_W, DRAW_H);

  // Sutil brillo especular del metal cuando está activa
  if (working) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.12 * pulse;
    ctx.drawImage(atlas, sx, sy, cellW, cellH, drawX, drawY, DRAW_W, DRAW_H);
  }
  ctx.restore();

  // 3. Iluminación nativa pixel-perfect de los tubos internos del sprite
  drawNativeTrimGlow(ctx, {
    idx,
    drawX,
    drawY,
    working,
    completed,
    isNext,
    isError,
    neon: palette.neon,
    core: palette.core,
    pulse,
    timeSec,
    motion,
    seed,
  });

  // 4. Número de paso y título nítido
  drawStepPill(ctx, spec, {
    working,
    completed,
    isNext,
    isError,
    neon: palette.neon,
  });

  drawNeonSignTitle(ctx, String(spec.shortName || '').toUpperCase(), {
    working,
    completed,
    isNext,
    isError,
    neon: palette.neon,
  });

  return true;
}
