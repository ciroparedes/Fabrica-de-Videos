import { DELIVERY_CELEBRATION_DURATION } from './catalog.js';

/**
 * Geometría de Pipo adaptada del modelo de referencia.
 * Los puntos mantienen las proporciones originales y el anclaje está en los pies.
 */

const PALETTES = {
  white: {
    shell: ['#ffffff', '#f3f6fb', '#ccd8e4', '#758da2'],
    frame: '#b0bfcb',
    shadow: '#8499ad',
    glint: '#ffffff',
  },
  yellow: {
    shell: ['#fff4be', '#ffdc63', '#ffc329', '#bf770a'],
    frame: '#e2ad4d',
    shadow: '#ad730f',
    glint: '#fff6cf',
  },
};

const PATH_DATA = {
  helmet: 'M83 71q0-35 35-37h24q35 2 35 37v11q0 29-29 31h-36q-29-2-29-31Z',
  helmetLight: 'M90 71q2-26 21-29 12-2 26-2',
  helmetSeam: 'M86 90q5 19 28 20h32q18-1 26-15',
  visorLight: 'M102 64q4-7 13-8 10-1 19-1',
  visorLights: 'M107 104h8m30 0h8',
  torso: 'M110 113q20-5 41 0 18 3 16 22l-5 17q-4 17-20 17h-24q-14-1-19-16l-5-19q-2-17 16-21Z',
  torsoSeam: 'M101 145q4 12 14 15 15 4 30 .2 10-3 15-13',
  torsoLight: 'M109 119q13-3 24-2m12 0 6 1',
  glove: 'M-5.8-2q-4 .8-4.8 5.8l-1.4 4.1q-.9 2.7 1.5 3.7 1.9.7 3.2-1.9l.1 2.1q.5 4.2 4 4.2 2 .1 3.1-1.4 1.2 2.9 4.1 2.5 2.5-.4 3.4-3.1 3.1.5 3.8-2.7.6-3.8-1.1-8.4Q8.2-2 3-2.4Z',
  tap: 'M-7 0q-4 2-4 8v4q1 5 7 5h4q5 0 6-4l2 4q2 3 4 2t1-4L9 6Q7 0 3 0Z',
  shin: 'M-6.8 4q1-5 6.8-5t6.8 5l-.9 15q-.7 6-5.9 7-5.2-1-5.9-7Z',
  boot: 'M-9-5q8-3 17 0l2 4q5 4 5 10l-3 1h-24l-3-1q0-6 5-10Z',
  bootSeam: 'M-12 8q12 2 24 0',
};
const INK = '#122336';
const ART_SCALE = .112;
const STRIDE_DISTANCE = 16;
const STANCE = .62;
let paths;

function filled(ctx, shape, fill, stroke = INK, width = 3) {
  ctx.fillStyle = fill;
  ctx.fill(shape);
  if (stroke) line(ctx, shape, stroke, width);
}

function line(ctx, shape, stroke, width) {
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  if (shape) ctx.stroke(shape);
  else ctx.stroke();
}

function ellipse(ctx, x, y, rx, ry, fill, stroke, width = 2) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) line(ctx, null, stroke, width);
}

function rect(ctx, x, y, width, height, radius, fill, stroke, lineWidth = 2) {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) line(ctx, null, stroke, lineWidth);
}

function shellFinish(ctx, colors, x, y, height, detail) {
  if (detail < .16) return colors.shell[1];
  const finish = ctx.createLinearGradient(x - 18, y, x + 20, y + height);
  finish.addColorStop(0, colors.shell[0]);
  finish.addColorStop(.34, colors.shell[1]);
  finish.addColorStop(.71, colors.shell[2]);
  finish.addColorStop(1, colors.shell[3]);
  return finish;
}

function drawLeg(ctx, hipX, hipY, shoeX, shoeY, palette, detail, lift = 0, roll = 0) {
  const kneeX = (hipX + shoeX) / 2 + (shoeX < 130 ? -2 : 2) + lift * .27;
  const kneeY = (hipY + shoeY) / 2 - lift * .29;
  ctx.beginPath();
  ctx.moveTo(hipX, hipY);
  ctx.lineTo(kneeX, kneeY);
  line(ctx, null, '#162532', 15);
  line(ctx, null, '#57697c', 9.5);
  ctx.save();
  ctx.translate(kneeX, kneeY);
  ctx.rotate(Math.atan2(kneeX - shoeX, shoeY - kneeY));
  ctx.scale(1, Math.max(.5, Math.hypot(shoeX - kneeX, shoeY - kneeY) / 25));
  filled(ctx, paths.shin, palette.shell[2]);
  ellipse(ctx, 0, 0, 5, 5, '#536476', INK);
  ctx.restore();
  ctx.save();
  ctx.translate(shoeX, shoeY);
  if (roll) {
    const contact = roll < 0 ? -8 : 8;
    ctx.translate(contact, 8);
    ctx.rotate(roll);
    ctx.translate(-contact, -8);
  }
  filled(ctx, paths.boot, shellFinish(ctx, palette, 0, -5, 16, detail));
  if (detail > .3) line(ctx, paths.bootSeam, '#374652', 2);
  ctx.restore();
}

function drawArm(ctx, shoulder, elbow, wrist, palette, color, tapping, detail) {
  ctx.beginPath();
  ctx.moveTo(...shoulder);
  ctx.quadraticCurveTo(...elbow, ...wrist);
  line(ctx, null, INK, 18);
  line(ctx, null, palette.shell[2], 13);
  if (detail > .45) {
    ctx.beginPath();
    ctx.moveTo(shoulder[0] - 2, shoulder[1] + 2);
    ctx.lineTo((shoulder[0] + elbow[0]) / 2 - 2, (shoulder[1] + elbow[1]) / 2);
    line(ctx, null, palette.glint, 2);
  }
  ctx.save();
  ctx.translate(...wrist);
  filled(ctx, tapping ? paths.tap : paths.glove, '#455567', INK, 2.15);
  if (detail > .65) {
    ctx.beginPath();
    ctx.moveTo(-4, 0);
    ctx.lineTo(3.5, 0);
    line(ctx, null, color, 1.7);
  }
  ctx.restore();
}

function drawHead(ctx, colors, signal, detail, { tilt, working, blink, mood }) {
  ctx.save();
  ctx.translate(130, 104);
  ctx.rotate(tilt);
  ctx.translate(-130, -104);
  ctx.beginPath();
  ctx.moveTo(130, 38);
  ctx.lineTo(130, 23);
  line(ctx, null, '#6b8192', 5);
  ellipse(ctx, 130, 23, 7.3, 5.8, signal, INK, 2.5);
  for (const x of [83, 177]) {
    ellipse(ctx, x, 72, 13.5, 13.5, '#566978', INK, 2.8);
    ellipse(ctx, x, 72, 9.5, 9.5, colors.frame, INK, 2.2);
    if (detail > .38) ellipse(ctx, x, 72, 4.8, 4.8, '#354c56');
  }
  filled(ctx, paths.helmet, shellFinish(ctx, colors, 130, 35, 78, detail), INK, 3.6);
  if (detail > .23) {
    line(ctx, paths.helmetLight, colors.glint, 3);
    line(ctx, paths.helmetSeam, colors.shadow, 2.5);
  }
  rect(ctx, 93, 46, 74, 59, 24, colors.frame, '#26343e');
  rect(ctx, 98, 50, 64, 50, 20, '#1b303d', '#425964', 1.8);
  if (detail > .26) {
    line(ctx, paths.visorLight, '#60838a', 2.5);
    line(ctx, paths.visorLights, signal, 2);
  }
  for (const [index, x] of [117, 143].entries()) {
    if (mood === 'happy') {
      ctx.beginPath();
      ctx.moveTo(x - 5, 74);
      ctx.quadraticCurveTo(x, 63, x + 5, 74);
      line(ctx, null, signal, 3.1);
    } else if (mood === 'annoyed') {
      const slope = index ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(x - 5, 69 - slope * 3);
      ctx.lineTo(x + 5, 69 + slope * 3);
      line(ctx, null, signal, 2.9);
      rect(ctx, x - 2.4, 74, 4.8, 4, 1.6, signal);
    } else {
      const eyeHeight = blink || mood === 'sleep' ? 2.8 : working ? 6.3 : 12;
      rect(ctx, x - 4.9, 72 - eyeHeight / 2, 9.8, eyeHeight, 3.8, signal);
      if (detail > .6 && eyeHeight > 6.3) ellipse(ctx, x + 1, 68.7, 1.45, 1.45, '#eafffe');
    }
  }
  ctx.beginPath();
  ctx.moveTo(125, 85);
  ctx.quadraticCurveTo(130, mood === 'annoyed' ? 81 : mood === 'happy' ? 94 : working ? 86 : 90, 135, 85);
  line(ctx, null, signal, 2.3);
  ctx.restore();
}

function walkFoot(cycle, offset, x, axis) {
  const phase = cycle + offset - Math.floor(cycle + offset);
  const planted = phase < STANCE;
  const swing = planted ? 0 : (phase - STANCE) / (1 - STANCE);
  const advance = swing * swing * (3 - 2 * swing);
  // Durante el apoyo, el pie retrocede exactamente lo que avanza el cuerpo.
  const travel = STRIDE_DISTANCE / ART_SCALE * (planted ? STANCE / 2 - phase : STANCE * (advance - .5));
  const lift = 19 * Math.sin(Math.PI * swing) ** 1.45;
  const contactRoll = -.16 * Math.max(0, 1 - phase / .075) + .20 * Math.max(0, (phase - STANCE + .095) / .095);
  const swingRoll = .20 - .36 * advance - Math.sin(Math.PI * swing) * .11;
  return {
    x: x + travel * axis.x,
    groundY: 201 + travel * axis.y,
    lift,
    roll: planted ? contactRoll : swingRoll,
    swing: -travel / (STRIDE_DISTANCE / ART_SCALE * STANCE / 2),
  };
}

export function getCheerPose(time) {
  const repeating = time >= DELIVERY_CELEBRATION_DURATION;
  const repeatInterval = 5.2;
  const restBeforeRepeat = 1.8;
  const age = repeating ? (time - DELIVERY_CELEBRATION_DURATION) % repeatInterval - restBeforeRepeat : time;
  const duration = repeating ? 1.22 : DELIVERY_CELEBRATION_DURATION;
  const armProgress = Math.max(0, Math.min(1, age / .30, (duration - age) / .45));
  const hop = (start, duration) => {
    const progress = (age - start) / duration;
    return progress > 0 && progress < 1 ? Math.sin(Math.PI * progress) : 0;
  };
  return {
    arms: armProgress ** 2 * (3 - 2 * armProgress),
    jump: repeating ? 7.8 * hop(.20, .62) : 8 * hop(.16, .49) + 8.7 * hop(.91, .72),
  };
}

export function drawPipo(ctx, x, y, {
  color = 'white', scale = 1, action = 'idle', phase = 0, motion = true, direction = 1,
  signal = '#83f0df', detail = 1, walkDistance, heading, handTarget, mood, tablet = false, railTravel, carry = false, cheerPose = null,
} = {}) {
  paths ??= Object.fromEntries(Object.entries(PATH_DATA).map(([name, path]) => [name, new Path2D(path)]));
  const palette = PALETTES[color] || PALETTES.white;
  const time = motion ? phase : 0;
  const walking = motion && action === 'walk';
  const seated = action === 'sit';
  const resting = mood === 'sleep';
  const cheer = motion ? cheerPose : null;
  const celebrating = mood === 'happy';
  const frustrated = mood === 'annoyed';
  const working = action === 'work' || action === 'inspect';
  const inspecting = action === 'inspect';
  const facing = direction < 0 ? -1 : 1;
  const headingLength = heading ? Math.hypot(heading.x, heading.y) : 0;
  const axis = headingLength > .001
    ? { x: facing * heading.x / headingLength, y: heading.y / headingLength }
    : { x: 1, y: 0 };
  const distance = Number.isFinite(walkDistance) ? walkDistance : time * 47;
  const cycle = walking ? distance / (STRIDE_DISTANCE * scale) : 0;
  const weight = Math.sin(cycle * Math.PI * 2);
  const bob = cheer ? 0 : seated ? 19 : resting ? 20 + Math.sin(time * 1.8) * 2 : walking ? -3.7 * Math.sin(cycle * Math.PI * 2) ** 2 : Math.sin(time * (working ? 6 : 2.1)) * (working ? 1.35 : 1);
  const shift = walking ? 2.6 * weight : 0;
  const tap = Math.sin(time * 12) * 3.2;

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale * ART_SCALE, scale * ART_SCALE);
  if (cheer) ctx.globalAlpha *= 1 - cheer.jump * .04;
  ellipse(ctx, 1, 2, 38, 10, '#02071270');
  if (cheer) {
    ctx.globalAlpha /= 1 - cheer.jump * .04;
    ctx.translate(0, -cheer.jump / (scale * ART_SCALE));
  }
  ctx.scale(facing, 1);
  ctx.translate(-130, -211);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  let leftFoot;
  let rightFoot;
  if (walking) {
    leftFoot = walkFoot(cycle, .5, 130 - 21 * facing, axis);
    rightFoot = walkFoot(cycle, 0, 130 + 21 * facing, axis);
    for (const foot of [leftFoot, rightFoot]) {
      ellipse(ctx, foot.x, foot.groundY + 11, 13, 3.6, foot.lift < 1 ? '#010410a0' : '#02071240');
    }
    const first = leftFoot.groundY < rightFoot.groundY ? leftFoot : rightFoot;
    const last = first === leftFoot ? rightFoot : leftFoot;
    for (const foot of [first, last]) {
      const hip = 130 + (foot === leftFoot ? -14 : 14) * facing;
      drawLeg(ctx, hip + shift, 155 + bob, foot.x, foot.groundY - foot.lift, palette, detail, foot.lift, foot.roll);
    }
    if (carry) ctx.translate(0, bob);
    else {
      ctx.translate(130 + shift, 162 + bob);
      ctx.rotate(.09 * axis.x + .045 * weight);
      ctx.translate(-130, -162);
    }
  } else if (seated) {
    drawLeg(ctx, 115, 156 + bob, 132, 198, palette, detail, 0);
    drawLeg(ctx, 142, 156 + bob, 158, 203, palette, detail, 0);
    ctx.translate(0, bob);
  } else {
    // Pie de apoyo y paso corto mientras el operador guía el clip por el riel.
    const step = motion && Number.isFinite(railTravel) ? Math.sin(railTravel * .7) : 0;
    const leftLift = Math.max(0, step) * 5;
    const rightLift = Math.max(0, -step) * 5;
    drawLeg(ctx, 116, 155 + bob, 109 - step * 5, 201 - leftLift, palette, detail, leftLift);
    drawLeg(ctx, 144, 155 + bob, 151 - step * 5, 201 - rightLift, palette, detail, rightLift);
    ctx.translate(0, bob);
  }

  ctx.beginPath();
  ctx.moveTo(130, 107);
  ctx.lineTo(130, 118);
  line(ctx, null, '#596d7e', 10);
  filled(ctx, paths.torso, shellFinish(ctx, palette, 130, 110, 60, detail));
  if (detail > .24) {
    line(ctx, paths.torsoLight, palette.glint, 2);
    line(ctx, paths.torsoSeam, palette.shadow, 2.2);
  }
  rect(ctx, 114, 128, 32, 18, 5, '#435965', INK, 2);
  rect(ctx, 121, 135, 18, 3.5, 1.5, signal);

  drawHead(ctx, palette, signal, detail, {
    mood,
    tilt: resting ? .27 : frustrated ? -.16 : celebrating ? -.08 + Math.sin(time * 3.5) * .05 : working ? .095 + Math.sin(time * 3.8) * .045 : walking ? -.034 * weight : Math.sin(time * 2.15) * .045,
    working,
    blink: motion && ((time % 4.2) + 4.2) % 4.2 > 4.02,
  });
  if (carry) {
    const palmY = 211 - bob + (handTarget ? handTarget.y - y : -8.8) / (scale * ART_SCALE);
    const palmX = 130 + (handTarget ? (handTarget.x - x) * facing : 6.4) / (scale * ART_SCALE);
    drawArm(ctx, [102, 124], [126, 151], [palmX - 13, palmY + 5], palette, signal, true, detail);
    drawArm(ctx, [158, 124], [176, 145], [palmX, palmY], palette, signal, true, detail);
  } else if (tablet) {
    drawArm(ctx, [102, 124], [105, 145], [121, 144], palette, signal, true, detail);
    drawArm(ctx, [158, 124], [164, 142], [156, 136 + tap / 2], palette, signal, true, detail);
    ctx.save();
    ctx.translate(137, 137);
    ctx.rotate(-.18);
    rect(ctx, -17, -15, 34, 25, 4, '#253947', '#8aa6b6', 2);
    rect(ctx, -12, -11, 24, 17, 2, '#14262e');
    rect(ctx, -9, -7, 17, 2, 1, signal);
    rect(ctx, -9, -1, 10 + Math.abs(tap), 2, 1, '#debf73');
    ctx.restore();
  } else if (cheer) {
    const wave = Math.sin(time * Math.PI * 3.3) * 5;
    for (const side of [-1, 1]) {
      const shoulder = [130 + side * 28, 124];
      const elbow = [130 + side * (47 + cheer.arms * 3), 141 - cheer.arms * 41];
      const hand = [130 + side * (44 + cheer.arms * (15 + wave)), 153 - cheer.arms * (78 + side * wave)];
      drawArm(ctx, shoulder, elbow, hand, palette, signal, false, detail);
    }
  } else if (celebrating) {
    drawArm(ctx, [102, 124], [88, 138], [100, 147], palette, signal, false, detail);
    drawArm(ctx, [158, 124], [174, 133], [172, 104 + tap * .6], palette, signal, true, detail);
  } else if (frustrated) {
    drawArm(ctx, [102, 124], [93, 146], [135, 139], palette, signal, false, detail);
    drawArm(ctx, [158, 124], [173, 145], [124, 150], palette, signal, false, detail);
  } else if (working) {
    drawArm(ctx, [102, 124], [105, 148], [133, 146 + tap], palette, signal, true, detail);
    const relaxedX = inspecting ? 180 : 184;
    const relaxedY = (inspecting ? 128 : 141) - tap;
    const grip = handTarget?.grip ?? 0;
    const palmX = handTarget ? 130 + facing * (handTarget.x - x) / (scale * ART_SCALE) : relaxedX;
    const palmY = handTarget ? 211 - bob + (handTarget.y - y) / (scale * ART_SCALE) : relaxedY;
    const reachX = relaxedX + (Math.min(260, Math.max(131, palmX)) - relaxedX) * grip;
    const reachY = relaxedY + (Math.min(164, Math.max(8, palmY)) - relaxedY) * grip;
    const elbow = [179 + (reachX - relaxedX) * .5, 143 + (reachY - relaxedY) * .5];
    drawArm(ctx, [158, 124], elbow, [reachX, reachY], palette, signal, true, detail);
  } else if (walking) {
    const leftSwing = leftFoot.swing;
    const rightSwing = rightFoot.swing;
    drawArm(ctx, [102, 124], [88 + 7 * leftSwing, 143],
      [90 + (8 + axis.x * 13) * leftSwing, 153 - 5 * leftSwing], palette, signal, false, detail);
    drawArm(ctx, [158, 124], [171 + 7 * rightSwing, 142],
      [173 + (8 + axis.x * 13) * rightSwing, 152 - 5 * rightSwing], palette, signal, false, detail);
  } else {
    drawArm(ctx, [102, 124], [83, 141], [86, 153], palette, signal, false, detail);
    drawArm(ctx, [158, 124], [177, 141], [174, 153], palette, signal, false, detail);
  }
  if (resting && detail > .35) {
    ctx.translate(208, 35 - Math.sin(time * 1.5) * 5);
    ctx.scale(facing, 1);
    ctx.font = 'bold 21px sans-serif';
    ctx.fillStyle = '#b7dedb';
    ctx.fillText('z', 0, 0);
    ctx.font = 'bold 14px sans-serif';
    ctx.fillText('z', 15, -14);
  }
  ctx.restore();
}
