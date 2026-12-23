import { drawScenery } from './scenery.js';
import { hexToRgba } from './office-blueprints.js';

import { PLAZA_LANDMARKS } from './plaza-obstacles.js';

export { PLAZA_LANDMARKS };

const FLOOR_LIGHTS = [
  [215, 201], [657, 127], [1043, 127], [1485, 201], [65, 413], [1635, 413],
  [32, 753], [1668, 753], [448, 1036], [695, 1040], [1005, 1040], [1252, 1036],
];

function floorGlow(ctx, x, y, radius, tint, alpha) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, .43);
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
  glow.addColorStop(0, hexToRgba(tint, alpha));
  glow.addColorStop(.31, hexToRgba(tint, alpha * .58));
  glow.addColorStop(1, hexToRgba(tint, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
  ctx.restore();
}

function drawFloorLight(ctx, x, y) {
  floorGlow(ctx, x, y + 1.5, 27, '#ffc788', .36);
  ctx.beginPath();
  ctx.ellipse(x + .5, y + .5, 5, 2.5, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#171e28';
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x, y, 3.6, 1.5, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#ffdeb0';
  ctx.fill();
}

function drawLandmark(ctx, landmark, time, motion) {
  const { x, y, rx, ry, kind } = landmark;
  floorGlow(ctx, x + 5, y + ry * .57, rx * 1.40, '#060a11', .60);
  floorGlow(ctx, x, y + ry * .48, rx * .94, '#02050b', .74);
  const ambient = motion ? .25 + .026 * Math.sin(time * .74 + x * .026) : .25;
  floorGlow(ctx, x, y + 4, rx * .86, '#ffc679', ambient);
  drawScenery(ctx, 'plaza-planter', x, y, rx * 2, { heightScale: kind === 'widePlanter' ? .62 : .77 });
}

export function drawPlazaLandmarks(ctx, time, motion, isVisible) {
  for (const [x, y] of FLOOR_LIGHTS) {
    if (isVisible(x, y, 16)) drawFloorLight(ctx, x, y);
  }
  for (const landmark of PLAZA_LANDMARKS) {
    if (isVisible(landmark.x, landmark.y, landmark.rx + 50)) drawLandmark(ctx, landmark, time, motion);
  }
}
