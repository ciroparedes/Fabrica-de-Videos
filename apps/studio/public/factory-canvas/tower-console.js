import { ASSEMBLY_CONSOLE, DELIVERY_CELEBRATION_DURATION, DELIVERY_CRADLE } from './catalog.js';
import { drawGroundGlow, hexToRgba } from './office-blueprints.js';
import { drawScenery } from './scenery.js';

const deliveryLights = [
  { offset: -.43, distance: -52, rise: 104, spread: 15, color: '#46f7ff' },
  { offset: -.27, distance: -90, rise: 73, spread: 10, color: '#ffc078' },
  { offset: .27, distance: 90, rise: 74, spread: 10, color: '#ff82d1' },
  { offset: .43, distance: 52, rise: 104, spread: 15, color: '#af78ff' },
];

const sparkColors = ['#71fbff', '#d2a5ff', '#ffca87', '#a1ffe4', '#ff9fb9', '#e4fcff'];
const sparks = Array.from({ length: 66 }, (_, index) => ({
  side: index % 2 ? 1 : -1,
  start: Math.floor(index / 22) * .37 + (index * 17 % 29) / 65,
  lifetime: 1.14 + (index * 11 % 13) / 15,
  gap: .45 + (index * 13 % 17) / 19,
  drift: 25 + index * 19 % 76,
  rise: 32 + index * 23 % 91,
  size: 1.5 + (index * 7 % 9) * .24,
  color: sparkColors[index % sparkColors.length],
}));

function drawDeliveryBeams(ctx, x, lightY, width, intensity, age) {
  if (intensity <= 0) return;
  for (const { offset, distance, rise, spread, color } of deliveryLights) {
    const sourceX = x + width * offset;
    const beamEndX = sourceX + distance + Math.sin(age * 1.05 + offset * 3) * 11;
    const beamEndY = lightY - rise;
    const gradient = ctx.createLinearGradient(sourceX, lightY, beamEndX, beamEndY);
    gradient.addColorStop(0, hexToRgba(color, .56 * intensity));
    gradient.addColorStop(.39, hexToRgba(color, .25 * intensity));
    gradient.addColorStop(1, hexToRgba(color, 0));
    ctx.beginPath();
    ctx.moveTo(sourceX - 1.7, lightY);
    ctx.lineTo(beamEndX - spread, beamEndY);
    ctx.lineTo(beamEndX + spread, beamEndY);
    ctx.lineTo(sourceX + 1.7, lightY);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
  }
}

function drawDeliverySparks(ctx, x, y, width, age) {
  ctx.save();
  ctx.shadowBlur = 4;
  for (const spark of sparks) {
    const elapsed = age - spark.start;
    if (elapsed <= 0) continue;
    const travel = (elapsed % (spark.lifetime + spark.gap)) / spark.lifetime;
    if (travel >= 1) continue;
    const spread = 1 - (1 - travel) ** 2;
    const px = x + spark.side * (width * .36 + spark.drift * spread);
    const py = y - spark.rise * Math.sin(spread * Math.PI * .77) + 17 * travel ** 2;
    const size = spark.size * (1 - travel * .31);
    ctx.globalAlpha = Math.min(1, travel / .13) * (1 - travel) ** .72;
    ctx.shadowColor = spark.color;
    ctx.fillStyle = spark.color;
    ctx.beginPath();
    ctx.moveTo(px, py - size);
    ctx.lineTo(px + size * .72, py);
    ctx.lineTo(px, py + size);
    ctx.lineTo(px - size * .72, py);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

export function drawTowerConsole(ctx, { working, receiving, ready, timeSec, motion, deliveryAge }) {
  const { x, y } = ASSEMBLY_CONSOLE;
  const { width, height, groundAnchor, grooveAnchor } = DELIVERY_CRADLE;
  const animated = deliveryAge != null;
  const opening = animated && deliveryAge < DELIVERY_CELEBRATION_DURATION
    ? Math.sin(Math.PI * deliveryAge / DELIVERY_CELEBRATION_DURATION) ** .65
    : 0;
  const ambient = animated ? .58 + Math.sin(deliveryAge * .9) * .11 : 0;
  const lift = Math.max(opening, ambient);
  const lightY = y + height * (grooveAnchor - groundAnchor);

  drawGroundGlow(ctx, x, y + 2, width * .58, .15, ['#02050be6', '#02050b81']);
  if (ready) {
    for (const { offset, color } of deliveryLights) {
      const outer = Math.abs(offset) > .3;
      drawGroundGlow(ctx, x + width * offset * 1.13, y + (outer ? 5 : 18), (outer ? 62 : 41) + lift * 19, .44, [
        hexToRgba(color, (outer ? .33 : .15) + lift * .27), hexToRgba(color, .10 + lift * .13),
      ]);
    }
  }

  const cradle = drawScenery(ctx, 'delivery-cradle', x, y, width);
  if (!cradle || (!working && !ready)) return;

  const color = ready ? '#85ffed' : '#ffbc76';
  const pulse = motion && receiving ? .83 + Math.sin(timeSec * 3) * .17 : .82;
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  drawGroundGlow(ctx, x, lightY, width * .43, .10, [
    hexToRgba(color, .40 * pulse), hexToRgba(color, .17 * pulse),
  ]);
  if (ready) {
    for (const light of deliveryLights) {
      const outer = Math.abs(light.offset) > .3;
      drawGroundGlow(ctx, x + light.offset * width, lightY + (outer ? 0 : 4), outer ? 18 : 13, .70, [
        hexToRgba(light.color, (outer ? .75 : .44) + lift * .15), hexToRgba(light.color, .22 + lift * .15),
      ]);
    }
  }
  if (animated) {
    drawDeliveryBeams(ctx, x, lightY, width, lift, deliveryAge);
    drawDeliverySparks(ctx, x, lightY - 3, width, deliveryAge);
  }
  ctx.restore();
}
