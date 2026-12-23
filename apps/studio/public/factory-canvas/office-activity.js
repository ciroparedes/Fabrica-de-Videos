import { MONTAGE_CLIP_COLORS } from './montage-workbench.js';
import { OFFICE_STATES } from './catalog.js';
import { getOfficeFootprint, worldToIso } from './iso-math.js';
import { OFFICE_ARCHITECTURE, getPavilionMonitor } from './office-layout.js';
import { hexToRgba } from './office-blueprints.js';

const THEMES = {
  story_script: { wall: [2, -125, 83, 39], kind: 'sheet' },
  visual_story: { wall: [-13, -122, 97, 43], kind: 'frame' },
  flow_gen: { wall: [-13, -122, 101, 42], kind: 'frame' },
  montage_edit: { wall: [12, -66, 53, 33], kind: 'track' },
  assets_remotion: { wall: [-13, -117, 101, 54], kind: 'layer' },
  direction: { wall: [-13, -115, 101, 44], kind: 'grade' },
  render_qa: { wall: [-13, -116, 101, 48], kind: 'review' },
};

const STATE_LABEL = {
  [OFFICE_STATES.IDLE]: 'En espera',
  [OFFICE_STATES.ACTIVE]: 'En proceso',
  [OFFICE_STATES.FINALIZING]: 'Finalizando',
  [OFFICE_STATES.COMPLETED]: 'Listo',
  [OFFICE_STATES.ERROR]: 'Revisar',
};
const clamp = value => Math.max(0, Math.min(1, value));
const thumbnails = new Map();

function localResource(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null;
  const url = new URL(value, 'http://studio.invalid');
  return url.origin === 'http://studio.invalid' ? url.pathname + url.search : null;
}

function box(ctx, x, y, width, height, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, width, height);
}

function line(ctx, x, y, toX, toY, color, width = 1) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(toX, toY);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function label(ctx, text, x, y, max, color = '#d6e9fa', size = 7.7) {
  const value = typeof text === 'string' ? text.trim().replace(/\s+/g, ' ') : '';
  if (!value) return;
  ctx.font = `600 ${size}px StudioGeist, system-ui, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = color;
  let characters = [...value];
  if (ctx.measureText(value).width > max) {
    while (characters.length > 1 && ctx.measureText(characters.join('') + '…').width > max) characters.pop();
    characters.push('…');
  }
  ctx.fillText(characters.join(''), x, y);
}

function wrapped(text, limit, count) {
  const rows = [''];
  for (const word of text.trim().split(/\s+/)) {
    const last = rows.length - 1;
    if (rows[last] && rows[last].length + word.length + 1 > limit) {
      if (rows.length >= count) break;
      rows.push(word);
    } else {
      rows[last] += (rows[last] ? ' ' : '') + word;
    }
  }
  return rows;
}

function currentTask(node) {
  if (node.state === OFFICE_STATES.ERROR) return node.errorMessage || node.statusDetail;
  const latest = node.tasks?.findLast(item => item.status === 'running');
  return latest?.label || (node.state === OFFICE_STATES.ACTIVE ? node.currentTaskLabel : '') || node.statusDetail;
}

function getThumbnail(record) {
  const url = localResource(record?.thumbnailUrl || record?.posterUrl || record?.previewUrl);
  if (!url || typeof Image !== 'function' || /\.(mp4|wav|webm|mp3)(?:\?|$)/i.test(url)) return null;
  if (!thumbnails.has(url)) {
    if (thumbnails.size >= 20) thumbnails.delete(thumbnails.keys().next().value);
    const image = new Image();
    image.src = url;
    thumbnails.set(url, image);
  }
  const image = thumbnails.get(url);
  return image.complete && image.naturalWidth > 0 ? image : null;
}

function drawProgress(ctx, width, y, progress, accent) {
  box(ctx, 5, y, width - 10, 2, '#273b51');
  if (progress > 0) box(ctx, 5, y, (width - 10) * progress, 2, accent);
}

function drawFrames(ctx, records, width, y, height, accent, fine, working, phase) {
  const card = (width - 20) / 3;
  for (let i = 0; i < 3; i++) {
    const x = 5 + (card + 5) * i;
    const item = records[i];
    const ready = Boolean(item && item.status !== 'missing_video' && item.status !== 'pending');
    box(ctx, x, y, card, height, hexToRgba(accent, ready ? .27 : .09));
    ctx.strokeStyle = hexToRgba(accent, ready ? .72 : .30);
    ctx.strokeRect(x + .5, y + .5, card - 1, height - 1);
    const thumbnail = item && fine > .15 ? getThumbnail(item) : null;
    if (thumbnail) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x + 2, y + 2, card - 4, height - 4);
      ctx.clip();
      const scale = Math.max((card - 4) / thumbnail.width, (height - 4) / thumbnail.height);
      ctx.drawImage(thumbnail, x + (card - thumbnail.width * scale) / 2, y + (height - thumbnail.height * scale) / 2,
        thumbnail.width * scale, thumbnail.height * scale);
      ctx.restore();
    } else {
      const r = Math.min(4.4, height * .24);
      box(ctx, x + card / 2 - r, y + height / 2 - r, r * 2, r * 2, hexToRgba(accent, ready ? .78 : .24));
    }
    if (working && i === Math.floor(phase * 3)) {
      box(ctx, x + 1, y + 1, card - 2, 1.4, '#ecf9ff');
    }
  }
}

function drawInstruments(ctx, node, { phase, working, width, height, fine, preview, timeline, scenes, montageWork }) {
  const { accent, id } = node.spec;
  const progress = Number.isFinite(node.progress) ? clamp(node.progress) : 0;
  const bottom = height - 5;
  switch (id) {
    case 'story_script': {
      const research = preview?.research || null;
      if (research?.present) {
        const pillarCode = String(research.pillar || 'editorial').split('-')[0].toUpperCase();
        const srcCount = Number(research.sourcesCount || 0);
        const estSec = Math.round(Number(research.estimatedDurationSec || 0));
        const dedupBadge = research.dedupVerdict === 'clear' ? '✓ INÉDITO' : 'REG.';
        const header = `${pillarCode} · ${srcCount} FUENTES${estSec ? ` · ${estSec}s` : ''} · ${dedupBadge}`;
        label(ctx, header, 5, 10.5, width - 10, '#7dd3fc', 5.8);
        line(ctx, 5, 13.5, width - 5, 13.5, hexToRgba(accent, .38));
        const bodyText = preview?.scriptExcerpt || research.thesis || research.title || '';
        const rows = wrapped(bodyText, 25, 2);
        rows.forEach((row, i) => label(ctx, row, 5, 21 + i * 7.6, width - 10, '#d6f2ff', 6.2));
      } else {
        const rows = wrapped(preview?.scriptExcerpt || 'Radar EN/ZH · Esperando tema', 26, 3);
        rows.forEach((row, i) => label(ctx, row, 5, 12 + i * 8, width - 10, '#b6e8ff', 6.7));
      }
      if (working) box(ctx, 5 + phase * (width - 11), bottom - 4, 1.3, 3.6, '#e0faff');
      break;
    }
    case 'visual_story':
      drawFrames(ctx, preview?.beats?.length ? preview.beats : scenes, width, 12, Math.max(10, height - 19), accent, fine, working, phase);
      break;
    case 'flow_gen':
      drawFrames(ctx, preview?.flowClips || [], width, 12, Math.max(10, height - 19), accent, fine, working, phase);
      break;
    case 'montage_edit': {
      if (!montageWork) break;
      const cut = montageWork.reviewCut;
      const color = MONTAGE_CLIP_COLORS[cut];
      box(ctx, 7, 10, width - 14, 15, hexToRgba(color, .15));
      box(ctx, 7, 20, width - 14, 5, hexToRgba(color, .25));
      const subjectX = cut ? width * .62 : width * .35;
      ctx.beginPath();
      ctx.arc(subjectX, 16, cut ? 3 : 4.2, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      box(ctx, subjectX - 4, 20, 8, 4, color);
      const slot = (width - 16) / 2;
      MONTAGE_CLIP_COLORS.forEach((tint, i) => box(ctx, 7 + i * (slot + 2), 27, slot, 2, tint));
      if (montageWork.scan !== null) {
        const x = 7 + montageWork.scan * (width - 14);
        line(ctx, x, 26, x, 30, '#e6fcf3', 1.2);
      }
      break;
    }
    case 'assets_remotion': {
      const items = preview?.assets?.length ? preview.assets : node.artifacts || [];
      items.slice(-3).forEach((asset, i) => {
        box(ctx, 5, 14 + i * 8, 5, 4, accent);
        label(ctx, asset.label || asset.title || asset.name || asset.id, 13, 12 + i * 8, width - 18, '#d3e9ff', 6.8);
      });
      break;
    }
    case 'direction':
      ['#75d1fa', '#f499d4', '#ffc37a'].forEach((color, i) => {
        const center = width * (.22 + i * .28);
        ctx.beginPath();
        ctx.arc(center, 22, 5.7, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        const angle = working ? phase * Math.PI * 2 + i : -.85 + i;
        box(ctx, center + Math.cos(angle) * 3 - 1, 22 + Math.sin(angle) * 3 - 1, 2, 2, '#fef4fc');
      });
      if (timeline?.get('transitions')?.length) {
        label(ctx, timeline.get('transitions').at(-1).label, 5, 30, width - 10, '#edd7e5', 6.5);
      }
      break;
    case 'render_qa': {
      const audit = preview?.stillAudit;
      const checked = Number(audit?.checkedFrames);
      label(ctx, Number.isFinite(checked) && checked > 0 ? `${checked} fotogramas revisados` : currentTask(node), 5, 14, width - 10, '#ffded5', 7);
      if (audit?.visualAuditStatus === 'clean') label(ctx, 'Auditoría visual limpia', 5, 25, width - 10, '#a9f4d9', 6.7);
      else if (audit?.blockingFindingsCount) label(ctx, `${audit.blockingFindingsCount} hallazgos bloqueantes`, 5, 25, width - 10, '#ffa59a', 6.7);
      break;
    }
  }
  drawProgress(ctx, width, bottom, progress, accent);
}

function drawMonitorOverview(ctx, kind, width, height, accent) {
  const columns = kind === 'frame' || kind === 'grade' ? 3 : 1;
  const left = 6;
  const usableWidth = width - left * 2;
  const middle = height * .5;
  const panelWidth = usableWidth / columns;
  const bright = hexToRgba(accent, .78);
  const soft = hexToRgba(accent, .19);
  for (let i = 0; i < columns; i++) {
    const x = left + i * panelWidth;
    if (kind === 'frame' || kind === 'review') {
      const tile = kind === 'review' ? 28 : panelWidth - 3;
      const start = kind === 'review' ? (width - tile) / 2 : x;
      box(ctx, start, middle - 8, tile, 16, soft);
      ctx.beginPath();
      ctx.moveTo(start + tile * .4, middle - 4);
      ctx.lineTo(start + tile * .65, middle);
      ctx.lineTo(start + tile * .4, middle + 4);
      ctx.fillStyle = bright;
      ctx.fill();
    } else if (kind === 'grade') {
      ctx.beginPath();
      ctx.arc(x + panelWidth / 2, middle, 5.8, 0, Math.PI * 2);
      ctx.strokeStyle = ['#6dc8ed', '#ec82bd', '#ffc578'][i];
      ctx.lineWidth = 1.65;
      ctx.stroke();
    } else {
      for (let row = 0; row < 3; row++) {
        const offset = kind === 'layer' ? row * 7 : 0;
        const length = usableWidth * (.87 - row * .13) - offset;
        box(ctx, x + offset, middle - 6 + row * 5, length, 2.5, row === 1 ? bright : soft);
        if (kind === 'track') box(ctx, x + length + 3, middle - 6 + row * 5, usableWidth - length - 3, 2.5, bright);
      }
    }
  }
}

export function drawOfficeActivity(ctx, officeNode, { timeSec = 0, detail = 0, fine = 0, motion = true, preview, timeline, scenes = [], montageWork } = {}) {
  const theme = THEMES[officeNode.id];
  if (!theme) return;
  const { accent, cx, cy } = officeNode.spec;
  const center = worldToIso(cx, cy);
  const working = officeNode.state === OFFICE_STATES.ACTIVE || officeNode.state === OFFICE_STATES.FINALIZING;
  const phase = working && motion ? ((timeSec * .63 + officeNode.spec.order * .17) % 1 + 1) % 1 : 0;
  let [x, y, width, height] = theme.wall;
  if (!montageWork && OFFICE_ARCHITECTURE[officeNode.id]) {
    const { minX, minY } = getOfficeFootprint(officeNode.spec);
    const monitor = getPavilionMonitor(officeNode.id);
    if (!monitor) return;
    const mount = worldToIso(minX + monitor.x, minY + monitor.y, monitor.top);
    x = mount.x - center.x;
    y = mount.y - center.y;
    width = Math.min(width, monitor.width);
    height = Math.min(height, monitor.height);
  }
  if (montageWork) {
    const monitor = montageWork.monitor;
    x = monitor.x - center.x;
    y = monitor.y - center.y;
    width = 74;
    height = 38;
  }

  ctx.save();
  ctx.translate(center.x + x, center.y + y);
  ctx.transform(1, montageWork || OFFICE_ARCHITECTURE[officeNode.id] ? 11 / 26 : .46, 0, 1, 0, 0);
  box(ctx, -3, -2, width + 7, height + 8, '#101b28');
  box(ctx, -3, -3, width + 5, height + 5, '#607286');
  box(ctx, -1.8, -1.8, width + 3, height + 3, '#203243');
  box(ctx, 0, 0, width, height, '#081728');
  if (!working) {
    box(ctx, 0, 0, width, height, '#091217');
    ctx.restore();
    return;
  }
  ctx.strokeStyle = hexToRgba(accent, working ? .68 : .37);
  ctx.lineWidth = .9;
  ctx.strokeRect(.6, .6, width - 1.2, height - 1.2);
  ctx.beginPath();
  ctx.rect(1, 1, width - 2, height - 2);
  ctx.clip();

  if (detail < 1) {
    ctx.save();
    ctx.globalAlpha *= 1 - detail;
    drawMonitorOverview(ctx, theme.kind, width, height, accent);
    ctx.restore();
  }
  if (detail > .001) {
    const color = officeNode.state === OFFICE_STATES.ERROR ? '#fca5a5' :
      officeNode.state === OFFICE_STATES.COMPLETED ? '#9df6d4' : accent;
    ctx.save();
    ctx.globalAlpha *= detail * fine;
    const status = officeNode.delivering ? 'Despachando' : STATE_LABEL[officeNode.state];
    if (montageWork) box(ctx, 5, 5.2, 2.3, 2.3, color);
    label(ctx, status, montageWork ? 10 : 5, 3.2, width - 13, color, montageWork ? 5.2 : 7.2);
    ctx.restore();
    ctx.globalAlpha *= detail;
    if (montageWork) ctx.scale(1, height / 31);
    drawInstruments(ctx, officeNode, { phase, working, width, height, fine, preview, timeline, scenes: scenes || [], montageWork });
  }
  ctx.restore();
}
