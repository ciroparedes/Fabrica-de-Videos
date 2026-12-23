import { ISO_HALF_H, ISO_HALF_W, isoToWorld } from './iso-math.js';

const TEXTURE_SCALE = 52;
const SLAB_WIDTH = 224;
const SLAB_HEIGHT = 120;
const SLAB_TONES = ['#373d43', '#383e45', '#363d45', '#363c43', '#394047', '#373d44'];
const FLECK_TONES = ['#b3b8bb43', '#12171f59', '#83909b50'];
const X_BASIS = ISO_HALF_W / TEXTURE_SCALE;
const Y_BASIS = ISO_HALF_H / TEXTURE_SCALE;

export function createPlazaFloorPattern(ctx) {
  const bitmap = document.createElement('canvas');
  bitmap.width = SLAB_WIDTH * 4;
  bitmap.height = SLAB_HEIGHT * 4;
  const texture = bitmap.getContext('2d');

  const slab = document.createElement('canvas');
  slab.width = SLAB_WIDTH;
  slab.height = SLAB_HEIGHT;
  const slabCtx = slab.getContext('2d');
  let seed = 732189;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let row = 0; row < 4; row++) {
    const offset = row % 2 * SLAB_WIDTH / 2;
    for (let column = 0; column < 4; column++) {
      const x = column * SLAB_WIDTH + offset;
      const y = row * SLAB_HEIGHT;
      slabCtx.fillStyle = '#262e37';
      slabCtx.fillRect(0, 0, SLAB_WIDTH, SLAB_HEIGHT);
      slabCtx.fillStyle = SLAB_TONES[(column * 3 + row * 2 + Math.floor(random() * 4)) % SLAB_TONES.length];
      slabCtx.fillRect(1.5, 1.5, SLAB_WIDTH - 3, SLAB_HEIGHT - 3);

      const wash = slabCtx.createLinearGradient(2, 2, SLAB_WIDTH, SLAB_HEIGHT);
      wash.addColorStop(0, '#b9c4ce10');
      wash.addColorStop(.44, '#8798aa03');
      wash.addColorStop(1, '#11172021');
      slabCtx.fillStyle = wash;
      slabCtx.fillRect(1.5, 1.5, SLAB_WIDTH - 3, SLAB_HEIGHT - 3);

      for (let i = 0; i < 3; i++) {
        const cx = 29 + random() * (SLAB_WIDTH - 58);
        const cy = 27 + random() * (SLAB_HEIGHT - 54);
        const mottling = slabCtx.createRadialGradient(cx, cy, 0, cx, cy, 26);
        mottling.addColorStop(0, i === 1 ? '#151b2530' : '#b3b7b511');
        mottling.addColorStop(1, '#0000');
        slabCtx.fillStyle = mottling;
        slabCtx.fillRect(cx - 26, cy - 26, 52, 52);
      }

      for (let i = 0; i < 350; i++) {
        slabCtx.fillStyle = FLECK_TONES[i % FLECK_TONES.length];
        slabCtx.globalAlpha = .07 + random() * .22;
        slabCtx.fillRect(4 + random() * (SLAB_WIDTH - 9), 4 + random() * (SLAB_HEIGHT - 8), 1 + random() * 2.5, 1);
      }
      slabCtx.globalAlpha = 1;

      slabCtx.fillStyle = '#aebacc19';
      slabCtx.fillRect(1.5, 1.5, SLAB_WIDTH - 3, 1.2);
      slabCtx.fillRect(1.5, 3, 1.2, SLAB_HEIGHT - 5);

      texture.drawImage(slab, x, y);
      if (x + SLAB_WIDTH > bitmap.width) texture.drawImage(slab, x - bitmap.width, y);
    }
  }

  return ctx.createPattern(bitmap, 'repeat');
}

export function drawPlazaFloor(ctx, pattern, camera, width, height) {
  const left = camera.x - width / (2 * camera.zoom);
  const top = camera.y - height / (2 * camera.zoom);
  const right = camera.x + width / (2 * camera.zoom);
  const bottom = camera.y + height / (2 * camera.zoom);
  const minX = isoToWorld(left, top).gx * TEXTURE_SCALE;
  const minY = isoToWorld(right, top).gy * TEXTURE_SCALE;
  const maxX = isoToWorld(right, bottom).gx * TEXTURE_SCALE;
  const maxY = isoToWorld(left, bottom).gy * TEXTURE_SCALE;

  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-camera.x, -camera.y);
  ctx.save();
  ctx.transform(X_BASIS, Y_BASIS, -X_BASIS, Y_BASIS, 0, 0);
  ctx.fillStyle = pattern || '#373c42';
  ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
  ctx.restore();

  // La luz decae hacia afuera sobre el mismo pavimento.
  const centerX = 825;
  const centerY = 532;
  const depth = .64;
  ctx.translate(centerX, centerY);
  ctx.scale(1, depth);
  const ambient = ctx.createRadialGradient(0, 0, 170, 0, 0, 1110);
  ambient.addColorStop(0, '#0a121b00');
  ambient.addColorStop(.5, '#0a121b28');
  ambient.addColorStop(.79, '#0a121b70');
  ambient.addColorStop(1, '#0a121bb0');
  ctx.fillStyle = ambient;
  ctx.fillRect(left - centerX, (top - centerY) / depth, right - left, (bottom - top) / depth);
  ctx.restore();
}

export function drawPlazaServiceCovers(ctx) {
  for (const [x, y] of [[590, 686], [1120, 696], [850, 873]]) {
    ctx.save();
    ctx.transform(X_BASIS, Y_BASIS, -X_BASIS, Y_BASIS, x, y);
    ctx.fillStyle = '#161c24';
    ctx.fillRect(-48, -19, 96, 38);
    ctx.fillStyle = '#48535d';
    ctx.fillRect(-44, -15, 88, 30);
    ctx.fillStyle = '#2b353d';
    ctx.fillRect(-42, -13, 84, 26);
    for (let slotX = -31; slotX <= 31; slotX += 6) {
      ctx.fillStyle = '#111920b8';
      ctx.fillRect(slotX, -7, 2.5, 14);
    }
    ctx.fillStyle = '#677179';
    for (const [boltX, boltY] of [[-39, -10], [38, -10], [-39, 8], [38, 8]]) {
      ctx.fillRect(boltX, boltY, 2.5, 2.5);
    }
    ctx.restore();
  }
}
