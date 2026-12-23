import { hexToRgba } from './office-blueprints.js';

const CELL_SIZE = 144;
const ATLAS_COLUMNS = 4;
const CELL_INDEX = {
  script_sheet: 0,
  audio_wave: 1,
  storyboard_card: 2,
  flow_clip: 3,
  montage_segment: 4,
  remotion_asset: 5,
  direction_cue: 6,
  render_frame: 7,
};

export const RECEIVER_PARCEL_SIZE = 18;

const atlas = typeof Image === 'function' ? new Image() : null;
if (atlas) {
  atlas.decoding = 'async';
  // Recurso gráfico opcional omitido en la edición pública.
}

export function drawFlightParcel(ctx, kind, size) {
  if (!atlas?.complete || !atlas.naturalWidth) return false;
  const index = CELL_INDEX[kind] ?? CELL_INDEX.remotion_asset;
  const x = index % ATLAS_COLUMNS * CELL_SIZE;
  const y = Math.floor(index / ATLAS_COLUMNS) * CELL_SIZE;
  ctx.drawImage(atlas, x, y, CELL_SIZE, CELL_SIZE, -size / 2, -size / 2, size, size);
  return true;
}

export function drawParcelWake(ctx, color, size, _heading, strength, {
  lead = true,
} = {}) {
  if (strength <= .015) return;

  // Halo luminoso radial alrededor del paquete (sin estela ni rabo de luz trasero)
  const radius = size * (lead ? 1.12 : 0.86);
  const glow = ctx.createRadialGradient(0, 0, radius * .06, 0, 0, radius);
  glow.addColorStop(0, hexToRgba('#ffffff', Math.min(1, strength * (lead ? .72 : .48))));
  glow.addColorStop(.28, hexToRgba(color, Math.min(1, strength * (lead ? .82 : .58))));
  glow.addColorStop(.64, hexToRgba(color, strength * (lead ? .32 : .18)));
  glow.addColorStop(1, hexToRgba(color, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
}
