import { drawScenery } from './scenery.js';
import { OFFICE_ARCHITECTURE, OFFICE_SIDE_CABINET, VOICE_BOOTH_FOOTPRINT } from './office-layout.js';
import { OFFICE_STATES } from './catalog.js';
import { ISO_HALF_H, ISO_HALF_W, getOfficeFootprint, getOfficeWorktableBounds, getOfficeDispatchModule, getOfficeTransmitter, worldToIso } from './iso-math.js';
import { drawIsoBox, drawStudioTaskLight, hexToRgba } from './office-blueprints.js';

const PANEL = { left: '#26364a', right: '#1a2739', top: '#405a70' };
const clamp = value => Math.min(1, Math.max(0, value));

function surface(ctx, x, y, w, d, z, color, edge) {
  const corners = [worldToIso(x, y, z), worldToIso(x + w, y, z),
    worldToIso(x + w, y + d, z), worldToIso(x, y + d, z)];
  ctx.beginPath();
  ctx.moveTo(corners[0].x, corners[0].y);
  for (const point of corners.slice(1)) ctx.lineTo(point.x, point.y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  if (edge) {
    ctx.strokeStyle = edge;
    ctx.lineWidth = .8;
    ctx.stroke();
  }
}

function stroke(ctx, from, to, color, width = 1) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
}

function wash(ctx, x, y, radius, color, intensity) {
  const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
  glow.addColorStop(0, hexToRgba(color, intensity));
  glow.addColorStop(1, hexToRgba(color, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function fillFacet(ctx, points, color) {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function drawEmitter(ctx, office, accent, { working, timeSec, motion, detail, receiving, operation }) {
  const theme = OFFICE_ARCHITECTURE[office.id];
  if (!theme) return;
  const { cx, cy } = office;
  const processing = working && Boolean(operation?.processing);
  const tick = processing && motion ? timeSec : 0;
  const metal = { top: theme.panel, left: theme.wall, right: theme.shade };
  const trim = { top: theme.trim, left: theme.panel, right: theme.shade };
  const ink = working ? theme.trim : '#53616b';
  const box = (x, y, w, d, z, height, colors = metal) =>
    drawIsoBox(ctx, cx + x, cy + y, w, d, z, height, colors);
  const plate = (x, y, w, d, z, color) => surface(ctx, cx + x, cy + y, w, d, z, color);
  const high = detail.equipment > .06;
  switch (theme.mark) {
    case 'books': {
      // Wooden copy press: two trestles, a manuscript bed and a moving platen.
      for (const x of [-.55, .37]) box(x, -.30, .18, .60, 0, 16);
      box(-.68, -.39, 1.30, .73, 16, 2.8, trim);
      for (const side of [-.46, .27]) box(side, -.18, .14, .29, 18.8, 8.2);
      const press = 24.5 - (processing ? Math.max(0, Math.sin(tick * 3.6)) * 2.8 : 0);
      box(-.42, -.20, .75, .29, press, 2.15, trim);
      for (let i = 0; i < 3; i++) plate(-.35 + i * .017, -.13, .59, .25, 19 + i * .33, '#dfcba8');
      if (high) for (let i = 0; i < 4; i++) plate(-.28, -.075 + i * .039, .37 - i * .035, .014, 20.08, '#6b5360');
      break;
    }
    case 'frames': {
      // The white surface belongs to a lightbox on an open A-frame.
      for (const x of [-.61, .38]) {
        box(x, -.34, .14, .62, 0, 16.7);
        box(x, -.33, .14, .17, 15, 5, trim);
      }
      box(-.68, -.38, 1.32, .74, 17, 3.1, trim);
      plate(-.57, -.28, 1.08, .52, 20.15, working ? '#c9f2e3' : '#739a9d');
      for (let i = 0; i < 3; i++) {
        const x = -.51 + i * .34;
        const current = processing && Math.floor(tick * 3) % 3 === i;
        plate(x, -.21, .245, .33, 20.36, current ? '#e5ffe8' : '#3c7480');
        if (high) plate(x + .057, -.15, .125, .183, 20.42, current ? '#4e9fa0' : '#214a60');
      }
      box(-.22, -.30, .36, .092, 20.1, 5.9);
      break;
    }
    case 'sound': {
      // Compact mixing desk with a bank of faders and a pair of speaker enclosures.
      box(-.63, -.32, 1.24, .64, 0, 14.8);
      box(-.66, -.37, 1.30, .74, 14.8, 4.1, trim);
      plate(-.44, -.25, .88, .48, 18.96, '#293039');
      for (const x of [-.58, .46]) {
        box(x, -.29, .12, .26, 18.9, 7.3);
        const cone = worldToIso(cx + x + .12, cy - .13, 23.2);
        ctx.beginPath();
        ctx.ellipse(cone.x, cone.y, 2.1, 3, -.39, 0, Math.PI * 2);
        ctx.fillStyle = '#171e26';
        ctx.fill();
      }
      for (let i = 0; i < (high ? 7 : 4); i++) {
        const x = -.38 + i * (high ? .116 : .21);
        const level = processing ? (.5 + Math.sin(tick * 5 + i * .76) * .5) : .38;
        plate(x, -.19, .025, .33, 19.06, '#868075');
        plate(x - .018, -.17 + level * .28, .064, .055, 19.39, ink);
      }
      break;
    }
    case 'layers': {
      // Twin columns hold the optical head over a vertical preview cradle.
      for (const x of [-.46, .33]) box(x, -.31, .15, .38, 0, 26);
      box(-.48, -.34, .98, .39, 25, 2.5, trim);
      box(-.43, -.13, .85, .46, 3.1, 6.2);
      box(-.20, -.11, .39, .40, 10, 1.4, trim);
      display(ctx, cx - .16, cy + .004, .32, 11.4, 10.2, working ? '#7767a9' : '#384261', ink);
      if (processing && high) {
        const z = 12.2 + (tick % 1) * 8.7;
        stroke(ctx, worldToIso(cx - .15, cy + .13, z), worldToIso(cx + .14, cy + .13, z), '#d2bbfd', .9);
      }
      break;
    }
    case 'archive': {
      // Indexed archive chest with independently sliding drawers.
      box(-.59, -.39, 1.18, .75, 0, 18.5);
      box(-.63, -.38, 1.25, .70, 18.4, 2.3, trim);
      for (let i = 0; i < 3; i++) {
        const active = processing && Math.floor(tick * 2.2) % 3 === i;
        box(-.47, .28 - (active ? .13 : 0), .92, active ? .14 : .062, 3.7 + i * 4.2, 3.15, trim);
        box(-.085, active ? .423 : .35, .16, .037, 4.8 + i * 4.2, .74);
      }
      for (const offset of [-.36, -.08, .20]) plate(offset, -.12, .22, .19, 20.78, ink);
      break;
    }
    case 'grade': {
      // Three separate color-control pods flank a slanted grading surface.
      for (const x of [-.61, .4]) box(x, -.27, .16, .54, 0, 15.5);
      box(-.66, -.36, 1.28, .66, 15.4, 2.3, trim);
      const colors = ['#77bac5', '#d08daa', '#d6ac7f'];
      for (const [i, color] of colors.entries()) {
        const x = -.42 + i * .38;
        box(x - .08, -.25, .21, .19, 17.7, 3.3 + i * .5);
        const p = worldToIso(cx + x + .026, cy + .091, 18.72);
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, 3.25, 1.84, .09, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        if (high && processing) stroke(ctx, p, {
          x: p.x + Math.cos(tick * 2 + i) * 2.4, y: p.y + Math.sin(tick * 2 + i) * 1.14,
        }, '#f3e4bf', .7);
      }
      break;
    }
    case 'rack': {
      // Twin server blades with status LEDs; the space between is the packet outlet.
      for (const x of [-.56, .18]) {
        box(x, -.27, .35, .53, 0, 23.7);
        box(x - .024, -.31, .40, .62, 23.5, 2.2, trim);
        for (let row = 0; row < 5; row++) {
          const z = 3.0 + row * 3.5;
          box(x + .052, .254, .24, .04, z, .94, { ...trim, left: '#273340' });
          box(x + .24, .294, .038, .018, z + .08, .65, {
            ...trim, left: processing && Math.floor(tick * 5) % 5 === row ? '#a2efc8' : '#62707b',
          });
        }
      }
      box(-.18, -.19, .35, .35, 17.4, 1.35, trim);
      break;
    }
  }
  const lamp = worldToIso(cx, cy, 20);
  drawStudioTaskLight(ctx, lamp.x, lamp.y, 24, working ? .29 : .09);
}

export function drawPavilionDispatchModule(ctx, office, working, preparation, launch) {
  const module = getOfficeDispatchModule(office);
  const theme = OFFICE_ARCHITECTURE[office.id];
  if (!module || !theme) return;
  const { x, y, w, d, height } = module;
  const metal = { top: theme.panel, left: theme.wall, right: theme.shade };
  const trim = { top: theme.trim, left: theme.panel, right: theme.shade };
  const charge = clamp(Math.max(preparation, launch));
  drawIsoBox(ctx, x, y, w, d, 0, 2.2, metal);
  drawIsoBox(ctx, x + .066, y + .048, w - .132, d - .096, 2.2, height - 4.1, metal);
  drawIsoBox(ctx, x, y, w, d, height - 2.25, 2.25, trim);
  surface(ctx, x + .053, y + .065, w - .106, d - .13, height + .04, '#182b33');
  for (const side of [.035, d - .11]) {
    drawIsoBox(ctx, x + .053, y + side, w - .11, .075, height, 1.8, trim);
  }
  for (let index = 0; index < 3; index++) {
    const active = working && charge > index * .30;
    drawIsoBox(ctx, x + .086 + index * .15, y + d - .014, .083, .023, height - 4.85, 1.0,
      { ...trim, left: active ? '#ffe3a2' : theme.shade });
  }
  if (working || charge > 0) {
    const p = getOfficeTransmitter(office);
    drawStudioTaskLight(ctx, p.x, p.y, 11 + charge * 8, .18 + charge * .29);
  }
}

const DARK_FACET = { left: '#233140', right: '#172535', top: '#4d657c' };
const WARM_FACET = { left: '#513e36', right: '#2e2a2d', top: '#886654' };
const GLASS_FACET = { left: '#314855', right: '#1b2d41', top: '#8099a5' };

function deck(ctx, x, y, w, d, z, metal = DARK_FACET) {
  surface(ctx, x - .025, y - .025, w + .08, d + .08, .08, '#05091588');
  for (const position of [x + .044, x + w - .204]) {
    drawIsoBox(ctx, position, y + .043, .16, d - .08, 0, z - 2.5, PANEL);
  }
  drawIsoBox(ctx, x, y, w, d, z - 2.5, 2.5, metal);
}

function sidePanel(ctx, x, y, width, z, height, color, edge) {
  const points = [worldToIso(x, y, z), worldToIso(x, y + width, z),
    worldToIso(x, y + width, z + height), worldToIso(x, y, z + height)];
  fillFacet(ctx, points, color);
  if (edge) {
    stroke(ctx, points[2], points[3], edge, .92);
    stroke(ctx, points[1], points[2], edge, .86);
  }
}

function display(ctx, x, y, w, z, h, color, ink, tilt = .16) {
  const corners = [worldToIso(x, y + tilt, z), worldToIso(x + w, y + tilt, z),
    worldToIso(x + w, y, z + h), worldToIso(x, y, z + h)];
  fillFacet(ctx, corners, '#101c2a');
  const inset = [worldToIso(x + .055, y + tilt * .88, z + 1.3),
    worldToIso(x + w - .055, y + tilt * .88, z + 1.3),
    worldToIso(x + w - .055, y + tilt * .1, z + h - 1.2),
    worldToIso(x + .055, y + tilt * .1, z + h - 1.2)];
  fillFacet(ctx, inset, color);
  stroke(ctx, corners[3], corners[2], ink, .86);
}

function lamp(ctx, x, y, z, color, lit) {
  const foot = worldToIso(x, y, z);
  const elbow = { x: foot.x, y: foot.y - 13 };
  const bulb = { x: foot.x + 8, y: foot.y - 15 };
  stroke(ctx, foot, elbow, '#5e6f7c', 1.6);
  stroke(ctx, elbow, bulb, '#8b9da8', 2.6);
  if (lit) wash(ctx, bulb.x + 1, bulb.y + 3, 8, color, .23);
  stroke(ctx, bulb, { x: bulb.x + 4, y: bulb.y + 1 }, color, 2.1);
}

function bookcase(ctx, x, y, tint) {
  drawIsoBox(ctx, x, y, .13, 1.5, 0, 42, WARM_FACET);
  for (const level of [1.2, 14.2, 27.2, 41.7]) {
    drawIsoBox(ctx, x, y, .43, 1.5, level, 2.2, WARM_FACET);
  }
  const colors = ['#c7aa8a', '#94b1b9', '#8a6d64', '#c8d1c9', '#7694a5'];
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < colors.length; i++) {
      const color = colors[(i + row) % colors.length];
      drawIsoBox(ctx, x + .13, y + .11 + .249 * i, .24, .115 + .025 * (i % 3), 3.4 + row * 13, 5.4 + (i * 3 % 5), {
        left: '#4b4850', right: color, top: i === 2 ? tint : '#c2bdac',
      });
    }
  }
}

function narrative(ctx, { x, y, accent, animated, phase, detail }) {
  bookcase(ctx, x, y + .64, '#c0a59a');
  deck(ctx, x + .57, y, 2.62, .62, 13, WARM_FACET);
  // Pantalla lateral de Radar EN/ZH + fuentes verificadas
  display(ctx, x + .63, y + .16, .44, 13.1, 7.6, '#132838', '#7ed4f2', .24);
  // Pantalla principal de borrador de guion 1.0x
  display(ctx, x + 1.15, y + .14, 1.50, 13.1, 8.5, '#c8c0a8', '#edd9b9', .29);
  lamp(ctx, x + 2.94, y + .28, 13, '#ffd3a5', animated);
  if (detail.equipment <= .01) return;
  ctx.save();
  ctx.globalAlpha *= detail.equipment;
  // Señal de radar en el monitor izquierdo
  const rc = worldToIso(x + .85, y + .34, 17.0);
  ctx.strokeStyle = hexToRgba(accent, animated ? .9 : .55);
  ctx.lineWidth = .9;
  ctx.beginPath();
  ctx.arc(rc.x, rc.y, 2.7, 0, Math.PI * 2);
  ctx.stroke();
  const angle = animated ? phase * Math.PI * 2 : 0.7;
  stroke(ctx, rc, { x: rc.x + Math.cos(angle) * 2.5, y: rc.y + Math.sin(angle) * 2.5 }, '#b6f0ff', 1.0);
  for (let i = 0; i < 4; i++) {
    const v = 14.9 + 1.25 * i;
    stroke(ctx, worldToIso(x + 1.4, y + .4, v), worldToIso(x + 2.23 - i * .09, y + .4, v), '#647078', .72);
  }
  if (animated) {
    const caret = x + 1.4 + phase * .8;
    stroke(ctx, worldToIso(caret, y + .4, 14.7), worldToIso(caret, y + .4, 16.8), accent, 1.2);
  }
  ctx.restore();
}

function storyboard(ctx, { x, y, accent, animated, phase, detail }) {
  deck(ctx, x + .9, y, 2.18, .56, 11.5, GLASS_FACET);
  drawIsoBox(ctx, x, y + .47, .57, 1.78, 0, 10, DARK_FACET);
  surface(ctx, x + .07, y + .53, .45, 1.59, 10.5, '#7bb6c4', '#d2eff3');
  for (let i = 0; i < 4; i++) {
    const column = x + 1.05 + .45 * i;
    const current = animated && Math.floor(phase * 4) === i;
    display(ctx, column, y + .07, .35, 11.5, 11 + (i % 2) * 2, current ? '#3f8098' : '#19374b', '#92c2ce');
    if (detail.equipment > .01) {
      const point = worldToIso(column + .17, y + .14, 17.5);
      stroke(ctx, { x: point.x - 2.2, y: point.y + 1.1 }, { x: point.x + 1, y: point.y - 1.4 }, '#e8f8fa', .8);
    }
    surface(ctx, x + .14, y + .63 + .34 * i, .29, .22, 10.72, current ? '#f0fbf9' : '#b0ccd2', '#2d6377');
  }
}

function audio(ctx, { x, y, accent, animated, phase, detail }) {
  drawIsoBox(ctx, x, y + .48, .59, 1.32, 0, 4, GLASS_FACET);
  sidePanel(ctx, x + .1, y + .49, 1.34, 4, 46, '#342d2a', '#a77b57');
  for (let i = 0; i < 7; i++) {
    sidePanel(ctx, x + .12, y + .54 + i * .176, .10, 8, 36, i % 2 ? '#4d4037' : '#766057');
  }
  sidePanel(ctx, x + .61, y + .49, 1.31, 6, 42, '#8fa7b32a', '#83959e');
  drawIsoBox(ctx, x + .07, y + .46, .56, 1.39, 48, 3, GLASS_FACET);
  deck(ctx, x + .95, y, 2.38, .65, 14, DARK_FACET);
  surface(ctx, x + 1.07, y + .09, 1.6, .44, 14.2, '#141a21', '#a89272');
  for (let i = 0; i < 8; i++) {
    const gx = x + 1.18 + i * .18;
    const fader = animated ? .11 + (.5 + Math.sin(phase * Math.PI * 2 + i * .7) * .5) * .24 : .25;
    stroke(ctx, worldToIso(gx, y + .15, 14.42), worldToIso(gx, y + .48, 14.42), '#77695b', 1);
    surface(ctx, gx - .035, y + fader, .08, .08, 14.7, i % 2 ? '#ffc083' : '#d2c1a4');
  }
  const stand = worldToIso(x + 2.94, y + .26, 14);
  const mic = { x: stand.x + 5, y: stand.y - 11 };
  stroke(ctx, stand, { x: stand.x, y: stand.y - 6 }, '#8a9296', 1.75);
  stroke(ctx, { x: stand.x, y: stand.y - 6 }, mic, '#667d8c', 1.4);
  if (animated && detail.equipment > .01) wash(ctx, mic.x, mic.y, 7, accent, .35);
  stroke(ctx, mic, { x: mic.x + 3, y: mic.y - 1 }, '#e6c096', 2.9);
}

function flowLab(ctx, { x, y, accent, animated, phase, detail }) {
  drawIsoBox(ctx, x + .05, y + .65, .56, 1.34, 0, 4, GLASS_FACET);
  drawIsoBox(ctx, x + .14, y + 1.07, .36, .43, 4, 22, DARK_FACET);
  const optical = worldToIso(x + .55, y + 1.29, 26);
  ctx.fillStyle = '#26314c';
  ctx.strokeStyle = '#afb2d0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(optical.x, optical.y, 8.5, 12, -.27, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(optical.x + 1, optical.y, 5.6, 8.2, -.27, 0, Math.PI * 2);
  ctx.fillStyle = hexToRgba(accent, animated ? .46 + Math.sin(phase * Math.PI * 2) * .26 : .34);
  ctx.fill();
  if (animated && detail.equipment > .01) wash(ctx, optical.x, optical.y, 12, accent, .25);
  deck(ctx, x + .9, y, 2.4, .62, 12, GLASS_FACET);
  for (let i = 0; i < 3; i++) {
    const bay = x + 1.01 + i * .65;
    drawIsoBox(ctx, bay, y + .055, .58, .44, 12, 6.6, DARK_FACET);
    const scan = animated ? Math.sin(phase * 6.28 + i) * .18 + .25 : .26;
    surface(ctx, bay + .07, y + .2, .45, .115, 18.72, '#161a34');
    surface(ctx, bay + .075, y + .209, scan, .082, 18.79, hexToRgba(accent, .83));
  }
}

function montage(ctx, { x, y, accent, progress, detail }) {
  deck(ctx, x + .18, y, 3.27, .66, 13, GLASS_FACET);
  drawIsoBox(ctx, x, y + .66, .54, 1.49, 0, 11.5, DARK_FACET);
  surface(ctx, x + .07, y + .73, .40, 1.34, 11.8, '#1f3d45', '#72a4a5');
  for (const position of [1.19, 2.4]) display(ctx, x + position, y + .1, .97, 13, 10.3, '#11343c', '#719c9c');
  for (let i = 0; i < 3; i++) {
    const gy = y + .32 + i * .083;
    surface(ctx, x + .73, gy, 2.23, .062, 13.25, '#071a23');
    surface(ctx, x + .76 + .14 * i, gy + .01, .83 + .13 * i, .04, 13.35, hexToRgba(accent, .6));
    surface(ctx, x + 2.19, gy + .01, .47 - i * .07, .04, 13.35, '#afab72');
  }
  if (detail.equipment > .01) {
    const mark = x + .76 + progress * 2.12;
    stroke(ctx, worldToIso(mark, y + .29, 13.6), worldToIso(mark, y + .57, 13.6), '#b5ffee', 1.2);
  }
  const wheel = worldToIso(x + .28, y + 1.54, 12.4);
  ctx.beginPath();
  ctx.ellipse(wheel.x, wheel.y, 6.2, 3.18, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#233542';
  ctx.strokeStyle = '#86bcc6';
  ctx.lineWidth = 1;
  ctx.fill();
  ctx.stroke();
}

function resources(ctx, { x, y, accent, detail, animated, phase }) {
  drawIsoBox(ctx, x, y + .52, .13, 1.74, 0, 37, DARK_FACET);
  for (const level of [1, 13, 25, 37]) {
    drawIsoBox(ctx, x, y + .52, .59, 1.74, level, 1.8, GLASS_FACET);
  }
  for (let i = 0; i < 7; i++) {
    const row = Math.floor(i / 3);
    const gy = y + .61 + i % 3 * .52;
    const z = 2.8 + row * 12;
    const highlighted = Math.floor(phase * 7) === i && animated;
    drawIsoBox(ctx, x + .126 + (highlighted ? .055 : 0), gy, .39, .42, z, 6.9, {
      left: i % 2 ? '#3c5370' : '#44667d', right: '#243d58', top: highlighted ? '#74b8d9' : '#597f9c',
    });
    const tag = worldToIso(x + .53, gy + .16, z + 4);
    stroke(ctx, tag, { x: tag.x - 2.8, y: tag.y + 1.1 }, hexToRgba(accent, .7), .94);
  }
  deck(ctx, x + 1.52, y, 1.65, .62, 12);
  display(ctx, x + 1.63, y + .1, .78, 12.2, 13.1, '#213e58', '#85afd2');
  if (detail.equipment > .01) {
    for (let i = 0; i < 3; i++) {
      surface(ctx, x + 2.43 + .04 * i, y + .21, .39, .31, 12.5 + i * 2.9, '#467598bc', '#97bad6');
    }
  }
}

function direction(ctx, { x, y, animated, phase, detail }) {
  const console = { left: '#40374c', right: '#272438', top: '#755f73' };
  deck(ctx, x + .63, y, 2.66, .63, 11.5, console);
  drawIsoBox(ctx, x, y + .81, .49, 1.3, 0, 9.5, console);
  sidePanel(ctx, x + .16, y + .81, 1.3, 30, 20, '#211a2d', '#9d879c');
  const filterSwatches = ['#94c8e1', '#5d778e', '#bc94ab', '#dbbc91', '#75617c', '#c18481'];
  for (const [index, color] of filterSwatches.entries()) {
    const gy = y + .9 + index % 3 * .36;
    const z = 33 + Math.floor(index / 3) * 8;
    sidePanel(ctx, x + .17, gy, .28, z, 6.2, color);
  }
  const gradeColors = ['#64bbdf', '#e38abf', '#e3a46d'];
  for (const [i, color] of gradeColors.entries()) {
    const gx = x + 1.13 + i * .68;
    display(ctx, gx - .17, y + .09, .54, 11.5, 6.9, '#1a1c2c', '#94758d');
    const wheel = worldToIso(gx + .03, y + .44, 11.85);
    ctx.beginPath();
    ctx.ellipse(wheel.x, wheel.y, 5.7, 2.55, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#29283d';
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.fill();
    ctx.stroke();
    if (detail.equipment > .01) {
      const angle = animated ? phase * Math.PI * 2 + i : .6 + i;
      stroke(ctx, wheel, { x: wheel.x + Math.cos(angle) * 4, y: wheel.y + Math.sin(angle) * 1.8 }, '#f3d7dc', 1.05);
    }
  }
}

function renderBay(ctx, { x, y, accent, progress, complete, animated, phase, detail }) {
  for (const [index, height] of [48, 39].entries()) {
    const gy = y + .63 + index * .61;
    drawIsoBox(ctx, x, gy, .54, .54, 0, height, GLASS_FACET);
    sidePanel(ctx, x + .546, gy + .045, .45, 3, height - 6, '#131d28');
    for (let slot = 0; slot < 6; slot++) {
      const z = 6 + slot * (height - 12) / 6;
      sidePanel(ctx, x + .55, gy + .077, .34, z, 2.8, '#566473');
      const active = complete || animated && Math.floor(phase * 6) === slot;
      const led = worldToIso(x + .55, gy + .39, z + 1.4);
      stroke(ctx, led, { x: led.x + 1, y: led.y -.45 }, active ? '#91ecc5' : hexToRgba(accent, .79), 1.4);
    }
  }
  deck(ctx, x + 1.02, y, 2.18, .63, 14, DARK_FACET);
  display(ctx, x + 1.18, y + .08, 1.47, 14, 17, '#302635', '#c89092');
  for (let i = 0; i < 5; i++) {
    const verified = complete || progress * 5 >= i + 1;
    const gx = x + 1.22 + .34 * i;
    surface(ctx, gx, y + .39, .242, .107, 14.4, '#202c3b');
    surface(ctx, gx + .04, y + .42, .13, .051, 14.52, verified ? '#9ae2b1' : hexToRgba(accent, .38));
    if (detail.equipment > .01 && verified) {
      const point = worldToIso(gx + .093, y + .44, 14.5);
      stroke(ctx, { x: point.x - 1, y: point.y + .6 }, { x: point.x + 1.5, y: point.y - .7 }, '#daffdf', .7);
    }
  }
}

const INTERIORS = {
  story_script: narrative,
  visual_story: storyboard,
  voice_audio: audio,
  flow_gen: flowLab,
  montage_edit: montage,
  assets_remotion: resources,
  direction,
  render_qa: renderBay,
};

function drawSideCabinet(ctx, office, detail, working, phase) {
  const theme = OFFICE_ARCHITECTURE[office.id];
  if (!theme) return;
  const { minX, minY } = getOfficeFootprint(office.spec);
  const { x: localX, y: localY, w, d } = OFFICE_SIDE_CABINET;
  const x = minX + localX, y = minY + localY;
  const housing = { top: theme.panel, left: theme.wall, right: theme.shade };
  const heights = { books: 13, frames: 11, sound: 12, layers: 15, archive: 19, grade: 14, rack: 18 };
  const h = heights[theme.mark];
  drawIsoBox(ctx, x + .035, y + .035, w - .07, d - .07, 0, h, housing);
  drawIsoBox(ctx, x, y, w, d, h, 1.15, housing);
  const material = [theme.trim, '#8fa6a9', '#bbbbab'];
  switch (theme.mark) {
    case 'books':
      for (let i = 0; i < 3; i++) drawIsoBox(ctx, x + .10, y + .15 + i * .14, .24, .10, h + 1.15, 2.4 + i, { ...housing, top: material[i] });
      break;
    case 'frames':
      for (let i = 0; i < 3; i++) {
        const gy = y + .12 + i * .18;
        drawIsoBox(ctx, x + .085, gy, .25, .125, h + 1.15, .9, { ...housing, top: material[i] });
        surface(ctx, x + .11, gy + .013, .19, .096, h + 2.1, '#244e65');
      }
      break;
    case 'sound':
      for (let i = 0; i < 2; i++) {
        const p = worldToIso(x + .26, y + .21 + i * .31, h + 2.4);
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, 4.2, 2.05, -.28, 0, Math.PI * 2);
        ctx.fillStyle = '#1c3039';
        ctx.fill();
        ctx.strokeStyle = theme.trim;
        ctx.lineWidth = 1.1;
        ctx.stroke();
        if (working && detail > .12) wash(ctx, p.x, p.y, 5, theme.trim, .22 + Math.sin(phase * 6.28) * .13);
      }
      break;
    case 'layers':
      for (let i = 0; i < 3; i++) drawIsoBox(ctx, x + .093, y + .15 + i * .13, .23, .105, h + 1.15, 3.8, { ...housing, top: material[i] });
      break;
    case 'archive':
    case 'rack':
      for (let row = 0; row < 3; row++) {
        const z = 2.75 + row * 4.6;
        sidePanel(ctx, x + w, y + .11, .54, z, 2.85, '#1d3245', theme.panel);
        if (detail > .12) sidePanel(ctx, x + w + .005, y + .17, .075, z + .8, 1, working && Math.floor(phase * 3) === row ? theme.trim : '#576472');
      }
      break;
    case 'grade':
      for (let i = 0; i < 3; i++) drawIsoBox(ctx, x + .11, y + .13 + i * .17, .22, .10, h + 1.15, 1.65, { ...housing, top: ['#c894af','#6ea8b7','#ddbd7c'][i] });
      break;
  }
}

function drawVoiceBooth(ctx, minX, minY) {
  const { x, y, w, d } = VOICE_BOOTH_FOOTPRINT;
  const floor = worldToIso(minX + x, minY + y);

  // Sombras de contacto para el zócalo trasero y las dos alas de vidrio.
  ctx.save();
  ctx.transform(ISO_HALF_W, ISO_HALF_H, -ISO_HALF_W, ISO_HALF_H, floor.x, floor.y);
  const rearShadow = ctx.createLinearGradient(0, -.06, 0, .29);
  rearShadow.addColorStop(0, '#09070600');
  rearShadow.addColorStop(.25, '#090706a6');
  rearShadow.addColorStop(1, '#09070600');
  ctx.fillStyle = rearShadow;
  ctx.fillRect(-.03, -.06, w + .06, .35);
  for (const edge of [0, w]) {
    const wingShadow = ctx.createLinearGradient(edge - .19, 0, edge + .19, 0);
    wingShadow.addColorStop(0, '#0b080600');
    wingShadow.addColorStop(.5, '#0b0806bd');
    wingShadow.addColorStop(1, '#0b080600');
    ctx.fillStyle = wingShadow;
    ctx.fillRect(edge - .19, -.02, .38, d + .09);
  }
  ctx.restore();

  // Los cantos del recurso calzan con los dos ejes inclinados del piso isométrico.
  const floorSlope = ISO_HALF_H / ISO_HALF_W;
  const rearSlope = .153;
  const wingSlope = -.334;
  const heightScale = 2 * floorSlope / (rearSlope - wingSlope);
  const shear = floorSlope - rearSlope * heightScale;
  const width = w * ISO_HALF_W * 820 / 650;
  return Boolean(drawScenery(ctx, 'voice-booth', floor.x, floor.y, width, { heightScale, shear }));
}

const OFFICE_PROPS = {
  visual_story: { name: 'storyboard-desk', x: 2.33, y: .37, width: 106, heightScale: .74, shear: .13 },
  flow_gen: { name: 'flow-gantry', x: 2.24, y: .26, width: 89, heightScale: .86, shear: .14 },
};

export function drawOfficeFurniture(ctx, officeNode, { timeSec = 0, detail, motion = true, receiving = 0, beforeEmitter, drawables, getOperation } = {}) {
  const { accent, order } = officeNode.spec;
  const layers = detail || { desk: 1, equipment: 1, activity: 1, fine: 1 };
  const working = officeNode.state === OFFICE_STATES.ACTIVE || officeNode.state === OFFICE_STATES.FINALIZING;
  const { minX, minY } = getOfficeFootprint(officeNode.spec);

  ctx.save();
  const prop = OFFICE_PROPS[officeNode.id];
  let installed = officeNode.id === 'voice_audio' && drawVoiceBooth(ctx, minX, minY);
  if (prop) {
    const point = worldToIso(minX + prop.x, minY + prop.y);
    installed = Boolean(drawScenery(ctx, prop.name, point.x, point.y, prop.width, {
      heightScale: prop.heightScale, shear: prop.shear, opacity: working ? 1 : .89,
    }));
    if (officeNode.id === 'flow_gen') {
      const marker = worldToIso(minX + 2.88, minY + 1.32);
      drawScenery(ctx, 'flow-mark', marker.x, marker.y, 44, { opacity: working ? 1 : .72 });
    }
  }
  const interior = INTERIORS[officeNode.id];
  if (!installed && interior) {
    interior(ctx, {
      x: minX + .09, y: minY + .09, accent,
      detail: layers, animated: motion && working,
      phase: (timeSec * .64 + order * .12) % 1,
      progress: clamp(officeNode.progress ?? 0),
      complete: officeNode.state === OFFICE_STATES.COMPLETED,
    });
  }
  const cabinet = () => drawSideCabinet(ctx, officeNode, layers.fine, motion && working, (timeSec * .42) % 1);
  const emitter = () => drawEmitter(ctx, officeNode.spec, accent, { working, timeSec, motion, detail: layers, receiving, operation: getOperation?.() });
  if (drawables) {
    const { x, y, w, d } = OFFICE_SIDE_CABINET;
    const table = getOfficeWorktableBounds(officeNode.spec);
    for (const [box, draw] of [
      [{ x: minX + x, y: minY + y, w, d }, cabinet],
      [{ x: table.minX, y: table.minY, w: table.maxX - table.minX, d: table.maxY - table.minY }, emitter],
    ]) drawables.push({ box, depth: worldToIso(box.x + box.w, box.y + box.d).y, draw });
  } else {
    cabinet();
    beforeEmitter?.();
    emitter();
  }
  ctx.restore();
}
