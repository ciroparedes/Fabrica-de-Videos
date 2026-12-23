'use strict';

const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {pipeline} = require('node:stream/promises');

const fps = 30;
const frameAt = ms => Math.round(ms * fps / 1000);
const msAt = frame => Math.round(frame * 1000 / fps);

// Hermite por canal, con tangentes acotadas para evitar sobrepasar los extremos.
function curve(frame, keys) {
  const j = keys.findIndex(key => key[0] > frame);
  if (j === -1) return keys.at(-1).slice(1);
  if (j === 0) return keys[0].slice(1);
  const p = keys[j - 1], q = keys[j];
  const dt = q[0] - p[0], t = (frame - p[0]) / dt;
  function slope(a, b, c, k) {
    if (!a || !c) return 0;
    const left = (b[k] - a[k]) / (b[0] - a[0]);
    const right = (c[k] - b[k]) / (c[0] - b[0]);
    return left * right <= 0 ? 0 : 2 * left * right / (left + right);
  }
  return p.slice(1).map((v, i) => {
    const k = i + 1;
    const enter = slope(keys[j - 2], p, q, k);
    const exit = slope(p, q, keys[j + 1], k);
    return v + (q[k] - v) * t * t * (3 - 2 * t)
      + dt * t * (1 - t) * ((1 - t) * enter - t * exit);
  });
}

function layer(ctx, draw) {
  ctx.save();
  try { draw(ctx); } finally { ctx.restore(); }
}

function camera(ctx, [x, y, zoom = 1, angle = 0], draw, [cx, cy] = [540, 960]) {
  layer(ctx, () => {
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.scale(zoom, zoom);
    ctx.translate(-x, -y);
    draw(ctx);
  });
}

function glow(ctx, x, y, radius, color, intensity = 1, aspect = 1) {
  if (intensity <= 0 || radius <= 0) return;
  layer(ctx, () => {
    ctx.translate(x, y);
    ctx.scale(1, aspect);
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha *= Math.min(1, intensity);
    const paint = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    ['ef', '8c', '3d', '0b', '00'].forEach((alpha, i) => paint.addColorStop(i / 4, color + alpha));
    ctx.fillStyle = paint;
    ctx.fillRect(-radius, -radius, 2 * radius, 2 * radius);
  });
}

// La normal apunta desde la superficie hacia el objeto.
function bounce([vx, vy], [nx, ny], restitution = 1) {
  const length2 = nx * nx + ny * ny;
  if (!length2 || !(restitution >= 0)) throw new RangeError('Normal o restitución inválida');
  const scale = (1 + restitution) * Math.min(0, vx * nx + vy * ny) / length2;
  return [vx - scale * nx, vy - scale * ny];
}

function impact(id, frame, a, b, tolerance = 0.05) {
  const event = {id, atMs: msAt(frame), kind: 'impact'};
  if (a || b) event.contact = {frame, a, b, tolerance};
  return event;
}

// Mantiene la geometría de autoría a 1080 × 1920 incluso al ensayar un fragmento.
async function render({createCanvas, file, durationMs, width = 1080, from = 0,
                       to = Math.ceil(durationMs * fps / 1000)}, draw) {
  const height = width * 16 / 9;
  if (![width, height, from, to].every(Number.isInteger) || width <= 0 || width % 2 ||
      from < 0 || to <= from) throw new RangeError('Resolución o intervalo inválido');
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  async function* pixels() {
    for (let f = from; f < to; f++) {
      ctx.resetTransform();
      ctx.clearRect(0, 0, width, height);
      ctx.save();
      ctx.scale(width / 1080, height / 1920);
      await draw(ctx, f, msAt(f));
      ctx.restore();
      yield Buffer.from(canvas.data());
    }
  }
  const ffmpeg = spawn('ffmpeg', [
    '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', width + 'x' + height,
    '-r', String(fps), '-i', 'pipe:0', '-an', '-vf',
    'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-c:v', 'libx264', '-preset', width < 1080 ? 'veryfast' : 'fast',
    '-crf', width < 1080 ? '18' : '14', '-threads', '4', '-g', String(fps),
    '-movflags', '+faststart', file,
  ], {stdio: ['pipe', 'inherit', 'inherit']});
  try {
    const [[code]] = await Promise.all([once(ffmpeg, 'close'), pipeline(pixels(), ffmpeg.stdin)]);
    if (code !== 0) throw new Error('FFmpeg no terminó el render');
  } catch (error) {
    ffmpeg.kill();
    throw error;
  }
}

module.exports = {frameAt, msAt, curve, layer, camera, glow, bounce, impact, render};
