import { OFFICE_STATES } from './catalog.js';
import { getOfficeArtworkTransform } from './iso-math.js';
import { hexToRgba } from './office-blueprints.js';

// Geometría en el plano de cada pared del módulo. El acceso y el zócalo
// conservan las anclas originales de la carcasa.
const west = (u, h) => [774 - 467 * u, 432 + 222 * u - h];
const east = (u, h) => [774 + 458 * u, 432 + 184 * u - h];

const THEMES = {
  story_script: {
    profile: [[.04, 370], [.12, 405], [.44, 405], [.53, 377], [.9, 377], [.97, 358]],
    palette: ['#8fa7b0', '#455e69', '#253844', '#b6c4c7'],
    detail: drawArchive,
  },
  visual_story: {
    profile: [[.03, 354], [.13, 402], [.28, 410], [.39, 379], [.49, 406], [.65, 407], [.73, 378], [.82, 389], [.97, 365]],
    palette: ['#367b84', '#224751', '#112c3a', '#78c4c4'],
    detail: drawStoryboard,
  },
  voice_audio: {
    profile: [[.03, 369], [.15, 380], [.26, 425], [.34, 424], [.5, 398], [.66, 425], [.77, 408], [.95, 366]],
    palette: ['#a4865a', '#5d4c39', '#342b25', '#cfb485'],
    detail: drawStudio,
  },
  flow_gen: {
    profile: [[.03, 373], [.25, 416], [.63, 419], [.81, 400], [.97, 366]],
    palette: ['#6a639b', '#333553', '#23213a', '#a6a0db'],
    detail: drawLab,
  },
  montage_edit: {
    profile: [[.03, 372], [.14, 389], [.57, 389], [.65, 410], [.89, 410], [.97, 373]],
    palette: ['#587f77', '#24474a', '#142f36', '#97c9b5'],
    detail: drawMontage,
  },
  assets_remotion: {
    profile: [[.03, 364], [.1, 401], [.29, 401], [.29, 427], [.51, 427], [.51, 401], [.73, 401], [.73, 377], [.96, 377]],
    palette: ['#6b89ae', '#334968', '#1c2f46', '#a0b6d6'],
    detail: drawLibrary,
  },
  direction: {
    profile: [[.03, 359], [.13, 384], [.25, 411], [.38, 421], [.54, 422], [.69, 407], [.83, 388], [.97, 358]],
    palette: ['#936d81', '#593c59', '#34253c', '#d8a5bc'],
    detail: drawDirection,
  },
  render_qa: {
    profile: [[.03, 367], [.1, 399], [.28, 399], [.28, 426], [.43, 426], [.43, 409], [.61, 409], [.61, 390], [.83, 390], [.97, 362]],
    palette: ['#967373', '#583f45', '#302732', '#c79e95'],
    detail: drawServer,
  },
};

function polygon(ctx, points, fill, stroke, width = 4) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const point of points.slice(1)) ctx.lineTo(...point);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.stroke();
  }
}

function trace(ctx, points, stroke, width = 4) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const point of points.slice(1)) ctx.lineTo(...point);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.stroke();
}

function panel(ctx, wall, u, w, base, height, fill, stroke, radius = .026) {
  const offset = Math.min(radius, w * .24);
  const last = u + w;
  const top = base + height;
  polygon(ctx, [
    wall(u + offset, base), wall(last - offset, base), wall(last, base + 12),
    wall(last, top - 12), wall(last - offset, top), wall(u + offset, top),
    wall(u, top - 12), wall(u, base + 12),
  ], fill, stroke);
}

function glass(ctx, wall, u, w, base, height, accent) {
  const p = wall(u, base + height);
  const q = wall(u + w, base);
  const shade = ctx.createLinearGradient(...p, ...q);
  shade.addColorStop(0, '#263846');
  shade.addColorStop(.62, hexToRgba(accent, .36));
  shade.addColorStop(1, '#121b25');
  panel(ctx, wall, u, w, base, height, shade, '#95a6b56e');
}

function lamp(ctx, points, accent, intensity, width = 5) {
  trace(ctx, points, hexToRgba(accent, intensity * .24), width * 2.8);
  trace(ctx, points, hexToRgba(accent, intensity), width);
}

function drawArchive(ctx, accent, intensity, panoramic, time) {
  panel(ctx, west, .11, .78, 134, 207, '#26323c', '#7b929c');
  const bands = [
    [.18, .44, 276, '#a8b7b8'],
    [.24, .38, 226, '#8c9da2'],
    [.30, .35, 176, '#708791'],
  ];
  for (const [u, w, y, color] of bands) {
    panel(ctx, west, u, w, y, 32, color, '#c2d5d788');
    trace(ctx, [west(u + .05, y + 14), west(u + w - .09, y + 14)], '#415960', 5);
  }
  // Radar de señales EN/ZH integrado en el ala derecha del pabellón de Investigación
  const [rx, ry] = west(.75, 242);
  ctx.save();
  ctx.translate(rx, ry);
  ctx.transform(1, -.47, 0, 1, 0, 0);
  ctx.fillStyle = '#152532';
  ctx.strokeStyle = '#7bb4c8';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(0, 0, 44, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = hexToRgba(accent, intensity * .65);
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(0, 0, 26, 0, Math.PI * 2);
  ctx.stroke();
  const sweep = panoramic ? 0.8 : time * 1.4;
  ctx.strokeStyle = hexToRgba(accent, intensity);
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(sweep) * 38, Math.sin(sweep) * 38);
  ctx.stroke();
  ctx.restore();
  lamp(ctx, [west(.14, 355), west(.8, 355)], accent, intensity, 4);
}

function drawStoryboard(ctx, accent, intensity, panoramic, time) {
  for (let i = 0; i < 3; i++) {
    const u = .1 + .276 * i;
    const base = 188 + 18 * (i % 2);
    glass(ctx, west, u, .235, base, 125, accent);
    const horizon = [west(u + .02, base + 23), west(u + .082, base + 61),
      west(u + .142, base + 40), west(u + .2, base + 73)];
    trace(ctx, horizon, '#91d3d889', 5);
    if (!panoramic) lamp(ctx, [west(u + .03, base + 104), west(u + .18, base + 104)],
      accent, intensity * (.66 + .24 * Math.cos(time * 2 - i)), 4);
  }
}

function drawStudio(ctx, accent, intensity, panoramic, time) {
  for (let i = 0; i < 7; i++) {
    const u = .1 + .122 * i;
    const h = 184 + 40 * Math.sin(i * 1.3 + .2) ** 2;
    panel(ctx, west, u, .082, 128 + (222 - h) * .4, h,
      i % 2 ? '#806749' : '#503e2e', '#be9c69aa', .015);
    const gloss = panoramic ? 1 : .74 + .26 * Math.sin(time * 2.8 + i);
    lamp(ctx, [west(u + .027, 279), west(u + .027, 230)], accent, intensity * gloss, 6);
  }
}

function drawLab(ctx, accent, intensity, panoramic, time) {
  ctx.save();
  const [x, y] = west(.48, 264);
  ctx.translate(x, y);
  ctx.transform(1, -.47, 0, 1, 0, 0);
  const radius = 102;
  ctx.fillStyle = '#242238';
  ctx.strokeStyle = '#817db3';
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = hexToRgba(accent, intensity);
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(0, 0, radius - 22, time * .7, time * .7 + 4.4);
  ctx.stroke();
  ctx.fillStyle = hexToRgba(accent, .34);
  ctx.fillRect(-36, -27, 72, 54);
  ctx.strokeStyle = '#beb8ea';
  ctx.lineWidth = 5;
  ctx.strokeRect(-36, -27, 72, 54);
  ctx.restore();
}

function drawMontage(ctx, accent, intensity, panoramic, time) {
  for (let i = 0; i < 3; i++) {
    const z = 146 + i * 61;
    panel(ctx, west, .07, .86, z, 39, '#254449', '#65958e', .018);
    for (let clip = 0; clip < 3; clip++) {
      const u = .13 + clip * .254 + (i === 1 ? .04 : 0);
      panel(ctx, west, u, .17, z + 7, 23, hexToRgba(accent, .32 + .18 * ((i + clip) % 2)),
        '#91c6bc55', .02);
    }
  }
  const playhead = .43 + .18 * Math.sin(time * 1.25);
  lamp(ctx, [west(playhead, 135), west(playhead, 314)], accent, intensity * .85, 5);
}

function drawLibrary(ctx, accent, intensity) {
  for (let i = 0; i < 2; i++) {
    const u = .07 + .47 * i;
    panel(ctx, west, u, .4, 127, 222, '#1d3249', '#8da7c5');
    for (let shelf = 0; shelf < 3; shelf++) {
      const base = 143 + shelf * 68;
      panel(ctx, west, u + .033, .329, base, 40, shelf === i ? '#4d6d96' : '#344c68', '#8ca5c27a', .015);
      lamp(ctx, [west(u + .1, base + 18), west(u + .25, base + 18)], accent, intensity * .68, 4);
    }
  }
}

function drawDirection(ctx, accent, intensity, panoramic, time) {
  glass(ctx, west, .1, .79, 152, 193, accent);
  const [x, y] = west(.5, 248);
  ctx.save();
  ctx.translate(x, y);
  ctx.transform(1, -.47, 0, 1, 0, 0);
  const shades = ['#d16584', '#efb08f', '#a79adb'];
  for (const [index, shade] of shades.entries()) {
    const angle = index * Math.PI * 2 / 3 + time * .3;
    ctx.beginPath();
    ctx.arc(0, 0, 65, angle, angle + 1.8);
    ctx.strokeStyle = shade;
    ctx.lineWidth = 12;
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(0, 0, 24, 0, Math.PI * 2);
  ctx.fillStyle = hexToRgba(accent, intensity * .39);
  ctx.fill();
  ctx.restore();
}

function drawServer(ctx, accent, intensity, panoramic, time) {
  for (let i = 0; i < 4; i++) {
    const u = .09 + i * .215;
    const bottom = 118 + 13 * (i % 2);
    const height = 204 - i * 15;
    panel(ctx, west, u, .169, bottom, height, '#291e2b', '#a37c78');
    for (let slot = 0; slot < 5; slot++) {
      const h = bottom + 23 + slot * 32;
      trace(ctx, [west(u + .024, h), west(u + .142, h)], '#846668aa', 6);
      const brightness = panoramic ? .88 : .72 + .25 * Math.cos(time * 2.1 - slot - i);
      lamp(ctx, [west(u + .09, h + 11), west(u + .138, h + 11)], accent, intensity * brightness, 4);
    }
  }
}

export function drawThemedOfficeExterior(ctx, node, {
  panoramic = false, timeSec = 0, motion = true, intensity = 1,
} = {}) {
  const { id, accent } = node.spec;
  const theme = THEMES[id];
  if (!theme) return;
  const [high, mid, dark, edge] = theme.palette;
  const running = node.state === OFFICE_STATES.ACTIVE || node.state === OFFICE_STATES.FINALIZING;
  const phase = running && motion ? timeSec : 0;
  const roof = theme.profile.map(([u, h]) => west(u, h));
  const back = roof.map(([x, y]) => [x - 13, y - 19]);
  const bottom = [west(.97, 65), west(.03, 65)];

  ctx.save();
  ctx.transform(...getOfficeArtworkTransform(node.spec));
  polygon(ctx, [...roof, ...bottom], '#111925');
  for (let i = 1; i < roof.length; i++) {
    polygon(ctx, [back[i - 1], back[i], roof[i], roof[i - 1]], high, edge, 2.6);
  }
  const [start, end] = [west(.09, 325), west(.92, 75)];
  const body = ctx.createLinearGradient(...start, ...end);
  body.addColorStop(0, mid);
  body.addColorStop(.48, dark);
  body.addColorStop(1, mid);
  polygon(ctx, [...roof, ...bottom], body, '#172633', 5);
  trace(ctx, [west(.97, 360), west(.97, 65), west(.03, 65)], edge, 4);
  lamp(ctx, roof, accent, intensity * .78, 5);
  theme.detail(ctx, accent, intensity, panoramic, phase);

  // El borde del ala de trabajo empata con los materiales de su pabellón.
  panel(ctx, east, .06, .87, 315, 42, dark, edge, .04);
  lamp(ctx, [east(.1, 336), east(.89, 336)], accent, intensity * .68, 4);
  ctx.restore();
}
