function ellipse(ctx, x, y, rx, ry, color) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

export function drawFilmReel(ctx, point, detail, tint, turn = 0) {
  ctx.save();
  ctx.translate(point.x, point.y);
  ctx.rotate(-.25);
  ellipse(ctx, 1.6, 2, 8.6, 7.3, '#101319');
  ellipse(ctx, 0, 0, 8.6, 7.3, '#9ea8a8');
  ellipse(ctx, 0, 0, 7, 5.9, '#576267');
  ellipse(ctx, 0, 0, 5.8, 4.9, '#acb6b2');
  if (detail > .12) {
    for (let index = 0; index < 5; index++) {
      const angle = index * Math.PI * .4 + turn;
      ellipse(ctx, Math.cos(angle) * 4.05, Math.sin(angle) * 3.5, 1.45, 1.18, '#22292d');
    }
    ellipse(ctx, -2.7, -5.5, 1.8, .68, '#e5e6d9');
  }
  ellipse(ctx, 0, 0, 1.75, 1.4, tint);
  ellipse(ctx, 0, 0, .7, .63, '#342d26');
  ctx.restore();
}

export function drawFilmStrip(ctx, from, to, tint, detail, travel = 0, crossScale = 1) {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  ctx.save();
  ctx.translate(from.x, from.y);
  ctx.rotate(Math.atan2(to.y - from.y, to.x - from.x));
  ctx.scale(1, crossScale);
  ctx.fillStyle = '#291d18';
  ctx.fillRect(0, -3.4, length, 6.8);
  ctx.fillStyle = '#bd8a654e';
  ctx.fillRect(0, -2.1, length, 4.2);
  if (detail > .12) {
    ctx.fillStyle = '#dfbf8e';
    for (let x = .7 + (travel * 12) % 3.6; x < length - 1.25; x += 3.6) {
      ctx.fillRect(x, -2.9, 1.15, .72);
      ctx.fillRect(x, 2.15, 1.15, .72);
      ctx.fillStyle = tint;
      ctx.fillRect(x, -1.45, 2, 2.9);
      ctx.fillStyle = '#dfbf8e';
    }
  }
  ctx.restore();
}

export const REVIEW_WHEEL_SCALE = .64;

export function drawReviewWheel(ctx, hub, handle, detail) {
  ctx.save();
  ctx.translate(hub.x, hub.y);
  ctx.scale(REVIEW_WHEEL_SCALE, REVIEW_WHEEL_SCALE);
  const dx = (handle.x - hub.x) / REVIEW_WHEEL_SCALE;
  const dy = (handle.y - hub.y) / REVIEW_WHEEL_SCALE;
  const angle = Math.atan2(dy, dx);
  ellipse(ctx, 0, 1.65, 6.7, 5.15, '#16242d');
  ellipse(ctx, 0, -.4, 6.35, 4.4, '#978663');
  ellipse(ctx, 0, -1.22, 5.55, 3.6, '#263c46');
  ellipse(ctx, 0, -1.3, 4.65, 2.9, '#47606a');
  if (detail > .17) {
    for (let i = 0; i < 12; i++) {
      const rib = angle + i * Math.PI / 6;
      ellipse(ctx, Math.cos(rib) * 5.6, Math.sin(rib) * 3.6 - .55, .58, .39, '#c3aa7e');
    }
  }
  ellipse(ctx, dx, dy, 1.07, .62, '#ecd6a2');
  ctx.fillStyle = '#efd9aa';
  ctx.fillRect(-.48, -6.7, .96, 1.75);
  ctx.restore();
}
