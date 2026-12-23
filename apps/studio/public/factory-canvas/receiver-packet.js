import { MATERIAL_SPECS } from './catalog.js';
import { drawFlightParcel, RECEIVER_PARCEL_SIZE } from './flight-parcel.js';

export const RECEIVER_CAPTURE_SEC = .13;
const AUDIO_LEVELS = [.28, .62, .44, 1, .70, .49, .25];

export function isReceiverApproach(material) {
  const inlet = material.points.at(-1);
  return material.t > .86 && Math.hypot(inlet.x - material.x, inlet.y - material.y) <= 28;
}

function smoothstep(value) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

function drawAudioWave(ctx, color) {
  for (const [index, level] of AUDIO_LEVELS.entries()) {
    const x = -8 + index * 2.4;
    const height = 11.1 * level;
    ctx.fillStyle = color;
    ctx.fillRect(x, -height / 2, 1.7, height);
    ctx.fillStyle = '#fff3ce';
    ctx.fillRect(x + .4, -height / 2 + .25, .8, height - .5);
  }
}

function drawParcelShape(ctx, kind, color) {
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;

  switch (kind) {
    case 'audio_wave':
      drawAudioWave(ctx, color);
      break;
    case 'script_sheet':
      ctx.strokeRect(-4.5, -5.5, 9, 11);
      for (const [index, width] of [5.3, 4.5, 3.3].entries()) {
        ctx.fillRect(-2.8, -2.9 + index * 2.6, width, 1.15);
      }
      break;
    case 'storyboard_card':
      ctx.strokeRect(-7, -4.7, 14, 9.4);
      ctx.beginPath();
      ctx.moveTo(-5.1, 2.8);
      ctx.lineTo(-1.9, -1.3);
      ctx.lineTo(.3, .8);
      ctx.lineTo(2.8, -1.7);
      ctx.lineTo(5.1, 2.8);
      ctx.closePath();
      ctx.fill();
      break;
    case 'flow_clip':
      ctx.strokeRect(-7.8, -4.2, 15.6, 8.4);
      for (const left of [-6, -1.5, 3]) ctx.fillRect(left, -2.45, 3, 4.9);
      break;
    case 'montage_segment':
      ctx.strokeRect(-7, -3.9, 14, 7.8);
      ctx.fillRect(-5.4, -2.3, 4.7, 1.45);
      ctx.fillRect(1, -2.3, 4.4, 1.45);
      ctx.fillRect(-4.9, .8, 9.8, 1.2);
      break;
    case 'remotion_asset':
      for (let layer = 0; layer < 3; layer++) {
        ctx.strokeRect(-6.8 + layer * 2.1, -1.6 - layer * 1.75, 9.5, 5.3);
      }
      break;
    case 'direction_cue':
      ctx.beginPath();
      ctx.moveTo(-6.3, 0);
      ctx.lineTo(0, -5.4);
      ctx.lineTo(6.3, 0);
      ctx.lineTo(0, 5.4);
      ctx.closePath();
      ctx.stroke();
      ctx.fillRect(-1.15, -1.15, 2.3, 2.3);
      break;
    default:
      ctx.strokeRect(-4.4, -5.5, 8.8, 11);
      ctx.fillRect(-2.55, -3.35, 5.1, 4.9);
      ctx.fillRect(-2.55, 2.75, 4, 1.15);
      break;
  }
}

// Ambos lados de la boca de recepción reutilizan la misma miniatura.
export function drawReceiverPacket(ctx, material, { x, y, scale = 1, opacity = 1 }) {
  const { kind } = material;
  const color = material.color || MATERIAL_SPECS[kind]?.color || '#9dbbd2';
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.globalAlpha *= opacity;
  if (!drawFlightParcel(ctx, kind, RECEIVER_PARCEL_SIZE)) drawParcelShape(ctx, kind, color);
  ctx.restore();
}

export function drawCapturedReceiverPacket(ctx, slot, { material, age }) {
  if (age < 0 || age >= RECEIVER_CAPTURE_SEC) return;
  const progress = age / RECEIVER_CAPTURE_SEC;
  const compression = smoothstep((progress - .20) / .80);
  drawReceiverPacket(ctx, material, {
    x: slot.inletX + (slot.outletX - slot.inletX) * .62 * progress,
    y: slot.y,
    scale: 1 - .58 * compression,
    opacity: 1 - smoothstep((progress - .25) / .75),
  });
}
