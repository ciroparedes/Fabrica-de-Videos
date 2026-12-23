import { OFFICE_ARCHITECTURE, OFFICE_SIGN_SIZE, OFFICE_SIGN_FONT, getPavilionMonitor, officeSignScale, themedRestStations } from './office-layout.js';
import { OFFICE_STATES } from './catalog.js';
import { getOfficeEntrance, getOfficeFootprint, worldToIso } from './iso-math.js';
import { drawIsoBox, drawOfficeSignHalo, drawOfficeSignTitle, hexToRgba, officeSurfaceColor } from './office-blueprints.js';
import { drawSignStatusBadge, drawSignStepNumber } from './plaza-conduits.js';
import { drawOfficePortalSprite } from './office-portals.js';
import { drawOfficeSignSprite } from './office-signs.js';

function materials(theme) {
  return { top: theme.trim, left: theme.panel, right: theme.shade };
}

function wallFace(ctx, origin, draw) {
  ctx.save();
  ctx.translate(origin.x, origin.y);
  ctx.transform(1, 11 / 26, 0, 1, 0, 0);
  draw();
  ctx.restore();
}

function drawSignature(ctx, theme, x, y, gw, lighting) {
  const frame = materials(theme);
  const paint = (points, color) => {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const p of points.slice(1)) ctx.lineTo(...p);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };
  switch (theme.mark) {
    case 'books':
      // Reading-room arch and two carved pilasters above the archive.
      wallFace(ctx, worldToIso(x + .69, y + .231, 28), () => {
        ctx.beginPath();
        ctx.moveTo(-13, 4);
        ctx.lineTo(-13, -11);
        ctx.bezierCurveTo(-13, -30, 13, -30, 13, -11);
        ctx.lineTo(13, 4);
        ctx.fillStyle = theme.shade;
        ctx.fill();
        ctx.strokeStyle = theme.trim;
        ctx.lineWidth = 1.65;
        ctx.stroke();
      });
      for (const gx of [x + .2, x + 1.24]) drawIsoBox(ctx, gx, y + .2, .11, .09, 3, 42, frame);
      break;
    case 'frames':
      // Visible contact-sheet frames line the top of the storyboard cutting wall.
      wallFace(ctx, worldToIso(x + .32, y + .235, 46), () => {
        for (let i = 0; i < 5; i++) {
          ctx.fillStyle = theme.shade;
          ctx.fillRect(i * 22, -4, 15.4, 7.4);
          ctx.strokeStyle = theme.trim;
          ctx.lineWidth = .9;
          ctx.strokeRect(i * 22, -4, 15.4, 7.4);
          paint([[i * 22 + 2, 2], [i * 22 + 6, -1.9], [i * 22 + 11, 2]], theme.panel);
        }
      });
      break;
    case 'sound':
      // A ribbed acoustic shell hugs the left booth, with no footprint in the aisle.
      for (let i = 0; i < 9; i++) {
        const height = 31 + Math.sin(i / 8 * Math.PI) * 20;
        drawIsoBox(ctx, x + .19, y + .23 + i * .245, .083, .105, 4, height, {
          top: theme.trim, left: i % 2 ? theme.panel : theme.shade, right: theme.wall,
        });
      }
      break;
    case 'layers':
      // A faceted optical aperture puts the laboratory's signature on the building.
      wallFace(ctx, worldToIso(x + gw * .50, y + .245, 51), () => {
        paint([[-21, -5], [-11, -16], [11, -16], [21, -5], [15, 7], [-15, 7]], theme.shade);
        paint([[-16, -5], [-8, -13], [8, -13], [16, -5], [11, 4], [-11, 4]], theme.trim);
        paint([[-13, -5], [-6, -11], [6, -11], [13, -5], [8, 2.4], [-8, 2.4]], theme.wall);
        ctx.fillStyle = lighting.working ? '#fff0e2' : '#8d80aa';
        ctx.fillRect(-6.6, -6.1, 13.2, 2.4);
      });
      break;
    case 'archive':
      // The high end of the archive reads as an indexed stack of file crates.
      for (let column = 0; column < 3; column++) {
        for (let level = 0; level < 3; level++) {
          drawIsoBox(ctx, x + 3.09 + column * .43, y + .232, .37, .105, 38 + level * 5.1, 3.6, {
            top: theme.trim, left: level % 2 ? theme.shade : theme.panel, right: theme.wall,
          });
        }
      }
      break;
    case 'grade':
      // Curved architectural fins and color swatches suggest a grading theatre.
      wallFace(ctx, worldToIso(x + 3.9, y + .23, 43), () => {
        ctx.beginPath();
        ctx.ellipse(0, 0, 13.2, 9.3, 0, 0, Math.PI * 2);
        ctx.fillStyle = theme.shade;
        ctx.fill();
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          ctx.ellipse(-6 + i * 6, 0, 2.6, 2.6, 0, 0, Math.PI * 2);
          ctx.fillStyle = ['#72c2c3', '#e69fb8', '#e6b478'][i];
          ctx.fill();
        }
      });
      for (const [i, height] of [29, 34, 39, 42].entries()) {
        drawIsoBox(ctx, x + .16, y + .27 + i * .25, .12, .12, 1, height, frame);
      }
      break;
    case 'rack':
      // Two tall heat-exchanger stacks make Render and QA read as a machine room.
      for (const offset of [.24, gw - .57]) {
        drawIsoBox(ctx, x + offset, y + .17, .34, .19, 27, 25, frame);
        for (let row = 0; row < 6; row++) {
          drawIsoBox(ctx, x + offset + .025, y + .364, .29, .025, 30 + row * 3.2, .88, {
            ...frame, left: lighting.working && row % 2 === 0 ? '#ecaa83' : theme.shade,
          });
        }
      }
      break;
  }
}

export function drawOfficePavilion(ctx, node, lighting) {
  const spec = node.spec;
  const theme = OFFICE_ARCHITECTURE[node.id];
  const { minX:x, minY:y } = getOfficeFootprint(spec);
  const { gw, gh } = spec;
  const tone = color => officeSurfaceColor(color, lighting.structure);
  const frame = { top: tone(theme.trim), left: tone(theme.panel), right: tone(theme.shade) };
  const wall = { top: tone(theme.panel), left: tone(theme.wall), right: frame.right };
  drawIsoBox(ctx, x, y, gw, gh, -2.7, 2.7, { top: tone(theme.floor), left: frame.right, right: tone('#233340') });
  const step = gw / theme.heights.length;
  theme.heights.forEach((height, index) => {
    const gx = x + index * step;
    drawIsoBox(ctx, gx, y, step, .18, 0, height, wall);
    drawIsoBox(ctx, gx - .018, y - .024, step + .036, .24, height - .75, 1.4, frame);
    drawIsoBox(ctx, gx + .16, y + .178, step - .32, .04, 29, Math.max(4, height - 33), {
      top: frame.top, left: frame.left, right: frame.right,
    });
  });
  let sideStart = 0;
  for (const [span, height] of theme.side) {
    const length = span ?? gh - sideStart;
    drawIsoBox(ctx, x, y + sideStart, .20, length, 0, height, wall);
    drawIsoBox(ctx, x - .025, y + sideStart, .25, length, height - .6, 1.15, frame);
    sideStart += length;
  }
  for (let index = 0; index < 3; index++) {
    const lamp = worldToIso(x + .55 + index * 1.33, y + .22, 32);
    if (lighting.working || lighting.completed) {
      const glowColor = lighting.working ? theme.trim : '#6ee7b7';
      const glowAlpha = lighting.working ? .65 : .42;
      const glow = ctx.createRadialGradient(lamp.x, lamp.y, 0, lamp.x, lamp.y, lighting.working ? 15 : 13);
      glow.addColorStop(0, hexToRgba(glowColor, glowAlpha));
      glow.addColorStop(1, hexToRgba(glowColor, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(lamp.x - 15, lamp.y - 15, 30, 30);
    }
    drawIsoBox(ctx, x + .49 + index * 1.33, y + .205, .12, .08, 29, 6, {
      ...frame, left: lighting.working ? theme.trim : lighting.completed ? '#a7f3d0' : theme.shade,
    });
  }
  drawSignature(ctx, theme, x, y, gw, lighting);
  // The mount bridges walls of different heights and leaves the underside clear.
  const mount = getPavilionMonitor(node.id);
  if (mount) {
    const foot = mount.top - mount.height - 7.5;
    const support = { top: theme.trim, left: theme.panel, right: theme.shade };
    for (const offset of [.18, mount.width / 26 - .28]) {
      drawIsoBox(ctx, x + mount.x + offset, y + .17, .115, .12, foot, mount.top - foot - 3, support);
      drawIsoBox(ctx, x + mount.x + offset - .03, y + .183, .175, .16, foot - .1, 2.6, support);
    }
  }
  const rest = themedRestStations(spec);
  for (const point of [rest.supervisor, ...rest.workers]) {
    const pad = worldToIso(x + point.u * gw, y + point.v * gh, .1);
    ctx.save();
    ctx.translate(pad.x, pad.y);
    ctx.scale(1, .52);
    ctx.beginPath();
    ctx.ellipse(0, 0, 7.5, 5.8, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#1d303b';
    ctx.fill();
    ctx.strokeStyle = lighting.working ? '#58747b' : theme.trim;
    ctx.lineWidth = .68;
    ctx.stroke();
    ctx.restore();
  }
}

export function drawPavilionEntrance(ctx, node, lighting, { isNext = false, timeSec = 0, motion = true } = {}) {
  if (
    drawOfficePortalSprite(ctx, node.spec, {
      state: node.state,
      working: Boolean(lighting.working),
      completed: Boolean(lighting.completed),
      isNext,
      timeSec,
      motion,
    })
  ) {
    return;
  }
  const theme = OFFICE_ARCHITECTURE[node.id];
  const { door } = getOfficeEntrance(node.spec);
  const frame = materials(theme);
  const x = door.gx;
  const y = door.gy;
  for (const offset of [-.66, .54]) {
    drawIsoBox(ctx, x + offset, y - .16, .125, .25, 0, 26, frame);
  }
  const crown = { books: 30, frames: 28, sound: 29, layers: 31, archive: 28, grade: 30, rack: 27 }[theme.mark];
  drawIsoBox(ctx, x - .70, y - .2, 1.44, .32, 26, crown - 25, frame);
  const front = worldToIso(x, y + .127, 27.8);
  wallFace(ctx, front, () => {
    ctx.fillStyle = theme.shade;
    ctx.fillRect(-12.5, -1.8, 25, 3.1);
    const segments = theme.mark === 'rack' || theme.mark === 'frames' ? 5 : 3;
    for (let i = 0; i < segments; i++) {
      ctx.fillStyle = lighting.working ? theme.trim : theme.panel;
      ctx.fillRect(-10 + i * (20 / segments), -1.1, 20 / segments - 1.5, 1.2);
    }
  });
  drawIsoBox(ctx, x - .54, y + .10, 1.08, .025, 26.45, .74,
    { ...frame, left: lighting.working ? theme.trim : theme.shade });
}

const SIGN_OUTLINE_WIDTH = 107;
const SIGN_DESIGNS = {
  books: {
    label: '#4f2c34', surface: '#e8cfad', shade: '#ba9571', edge: '#9d614e',
    outline: 'M-53.5-9 Q-30-17 0-9 Q30-17 53.5-9 V11 Q27 8 0 13 Q-27 8-53.5 11Z',
  },
  frames: {
    label: '#eafff8', surface: '#244d52', shade: '#112e40', edge: '#84d9c9',
    outline: 'M-53.5-7 H-46 V-13 H46 V-7 H53.5 V7 H46 V13 H-46 V7 H-53.5Z',
  },
  sound: {
    label: '#34251f', surface: '#edc481', shade: '#bc8b55', edge: '#fff1bc',
    outline: 'M-40-13 H40 C48-13 53.5-7 53.5 0 S48 13 40 13 H-40 C-48 13-53.5 7-53.5 0 S-48-13-40-13Z',
  },
  layers: {
    label: '#f3e8ff', surface: '#6b60b5', shade: '#262755', edge: '#cfbbff',
    outline: 'M-42-13 H42 L53.5 0 L42 13 H-42 L-53.5 0Z',
  },
  archive: {
    label: '#193346', surface: '#c3d8dc', shade: '#7d9daa', edge: '#e2e7e5',
    outline: 'M-53.5-6 H-40 L-34-13 H-8 L-3-9 H53.5 V10 L50 13 H-50 L-53.5 10Z',
  },
  grade: {
    label: '#fff0ee', surface: '#804d86', shade: '#352d55', edge: '#df9dbb',
    outline: 'M-34-13 H34 C46-13 53.5-7 53.5 0 S45 13 32 13 H-32 C-45 13-53.5 7-53.5 0 S-46-13-34-13Z',
  },
  rack: {
    label: '#fdf1e1', surface: '#4d5c68', shade: '#252d3b', edge: '#e2ad84',
    outline: 'M-53.5-10 H-43 V-13 H43 V-10 H53.5 V10 H43 V13 H-43 V10 H-53.5Z',
  },
};
const signPaths = new Map();

function drawSignActivity(ctx, mark, phase, color, working, x) {
  // Each indicator uses the phase of the shared canvas clock.
  const lit = (slot, count) => working && (phase === null || Math.floor(phase * count) === slot);
  ctx.save();
  ctx.translate(x, 0);
  ctx.fillStyle = color;
  switch (mark) {
    case 'books': {
      const count = 7;
      for (let i = 0; i < count; i++) {
        ctx.globalAlpha = lit(i, count) ? 1 : .24;
        ctx.fillRect(-27 + i * 9, 9.45, 6.4, .88);
      }
      break;
    }
    case 'frames':
      for (let i = 0; i < 11; i++) {
        ctx.globalAlpha = lit(i, 11) ? 1 : .27;
        ctx.fillRect(-34 + i * 6.6, 9.35, 4.1, 1.23);
      }
      break;
    case 'sound':
      for (let i = 0; i < 13; i++) {
        const height = working ? 1.05 + Math.abs(Math.sin((phase ?? .33) * 6.28 + i * .67)) * 2.4 : .86;
        ctx.globalAlpha = working ? .93 : .28;
        ctx.fillRect(-28 + i * 4.55, 11.2 - height, 2.45, height);
      }
      break;
    case 'layers': {
      const point = -33 + (phase ?? .50) * 66;
      ctx.globalAlpha = .34;
      ctx.fillRect(-31, 9.45, 62, .76);
      if (working) {
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.moveTo(point, 7.9);
        ctx.lineTo(point + 3, 9.75);
        ctx.lineTo(point, 11.6);
        ctx.lineTo(point - 3, 9.75);
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case 'archive':
      for (let i = 0; i < 6; i++) {
        ctx.globalAlpha = lit(i, 6) ? .98 : .31;
        ctx.fillRect(-30 + i * 11.2, 8.9, 7.8, 2.32);
      }
      break;
    case 'grade':
      for (const [i, swatch] of ['#68c7cd', '#e684aa', '#f2bc77'].entries()) {
        ctx.fillStyle = swatch;
        ctx.globalAlpha = lit(i, 3) ? 1 : .55;
        ctx.fillRect(-26 + i * 18, 9.08, 16, 2.15);
      }
      break;
    case 'rack':
      for (let i = 0; i < 9; i++) {
        ctx.globalAlpha = lit(i, 9) ? 1 : .33;
        ctx.fillStyle = lit(i, 9) ? '#a9f6cc' : color;
        ctx.fillRect(-28 + i * 6.4, 9.25, 3.4, 1.55);
      }
      break;
  }
  ctx.restore();
}

export function drawPavilionSign(ctx, node, lighting, timeSec = 0, motion = true, { isNext = false, zoom = 1 } = {}) {
  const theme = OFFICE_ARCHITECTURE[node.id];
  const { minX:x, minY:y } = getOfficeFootprint(node.spec);
  const { width, height } = OFFICE_SIGN_SIZE;
  const max = Math.max(...theme.heights, ...theme.side.map(([, level]) => level));
  const elevation = max + height * .5 + 6;
  const sign = worldToIso(x + .10, y + .10, elevation);
  const bottom = sign.y + height / 2;
  const frame = materials(theme);
  const isDone = node.state === OFFICE_STATES.COMPLETED;
  const isError = node.state === OFFICE_STATES.ERROR;
  const isDimmedIdle = !lighting.working && !isDone && !isError && !isNext;
  // The anchor shoes sit on the two copings and widen against each wall face.
  for (const [dx, dy, base] of [[.47, .055, theme.heights[0]], [.056, .47, theme.side[0][1]]]) {
    const head = worldToIso(x + dx, y + dy, base);
    drawIsoBox(ctx, x + dx - .055, y + dy - .051, .249, .223, base - 1.20, 2.6, frame);
    drawIsoBox(ctx, x + dx, y + dy, .135, .135, base + .45, Math.max(1, head.y - bottom + 1.5), frame);
  }
  ctx.save();
  const scale = officeSignScale(zoom);
  ctx.translate(sign.x, bottom - height * scale / 2);
  ctx.scale(scale, scale);
  if (
    drawOfficeSignSprite(ctx, node.spec, {
      state: node.state,
      working: Boolean(lighting.working),
      completed: isDone,
      isNext,
      timeSec,
      motion,
    })
  ) {
    ctx.restore();
    return;
  }
  if (isDimmedIdle) ctx.globalAlpha *= .74;
  const { accent } = node.spec;
  if (lighting.working) drawOfficeSignHalo(ctx, width, accent);
  else if (isDone) drawOfficeSignHalo(ctx, width * 0.82, '#10b981');
  const design = SIGN_DESIGNS[theme.mark];
  if (!signPaths.has(theme.mark)) signPaths.set(theme.mark, new Path2D(design.outline));
  const silhouette = signPaths.get(theme.mark);
  ctx.save();
  ctx.scale(width / SIGN_OUTLINE_WIDTH, 1);
  ctx.save();
  ctx.translate(2.3, 2.15);
  ctx.fillStyle = theme.shade;
  ctx.fill(silhouette);
  ctx.restore();
  const face = ctx.createLinearGradient(0, -height / 2, 0, height / 2);
  face.addColorStop(0, design.surface);
  face.addColorStop(.28, design.surface);
  face.addColorStop(.32, design.shade);
  face.addColorStop(1, design.shade);
  ctx.fillStyle = face;
  ctx.fill(silhouette);
  ctx.fillStyle = lighting.working ? hexToRgba(theme.shade, .82) : 'rgba(13, 20, 31, .16)';
  ctx.fill(silhouette);
  ctx.lineWidth = isDone || isNext || isError ? 1.7 : 1.45;
  ctx.strokeStyle = lighting.working
    ? accent
    : isDone
      ? '#34d399'
      : isError
        ? '#f87171'
        : isNext
          ? '#79ccee'
          : hexToRgba(design.edge, .55);
  ctx.stroke(silhouette);
  ctx.restore();

  const paintedIcon = theme.mark === 'books' || theme.mark === 'sound' || theme.mark === 'archive' ? design.label : theme.trim;
  const icon = lighting.working ? accent : isDone ? '#6ee7b7' : isNext ? '#9ce3ff' : paintedIcon;
  const phase = motion && lighting.working ? (timeSec * .76) % 1 : null;
  const titleX = 13;
  drawSignActivity(ctx, theme.mark, phase, icon, lighting.working, titleX);
  drawSignStepNumber(ctx, node.spec, width);
  ctx.font = OFFICE_SIGN_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  drawOfficeSignTitle(ctx, node.spec.shortName.toUpperCase(), .25, width - 46, {
    x: titleX, working: lighting.working, accent, ink: design.label,
  });
  drawSignStatusBadge(ctx, width, height, { state: node.state, isNext, timeSec, motion });
  ctx.restore();
}
