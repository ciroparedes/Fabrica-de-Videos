import { DOCK_PORTS } from './catalog.js';

const WIDTH = 360;
const HEIGHT = 640;
const CENTER = WIDTH / 2;
const CELL = 12;
const PRESENTER_CELL = 5;
const BASE = '#071224';
const SCREEN_RECESS_X = 15;
const SCREEN_REVEAL_DELAY_SEC = .095;
const FRAGMENT_SETTLE_SEC = .26;
const BURST_DURATION = 1.68;
const DELIVERY_DURATION = 2.1;
const FRAME_INTERVAL = 1 / 30;
const SIGNALS = {
  idle: { color: '#789bc9', label: 'Esperando materiales' },
  encode: { color: '#53e3f4', label: 'Preparando escena' },
  sync: { color: '#b1a3ff', label: 'Ensamblando capas' },
  render: { color: '#74e9ff', label: 'Renderizando' },
  settle: { color: '#b9dcff', label: 'Integrando últimos paquetes' },
};

const PORTS = new Map(DOCK_PORTS.map(port => [port.officeId, port]));
const TEXT_MARKS = ['A', 'a', '¶', '+'];

// Contornos muestreados del recorte de la apertura de Flow. Cada fila contiene pares
// de columnas codificadas en base 62, más el centro de la mano para iluminar el gesto.
const REFERENCE_SCALE = 5.6;
const REFERENCE_X = 29;
const REFERENCE_Y = 47;
const OPENING_POSES = [
  [48.6, 75.8, '- OT KX JZ IZ IZ IZ Ia Ia Ia JZ KY LX LX Ib Dg 9l 7m 6n 5o 4p 4p 3q 2r 2r 1s 2r 2ABhjr 2ABhjs 19Bhks 19Chks 19Chls 09Bhks 19Bhks 19Biks 18Bhkr 28Bikr 28Aikq 38Ajkp 38Ap 3p 4o'],
  [46.4, 69.5, '- OT KX JZ IZ IZ IZ Ia Ia Ia JY KY LX MX Jb Eg 9l 7m 6n 5o 5p 4q 3q 2r 2s 1s 0r 0r 0ACijr 0AChjs 09Chis 08Chis 07Cr 35Bq Bm Bj Bi Bi Aj Aj 9j 9k'],
  [45.8, 70.8, '- NT KX IZ IZ IZ IZ Ia Ha IZ JY KY LX MX Jb Eg 9l 7m 6n 5o 5p 4p 4q 3r 3r 2s 3r 3r 0BChjr 0ACs 0ACs 09Cs 09Cr 06Bp 17Bm Bk Bi Bi Aj Aj 9j 9k'],
  [43.8, 67.2, '- NU KY JZ IZ IZ IZ Ia Ia Ia JZ KY LX MX Jb Dg 9l 7m 6n 5o 5p 4q 3q 3r 2s 1s 2r 2BCr 2ACs 1ACs 09Cs 09Cr 09Cq 08Bh 18Bi 18Bi 18Bh 08Ai 07Aj 16Aj 2j 4k'],
  [42.5, 66.5, '- NU KY IZ IZ IZ IZ Ia Ha Ia JZ KY LX MX Ib Dg 9l 7m 6n 5o 5p 4q 4q 3r 2s 2s 3s 3r 3ijs 2BCs 2ACs 2ACs 1ABr 1ABh 1ABi 19Bi 19Bh 28Ai 28Ai 27Ai 279j 279j'],
  [41.9, 71.2, '- MT JY IY HZ HZ IZ Ia Ha HZ IY KX LX LX Jb Eg 9k 7m 6n 5o 5p 4p 4q 3r 3r 2s 3s 4r 3ijs 3BCiks 2BChjs 2BCs 1ACr 1ABo 1ABi 19Bi 19Bh 18Ai 17Ai 17Ai 169j 169j'],
].map(([handX, handY, contour]) => ({
  handX: REFERENCE_X + handX * REFERENCE_SCALE,
  handY: REFERENCE_Y + handY * REFERENCE_SCALE,
  rows: contour.split(' ').map(row => row === '-' ? [] : [...row].map(char => char.charCodeAt(0) - (char <= '9' ? 48 : char <= 'Z' ? 55 : 61))),
}));
const PRESENTER_TONES = ['#09182e', '#142b49', '#1c4065', '#25678f', '#368fbd', '#54b9e0', '#a3eeff'];
const SCENE_WEIGHTS = {
  story_script: .11, visual_story: .21, voice_audio: .07, flow_gen: .48,
  montage_edit: .17, assets_remotion: .13, direction: .10, render_qa: .09,
};
const PRESENTER_BANDS = {
  story_script: [388, 511], visual_story: [241, 338], voice_audio: [294, 400], flow_gen: [110, 352],
  montage_edit: [331, 510], assets_remotion: [251, 493], direction: [129, 496], render_qa: [108, 530],
};
const clamp01 = value => Math.min(1, Math.max(0, value));
const smooth = value => value * value * (3 - 2 * value);
const mix = (from, to, progress) => from + (to - from) * progress;
const noise = seed => ((Math.imul((seed ^ 0x72c5) >>> 0, 2654435761) >>> 0) % 997) / 997;

function outlineInset(rows, x, y, outer = false) {
  const col = (x - REFERENCE_X) / REFERENCE_SCALE;
  const row = ((y - REFERENCE_Y) / REFERENCE_SCALE - 8) / 2;
  const first = Math.floor(row);
  function inset(bounds = []) {
    if (outer && bounds.length) return Math.min(col - bounds[0], bounds.at(-1) - col);
    let distance = -3;
    for (let i = 0; i < bounds.length; i += 2) {
      distance = Math.max(distance, Math.min(col - bounds[i], bounds[i + 1] - col));
    }
    return distance;
  }
  return mix(inset(rows[first]), inset(rows[first + 1]), row - first) * REFERENCE_SCALE;
}

function presenterPose(time) {
  const last = OPENING_POSES.length - 1;
  const cycle = (time * 2.15) % (last * 2);
  const sample = Math.min(cycle, last * 2 - cycle);
  const from = Math.floor(sample);
  const to = Math.min(last, from + 1);
  const blend = smooth(sample - from);
  return {
    from, to, blend,
    handX: mix(OPENING_POSES[from].handX, OPENING_POSES[to].handX, blend),
    handY: mix(OPENING_POSES[from].handY, OPENING_POSES[to].handY, blend),
  };
}

function getRegion(x, y, distance) {
  if (distance > 1) return 'render_qa';
  if (y >= 470) return 'story_script';
  if (y >= 410 && Math.abs(x - CENTER) < 116) return 'voice_audio';
  if (y < 134 && Math.abs(x - CENTER) < 111) return 'direction';
  if ((x < 97 && y > 163 && y < 252) || (x > 237 && y > 302 && y < 407)) return 'assets_remotion';
  if (Math.hypot((x - CENTER) / 118, (y - 284) / 162) < 1) return 'flow_gen';
  if (y > 296 && y < 469 && Math.abs(x - CENTER) > 101) return 'montage_edit';
  return 'visual_story';
}

const mosaic = [];
const regions = new Map(DOCK_PORTS.map(port => [port.officeId, []]));
const REST_POSE = presenterPose(0);
for (let row = 0, y = 66; y <= 606; row++, y += CELL) {
  for (let col = 0, x = 12; x <= 348; col++, x += CELL) {
    const distance = Math.abs((x - CENTER) / 157) ** 4 + Math.abs((y - 329) / 263) ** 4;
    const port = PORTS.get(getRegion(x, y, distance));
    const grain = noise(row * 37 + col * 13);
    const group = noise(Math.floor(row / 3) * 155 + Math.floor(col / 3) * 41);
    const tile = {
      x, y, grain, group, port,
      depth: clamp01(1.13 - distance),
    };
    mosaic.push(tile);
    if (x >= SCREEN_RECESS_X + 12) regions.get(port.officeId).push(tile);
  }
}

const presenterMosaic = [];
for (let row = 0, y = 84; y <= 554; row++, y += PRESENTER_CELL) {
  for (let col = 0, x = 24; x <= 336; col++, x += PRESENTER_CELL) {
    const insets = OPENING_POSES.map(({ rows }) => outlineInset(rows, x, y));
    if (insets.every(inset => inset < -4)) continue;
    const outerInsets = OPENING_POSES.map(({ rows }) => outlineInset(rows, x, y, true));
    const grain = noise(row * 77 + col * 37 + row * col);
    const group = noise(Math.floor(row / 4) * 197 + Math.floor(col / 4) * 149);
    const reveal = clamp01((y - 84) / 470) * .45 + group * .17 + grain * .07;
    const chestLight = clamp01(1 - Math.hypot((x - 143) / 97, (y - 352) / 168)) * .13;
    presenterMosaic.push({ x, y, insets, outerInsets, grain, group, reveal, chestLight });
  }
}

const persistentTiles = presenterMosaic.filter(tile => tile.insets.every(inset => inset >= 4));
const presenterTargets = new Map(DOCK_PORTS.map(({ officeId }) => {
  const [start, end] = PRESENTER_BANDS[officeId];
  return [officeId, persistentTiles.filter(({ y }) => y >= start && y <= end)];
}));

const intakeTargets = new Map(DOCK_PORTS.map(({ officeId, position, edge }) => [
  officeId, mosaic.filter(({ x, y }) => {
    const inset = edge === 'right' ? WIDTH - x : x;
    return inset >= 54 && inset <= 143 && Math.abs(y - HEIGHT * position) < 78;
  }),
]));

function paintTile(ctx, x, y, size, color, opacity, facet = false) {
  const left = Math.round(x - size / 2);
  const top = Math.round(y - size / 2);
  ctx.fillStyle = color;
  ctx.globalAlpha = opacity;
  ctx.fillRect(left, top, size, size);
  if (facet) {
    ctx.fillStyle = '#deefff';
    ctx.globalAlpha = opacity * .31;
    ctx.fillRect(left, top, size, Math.max(1, Math.floor(size * .20)));
  }
}

function createArrival({ officeId: portId, position, edge }, seed, scoped) {
  const fromRight = edge === 'right';
  const portY = HEIGHT * position;
  const count = scoped ? 18 : 7;
  const key = Math.floor(seed * 127);
  const fragments = Array.from({ length: count }, (_, index) => {
    const drift = noise(key + index * 173);
    const contour = scoped && index % 4 !== 0;
    const destinations = contour ? presenterTargets.get(portId) : scoped ? regions.get(portId) : intakeTargets.get(portId);
    const target = destinations[Math.floor((index + drift) * destinations.length / count)];
    // El primer tramo queda tapado detrás del labio interno del cristal.
    const inset = SCREEN_RECESS_X - 4 + 7 * drift;
    const originX = fromRight ? WIDTH - inset : inset;
    const originY = portY + (noise(key + index * 331) - .5) * 8;
    const distance = Math.hypot(target.x - originX, target.y - originY);
    const launch = SCREEN_REVEAL_DELAY_SEC + index / count * .19 + .037 * drift;
    const flight = .34 + Math.min(.46, distance * .00108) + drift * .10;
    return {
      originX, originY, target, launch, flight, drift, contour,
      arcX: (fromRight ? -1 : 1) * (4 + drift * Math.min(25, distance * .16)),
      arcY: (noise(key + index * 521) - .5) * Math.min(60, distance * .35 + 12),
    };
  });
  return { portY, fromRight, fragments };
}

function drawFragment(ctx, kind, x, y, size, tint, index) {
  const left = x - size / 2;
  const top = y - size / 2;
  ctx.fillStyle = tint;
  if (kind === 'script_sheet') {
    ctx.font = `700 ${size + 1}px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(TEXT_MARKS[index % TEXT_MARKS.length], x, y);
  } else if (kind === 'audio_wave') {
    for (let bar = 0; bar < 3; bar++) {
      const height = size * (bar === 1 ? 1 : .46 + (index + bar) % 3 * .13);
      ctx.fillRect(left + bar * size / 3, y - height / 2, size * .20, height);
    }
  } else if (kind === 'flow_clip' || kind === 'storyboard_card' || kind === 'render_frame') {
    ctx.strokeStyle = tint;
    ctx.lineWidth = Math.max(.7, size * .13);
    ctx.strokeRect(left, top, size, size * .82);
    ctx.fillRect(left + size * .30, top + size * .27, size * .40, size * .28);
  } else if (kind === 'direction_cue' || kind === 'remotion_asset') {
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x + size * .55, y);
    ctx.lineTo(x, y + size * .46);
    ctx.lineTo(x - size * .55, y);
    ctx.closePath();
    ctx.fill();
    if (kind === 'remotion_asset') ctx.fillRect(x - size * .23, y - size * .76, size * .46, size * .17);
  } else {
    ctx.fillRect(left, y - size * .19, size, size * .38);
    ctx.fillRect(x + size * .12, top, size * .21, size);
  }
}

export class EncodingPreview {
  constructor(canvas, status, progress) {
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    this.ctx = canvas.getContext('2d');
    this.frame = canvas.parentElement;
    this.status = status;
    this.progress = progress;
    this.phase = 'idle';
    this.percent = 0;
    this.bursts = [];
    this.receivedTracks = new Set();
    this.sceneTracks = new Map();
    this.deliveryTime = null;
    this.ready = false;
    this.dirty = true;
    this.poseTime = 0;
    this.frameElapsed = 0;
    this.buildLevel = 0;
  }

  sync(phase, percent) {
    if (this.deliveryTime !== null || (this.phase === phase && this.percent === percent)) return false;
    this.phase = phase;
    this.percent = percent;
    this.status.textContent = SIGNALS[phase].label;
    this.progress.textContent = phase === 'idle' ? '' : percent + '%';
    this.dirty = true;
    return true;
  }

  recordSignal({ sceneId, trackId, officeId }) {
    // Solo los paquetes con escena identificada instalan piezas en esa composición.
    let received = this.receivedTracks;
    if (sceneId) {
      if (!this.sceneTracks.has(sceneId)) this.sceneTracks.set(sceneId, new Set());
      received = this.sceneTracks.get(sceneId);
    }
    const key = officeId || trackId;
    if (received.has(key)) return false;
    received.add(key);
    this.dirty = true;
    return true;
  }

  feed({ color, kind, seed = 0, portId, sceneId, first = false }) {
    const port = PORTS.get(portId);
    if (!port || this.deliveryTime !== null) return;
    const samePort = this.bursts.filter(burst => burst.portId === portId);
    const scoped = Boolean(sceneId && sceneId === this.sceneId);
    if (!first && samePort.some(burst => burst.age < .22)) return;
    if (samePort.length >= 2) {
      const discard = samePort.find(burst => !burst.scoped || !burst.first);
      if (!discard && !first) return;
      this.bursts.splice(this.bursts.indexOf(discard || samePort[0]), 1);
    }
    const arrival = createArrival(port, seed, scoped);
    this.bursts.push({ color: color || port.accent, kind, seed, portId, sceneId, scoped, first, ...arrival, age: 0 });
    this.dirty = true;
  }

  setMoment(sceneId, track) {
    if (this.sceneId === sceneId && this.focusTrack === track) return false;
    if (this.sceneId !== sceneId) this.bursts = this.bursts.filter(burst => !burst.sceneId || burst.sceneId === sceneId);
    this.sceneId = sceneId;
    this.focusTrack = track;
    this.dirty = true;
    return true;
  }

  beginDelivery() {
    if (this.deliveryTime !== null) return;
    this.deliveryTime = 0;
    this.phase = 'render';
    this.percent = 100;
    this.bursts.length = 0;
    this.status.textContent = 'Composición final';
    this.progress.textContent = '100%';
    this.dirty = true;
  }

  step(dt, motion) {
    const hadBursts = this.bursts.length > 0;
    if (this.deliveryTime !== null) {
      this.deliveryTime += dt;
      this.ready = this.deliveryTime >= DELIVERY_DURATION;
    }
    if (motion) {
      for (const burst of this.bursts) burst.age += dt;
      this.bursts = this.bursts.filter(burst => burst.age < BURST_DURATION);
    } else {
      this.bursts.length = 0;
    }
    const animate = motion && (this.phase !== 'idle' || hadBursts);
    if (animate) {
      this.poseTime += dt;
      this.frameElapsed += dt;
      const target = this._presenterProgress(this.bursts);
      const advance = dt * (target < this.buildLevel ? 1.55 : .67);
      this.buildLevel = Math.max(this.buildLevel - advance, Math.min(this.buildLevel + advance, target));
    }
    if (this.dirty || (hadBursts && !this.bursts.length) || (animate && this.frameElapsed >= FRAME_INTERVAL)) this.draw(motion);
    return this.ready;
  }

  _presenterProgress(bursts) {
    const scoped = this.sceneTracks.get(this.sceneId);
    let coverage = Math.min(.26, this.percent * .0033);
    for (const { officeId, trackId } of DOCK_PORTS) {
      if (!scoped?.has(officeId) && !scoped?.has(trackId)) continue;
      const arrival = bursts.find(burst => burst.portId === officeId && burst.scoped && burst.first);
      const pieces = arrival?.fragments.filter(fragment => fragment.contour);
      const settled = pieces?.length ? pieces.reduce((coverage, { launch, flight }) =>
        coverage + smooth(clamp01((arrival.age - launch - flight) / FRAGMENT_SETTLE_SEC)), 0) / pieces.length : 1;
      coverage += SCENE_WEIGHTS[officeId] * settled;
    }
    return clamp01(coverage);
  }

  draw(motion) {
    const ctx = this.ctx;
    if (!ctx) return;
    this.dirty = false;
    this.frameElapsed %= FRAME_INTERVAL;
    const bursts = motion ? this.bursts : [];
    this.frame.classList.toggle('is-receiving', bursts.length > 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = BASE;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    const atmosphere = ctx.createRadialGradient(CENTER, 282, 12, CENTER, 282, 310);
    atmosphere.addColorStop(0, this.phase === 'idle' ? '#1a3152' : '#263958');
    atmosphere.addColorStop(1, BASE);
    ctx.fillStyle = atmosphere;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    const delivery = motion ? clamp01((this.deliveryTime ?? 0) / DELIVERY_DURATION) : 0;
    const progress = motion ? this.buildLevel : this._presenterProgress([]);
    const pose = motion ? presenterPose(this.poseTime) : REST_POSE;
    const build = clamp01(progress + smooth(clamp01(delivery * 3.7)));
    this._drawMosaic(ctx, pose, build, delivery);
    for (const burst of bursts) this._drawArrival(ctx, burst);
    this._drawPlayMark(ctx, delivery);
    ctx.globalAlpha = 1;
  }

  _drawMosaic(ctx, pose, build, delivery) {
    const accent = SIGNALS[this.phase].color;
    const intensity = this.percent / 100;
    const wave = delivery ? Math.sin(delivery * 2 * Math.PI) ** 2 : 0;
    const bloom = delivery ? smooth(clamp01(delivery * 4)) * (.33 + wave * .67) : 0;
    const hue = 177 + delivery * 292;
    if (bloom) {
      const light = ctx.createRadialGradient(CENTER, 320, 30, CENTER, 320, 370);
      light.addColorStop(0, `hsl(${hue + 32} 76% 46%)`);
      light.addColorStop(1, `hsl(${hue} 72% 32%)`);
      ctx.fillStyle = light;
      ctx.globalAlpha = .29 * bloom;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }
    for (const { x, y, port, grain, group, depth } of mosaic) {
      const focus = this.focusTrack === port.trackId;
      const color = bloom ? `hsl(${hue + group * 72 + y * .20} 82% 44%)` : focus ? accent : '#49668d';
      const size = Math.round(3 + depth * 3 + bloom * 2);
      const opacity = .04 + depth * .075 + intensity * .025 + grain * .02 + (focus ? .08 : 0) + bloom * .22;
      paintTile(ctx, x, y, size, color, opacity);
    }

    this._drawPresenter(ctx, pose, build, bloom, hue, wave);
  }

  _drawPresenter(ctx, pose, build, bloom, hue, wave) {
    if (!build) return;
    for (const { x, y, insets, outerInsets, grain, group, reveal, chestLight } of presenterMosaic) {
      const inset = mix(insets[pose.from], insets[pose.to], pose.blend);
      const contour = smooth(clamp01((inset + 3) / 8));
      if (!contour) continue;
      const settle = smooth(clamp01((build - reveal) * 7));
      const scaffold = smooth(clamp01((build - reveal + .096) * 5)) * clamp01(build * 9);
      if (!scaffold) continue;

      const outer = mix(outerInsets[pose.from], outerInsets[pose.to], pose.blend);
      const rim = (1 - smooth(clamp01((inset - 2) / 26))) * (1 - .75 * smooth(clamp01((outer - 7) / 33)));
      const keyLight = clamp01((256 - x) / 158);
      const hand = clamp01(1 - Math.hypot((x - pose.handX) / 29, (y - pose.handY) / 44));
      const shoulder = y > 240 && y < 350 ? clamp01((208 - x) / 155) * .15 : 0;
      const light = clamp01(.16 + keyLight * .17 + rim * (.25 + keyLight * .26) + hand * .31 + shoulder + grain * .11 + chestLight);
      const shade = Math.min(PRESENTER_TONES.length - 1, Math.floor(light * PRESENTER_TONES.length));
      const violetEdge = x > 213 && rim > .57;
      const color = bloom
        ? `hsl(${hue + group * 83 + y * .18} ${62 + bloom * 23}% ${30 + light * 32 + wave * 11}%)`
        : violetEdge ? (grain > .48 ? '#8a7bd7' : '#5b5ca2') : PRESENTER_TONES[shade];
      const hem = 1 - smooth(clamp01((y - 512) / 48));
      const opacity = contour * (.09 * scaffold + .82 * settle + .08 * bloom) * hem;
      const size = Math.round(1.5 + settle * 2.5 + bloom * .65);
      paintTile(ctx, x, y, size, color, clamp01(opacity), rim * settle > .67 && grain > .74);
    }
  }

  _drawArrival(ctx, burst) {
    const { age, color, kind, scoped, fromRight, fragments } = burst;
    if (age < SCREEN_REVEAL_DELAY_SEC) return;
    const intensity = scoped ? 1 : .69;

    ctx.save();
    ctx.beginPath();
    ctx.rect(SCREEN_RECESS_X, 10, WIDTH - SCREEN_RECESS_X * 2, HEIGHT - 20);
    ctx.clip();

    for (const [index, particle] of fragments.entries()) {
      const { originX, originY, target, launch, flight, drift, contour, arcX, arcY } = particle;
      const travel = (age - launch) / flight;
      if (travel < 0) continue;
      const tint = index % 5 === 0 ? '#e4f6ff' : color;
      if (travel >= 1) {
        const settling = ((travel - 1) * flight) / FRAGMENT_SETTLE_SEC;
        if (settling >= 1) continue;
        const fade = (1 - smooth(settling)) * intensity;
        if (contour && settling < .5) paintTile(ctx, target.x, target.y, PRESENTER_CELL + 5, color, .23 * fade);
        paintTile(ctx, target.x, target.y, contour ? PRESENTER_CELL : 4, tint, fade, contour);
        if (settling < .55) {
          const offset = 3 + settling * 5;
          for (const side of [-1, 1]) {
            paintTile(ctx, target.x + side * offset, target.y - side * offset * .64, 2, color, fade * .61);
          }
        }
        continue;
      }
      const path = smooth(travel);
      const arc = Math.sin(Math.PI * path);
      const x = mix(originX, target.x, path) + arc * arcX;
      const y = mix(originY, target.y, path) + arc * arcY;
      const inset = fromRight ? WIDTH - x : x;
      const exposed = smooth(clamp01((inset - SCREEN_RECESS_X) / 13));
      if (exposed === 0) continue;
      const size = mix(1.6, mix(scoped ? 5.6 + drift * 2.8 : 4.2 + drift * 1.9, 3.5, path), exposed);
      ctx.globalAlpha = exposed * intensity * (.66 + drift * .34);
      drawFragment(ctx, kind, x, y, size, tint, index);
    }
    ctx.restore();
  }

  _drawPlayMark(ctx, delivery) {
    const opacity = smooth(clamp01((delivery - .18) / .24)) * (1 - smooth(clamp01((delivery - .68) / .25)));
    if (!opacity) return;
    const y = HEIGHT / 2;
    ctx.globalAlpha = opacity;
    ctx.fillStyle = '#d9f7ff';
    for (let col = 0; col < 5; col++) {
      const height = (5 - col) * 3.4;
      ctx.fillRect(CENTER - 6 + col * 2.7, y - height / 2, 2.7, height);
    }
  }
}
