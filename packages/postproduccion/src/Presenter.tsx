import {AbsoluteFill, Freeze, Img, OffthreadVideo, interpolate, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';
import Art from '@presenter-art';
import type {PresenterArtProps} from './PresenterArt';

export type ArtContext = Pick<PresenterArtProps, 'style' | 'words' | 'events' | 'captionGroups'>;

type Head = {atMs: number; x: number; y: number; w: number; h: number};
type Pose = {atMs: number; x: number; y: number; scale: number};

export type Appearance = {
  id: string;
  role: 'hook' | 'inset' | 'closing';
  mode: 'full' | 'bust' | 'circle';
  side?: 'left' | 'right';
  scale?: number;
  path?: Pose[];
  foreground?: boolean;
  placement?: {left: number; top: number; width: number; height: number};
  startMs: number;
  endMs: number;
  takeStartMs?: number;
  takeEndMs?: number;
  handoff?: string;
  integrateBackground?: boolean;
  fallbackReason?: string;
  matte?: string;
  heads?: Head[];
  captions?: {startMs: number; endMs: number; text: string}[];
};

const bounds = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

// Resolve authored coordinates on the absolute clock, even across trims and sparse jobs.
export function placementAt(item: Appearance, atMs: number, width: number, height: number) {
  const {mode, path} = item;
  const unit = width / 1080;
  const full = mode === 'full';
  const circle = mode === 'circle';
  const baseWidth = full ? width : (circle ? 184 : 420) * unit;
  const baseHeight = full ? height : (circle ? 184 : 690) * unit;
  if (path?.length) {
    const times = path.map(p => p.atMs);
    const sample = (key: 'x' | 'y' | 'scale') => path.length === 1 ? path[0][key] :
      interpolate(atMs, times, path.map(p => p[key]), {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
    const scale = sample('scale');
    const w = baseWidth * scale, h = baseHeight * scale;
    return {width: w, height: h, left: sample('x') * unit - w / 2, top: sample('y') * unit - h / 2};
  }
  // Historical plans had only side and a relative inset size.
  const w = full ? width : Math.round(baseWidth * (item.scale ?? 1));
  const h = full ? height : Math.round(baseHeight * (item.scale ?? 1));
  const left = full ? 0 : item.side === 'right' ? 940 * unit - w : circle ? 64 * unit : 0;
  const top = full ? 0 : circle ? 1180 * unit : height - h;
  return {width: w, height: h, left, top};
}

// Head coordinates from Vision use the original 9:16 frame, normalized from the top left.
// Use one zoom per intervention to avoid pumping as Ciro speaks.
export function headCrop(heads: Head[], atMs: number, side: number) {
  const centers = heads.length ? heads : [{atMs, x: .28, y: .11, w: .44, h: .34}];
  const span = bounds(Math.max(...centers.map(h => Math.max(h.w, h.h * 16 / 9))) * 1.28, .52, 1);
  const times = centers.map(h => h.atMs);
  function follow(axis: 'x' | 'y', extent: 'w' | 'h') {
    const points = centers.map(h => h[axis] + h[extent] / 2);
    return points.length === 1 ? points[0] : interpolate(atMs, times, points, {
      extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
    });
  }
  const width = side / span;
  const height = width * 16 / 9;
  return {
    width, height,
    left: bounds(side * .5 - follow('x', 'w') * width, side - width, 0),
    top: bounds(side * .46 - follow('y', 'h') * height, side - height, 0),
  };
}

export function Caption({text}: {text: string}) {
  const {width} = useVideoConfig();
  return (
    <div style={{
      position: 'absolute', bottom: '20%', left: '8%', right: '12%', textAlign: 'center',
      font: `700 ${54 * (width / 1080)}px/1.22 Arial, sans-serif`, color: '#fff',
    }}>
      <span style={{
        display: 'inline-block', padding: '.18em .42em', borderRadius: '.2em',
        maxWidth: '100%', boxSizing: 'border-box', overflowWrap: 'anywhere',
        textWrap: 'balance', backgroundColor: 'rgba(0,0,0,.76)',
      }}>{text}</span>
    </div>
  );
}

export function Presenter({appearances, art}: {appearances: Appearance[]; art?: ArtContext}) {
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const atMs = frame * 1000 / fps;
  const item = appearances.find(a => atMs >= a.startMs && atMs < a.endMs);
  if (!item) return null;
  const {mode, startMs, endMs} = item;
  const first = Math.ceil(startMs * fps / 1000);
  const last = Math.ceil(endMs * fps / 1000);
  const unit = width / 1080;
  const full = mode === 'full';
  const caption = full && !art && item.captions?.find(c => c.startMs <= atMs && atMs < c.endMs);
  const circle = mode === 'circle';
  const placement = placementAt(item, atMs, width, height);
  const {width: w, height: h} = placement;
  const fade = Math.min(Math.max(1, (last - first) / 2), fps * .16);
  const visibility = full || item.path ? 1 : bounds(Math.min(frame - first + 1, last - frame) / fade, 0, 1);
  const reveal = 1 - (1 - visibility) ** 3;
  const crop = circle ? headCrop(item.heads ?? [], atMs, w) : {width: w, height: h};
  // Map the absolute clock to a source frame before subtracting the matte origin.
  // Rounding the local time instead shifts a cut by one frame at some 24/30 phases.
  const takeFirst = Math.ceil((item.takeStartMs ?? startMs) * fps / 1000);
  const takeEnd = Math.round((item.takeEndMs ?? endMs) * 24 / 1000);
  const safeFrame = Math.min(frame, Math.max(0, Math.ceil((takeEnd - .5) * fps / 24) - 1));
  const sourceFrame = item.matte ? Math.max(0, Math.ceil(
    (Math.round(safeFrame * 24 / fps) - Math.round(takeFirst * 24 / fps)) * fps / 24,
  )) : safeFrame;
  return (
    <AbsoluteFill>
      <div style={{
        position: 'absolute', ...placement, overflow: 'hidden',
        opacity: reveal, translate: '0 ' + ((1 - reveal) * 30 * unit) + 'px',
        borderRadius: circle ? '50%' : 0,
        boxShadow: circle && !item.path ? '0 0 0 3px rgba(255,255,255,.78), 0 6px 21px rgba(0,0,0,.24)' : undefined,
      }}>
        <Freeze active={frame !== sourceFrame} frame={sourceFrame}>
          <OffthreadVideo name="Ciro" src={staticFile(item.matte ?? 'ciro.mp4')} muted transparent={!!item.matte}
            style={{position: 'absolute', ...crop, objectFit: 'cover', objectPosition: mode === 'bust' ? '50% 0%' : undefined}}/>
        </Freeze>
      </div>
      {(full || item.foreground) && art && <Art {...art} appearance={{...item, placement}} frame={frame} timeMs={atMs}
        progress={(frame - first) / Math.max(1, last - first - 1)}/>}
      {caption && <Caption text={caption.text}/>}
    </AbsoluteFill>
  );
}

// A rendered base image uses exactly the same overlay as an authored TSX scene.
export default function VideoBase({baseVideo, baseFrames}: {baseVideo?: string; baseFrames?: number[]}) {
  const frame = useCurrentFrame();
  // Sparse jobs skip the background only when Ciro covers it completely.
  if (baseFrames && !baseFrames.includes(frame)) return null;
  if (!baseVideo) return baseFrames ? <Img src={staticFile(`__frames/${frame}.png`)}/> : null;
  return (
    <AbsoluteFill>
      <OffthreadVideo muted src={staticFile(baseVideo)} style={{width: '100%', height: '100%'}}/>
    </AbsoluteFill>
  );
}
