import {useLayoutEffect, type ReactNode} from 'react';
import {AbsoluteFill, staticFile, useDelayRender} from 'remotion';
import type {Appearance} from './Presenter';

type Word = {id: string; text: string; startMs: number; endMs: number};
export type PresenterArtProps = {
  children?: ReactNode;
  appearance: Appearance;
  frame: number;
  timeMs: number;
  progress: number;
  style: Record<string, unknown>;
  words: Word[];
  captionGroups?: {firstWordId: string; lastWordId: string; startMs: number; endMs: number; text: string; words: Word[]}[];
  events: Record<string, unknown>;
};

// Each render worker loads at most one copy of the episode's bundled display face.
const faces = new Map<string, Promise<FontFace>>();
function useHeadline(file: unknown) {
  const {delayRender, continueRender} = useDelayRender();
  useLayoutEffect(() => {
    if (typeof file !== 'string' || !file) return;
    const handle = delayRender('Tipografía de Ciro');
    if (!faces.has(file)) {
      const face = new FontFace('CiroHeadline', `url(${JSON.stringify(staticFile(file))})`);
      faces.set(file, face.load().then(font => {
        document.fonts.add(font);
        return font;
      }));
    }
    faces.get(file)!.catch(() => undefined).finally(() => continueRender(handle));
  }, [file, delayRender, continueRender]);
}

function accentFor(style: PresenterArtProps['style']) {
  const palette = style.palette;
  const entries = typeof palette === 'object' && palette ? Object.values(palette) : [palette];
  const colors = entries.flatMap(v => typeof v === 'string' ? v.match(/#[\da-f]{6}\b/gi) ?? [] : []);
  // A light, chromatic ink keeps emphasis readable against the dark studio.
  return colors.reduce((best, color) => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
    const score = .3 * r + .6 * g + .1 * b + Math.max(r, g, b) - Math.min(r, g, b);
    return score > best.score ? {score, color} : best;
  }, {score: 0, color: '#FFCC72'}).color;
}

// The face and gestures stay in negative space. Both edges share the same
// voice clock but travel at different depths, resolving inward on the closing.
export default function PresenterArt({appearance, timeMs, progress, style, words, events, children}: PresenterArtProps) {
  useHeadline(appearance.captions?.length ? style.presenterFont : undefined);
  // Older sealed episodes inferred the finish from the original style id.
  const treatment = style.presenterTreatment ?? (
    style.id === 'dada' || style.captionTreatment === 'dada-cutout' ? 'paper' :
    style.id === 'relieve' ? 'metal' : 'neutral'
  );
  const paper = treatment === 'paper';
  const metal = treatment === 'metal';
  const accent = paper ? '#D3261C' : accentFor(style);
  const closing = appearance.role === 'closing';
  const travel = closing ? (1 - progress) ** 2 : 1 - (1 - progress) ** 3;
  const beat = (ms: number) => Math.exp(-(((timeMs - ms - 35) / 96) ** 2));
  const voice = words.reduce((p, w) => Math.max(p, beat(w.startMs)), 0);
  const pulse = Object.values(events).reduce<number>((p, e) =>
    e && typeof e === 'object' && 'atMs' in e && typeof e.atMs === 'number'
      ? Math.max(p, beat(e.atMs)) : p, .5 * voice);
  const cue = appearance.captions?.find(c => c.startMs <= timeMs && timeMs < c.endMs);
  const phrase = cue && words.filter(w => w.endMs > cue.startMs && w.startMs < cue.endMs);
  const family = paper ? '"Abril Fatface", Georgia' : metal ? 'Georgia' : '"Space Grotesk", Arial';

  return <AbsoluteFill style={{pointerEvents: 'none', overflow: 'hidden'}}>
    <svg viewBox="0 0 1080 1920" width="100%" height="100%">
      <defs>
        <radialGradient id="ciro-light">
          <stop stopColor={accent} stopOpacity=".76"/>
          <stop offset=".35" stopColor={accent} stopOpacity=".28"/>
          <stop offset="1" stopColor={accent} stopOpacity="0"/>
        </radialGradient>
        <linearGradient id="ciro-rim" x2="0%" y2="100%">
          <stop stopColor={accent} stopOpacity="0"/>
          <stop offset=".32" stopColor={accent}/>
          <stop offset=".48" stopColor="#FFF9E6"/>
          <stop offset=".61" stopColor={accent}/>
          <stop offset="1" stopColor={accent} stopOpacity="0"/>
        </linearGradient>
        <linearGradient id="ciro-brass" x1="15%" y1="0%" x2="90%" y2="100%">
          <stop stopColor="#503421"/>
          <stop offset=".26" stopColor="#BE9151"/>
          <stop offset={.36 + travel * .26} stopColor="#FFF2C5"/>
          <stop offset=".7" stopColor="#8B6232"/>
          <stop offset="1" stopColor="#291C13"/>
        </linearGradient>
        <pattern id="ciro-ink" width="16" height="16" patternUnits="userSpaceOnUse">
          <circle cx="5" cy="5" r="4" fill="#16130F"/>
        </pattern>
      </defs>
      {[0, 1].map(i => {
        const y = i ? 1020 - 510 * travel : 310 + 430 * travel;
        return <g key={i} transform={`translate(${i * 1080} ${y}) scale(${i ? -1 : 1} 1)`}>
          <ellipse rx={260 + 65 * pulse} ry="510" fill="url(#ciro-light)" opacity={.48 + .26 * pulse}/>
          {paper ? <g transform={`translate(${-32 + 22 * travel} 0) rotate(${i ? 11 : -9})`}>
            <path d="M-60 -285L103 -263L86 -208L111 -173L95 -98L119 -77L78 -4L91 14L74 114L96 150L50 236L-60 221Z" fill="#F3ECDD"/>
            <path d="M-60 -264L78 -243L52 -113L94 -72L56 17L33 170L-60 140Z" fill="url(#ciro-ink)"/>
            <path d="M-10 -66L134 -28L123 18L-10 -5Z" fill={i ? '#2F4E8C' : accent}/>
          </g> : metal ? <g transform={`translate(-315 0) rotate(${travel * 28})`}>
            {[437, 428, 388, 358].map((r, k) => <circle key={r} r={r} fill="none"
              stroke={['url(#ciro-brass)', '#163843', 'url(#ciro-brass)', '#FEEDD0'][k]}
              strokeWidth={[18, 13, 45, 3][k]} strokeDasharray={k === 2 ? '1.7 9' : undefined}/>)}
            <g transform={`rotate(${(1 - travel) * 30 - 28}) translate(432 0)`}>
              <circle r="22" fill="url(#ciro-brass)"/>
              <circle r="15" fill="#932C1A"/>
              <circle r={7 + 5 * pulse} fill="#FFBA68" opacity={.35 + .65 * pulse}/>
              <circle cx="-5" cy="-5" r="3" fill="#FFF2C5"/>
            </g>
          </g> : <>
            {[0, 1, 2].map(j => <path key={j} d={`M-40 -590Q${265 - j * 62} 0 -40 590`}
              fill="none" stroke="url(#ciro-rim)" strokeWidth={[3, 1.5, 5][j]}
              strokeDasharray={j === 2 ? '2 19' : undefined} strokeDashoffset={travel * 230}/>)}
            {Array.from({length: 22}, (_, j) => {
              const t = ((j * .618 + travel * .67) % 1) * 2 - 1;
              return <circle key={j} cx={93 - 115 * t * t + 50 * Math.sin(j * 4)} cy={t * 390}
                r={1.7 + (j % 3) * .8} fill={j % 4 ? accent : '#fff'} opacity={(1 - t * t) * (.6 + .4 * pulse)}/>;
            })}
            <circle cx="112" cy="0" r={6 + 3 * pulse} fill="#FFFAEF"/>
            <path d="M-80 0L109 -3L112 -53L115 -3L190 0L115 3L112 53L109 3Z" fill={accent} opacity={.54 + .35 * pulse}/>
          </>}
        </g>;
      })}
    </svg>
    {children}
    {cue && <div style={{
      position: 'absolute', bottom: '20%', left: '9%', right: '12%', textAlign: 'center',
      font: `700 ${cue.text.length > 21 ? 65 : 74}px/1.13 CiroHeadline, ${family}, sans-serif`,
      textWrap: 'balance', overflowWrap: 'anywhere', color: paper ? '#16130F' : '#FFF9ED',
      rotate: paper ? (closing ? '1.4deg' : '-1.4deg') : undefined,
      translate: `0 ${12 * Math.exp(-(timeMs - cue.startMs) / 58)}px`,
    }}>
      <span style={{display: 'inline-block', padding: '.12em .28em', maxWidth: '100%', boxSizing: 'border-box',
        background: paper ? '#F3ECDD' : 'linear-gradient(100deg, #08090CEB, #08090CCC)',
        borderLeft: paper ? undefined : `7px solid ${accent}`, boxShadow: '0 8px 26px #0005'}}>
        {phrase?.length && phrase.map(w => w.text).join(' ') === cue.text
          ? phrase.map((w, i) => <span key={w.id} style={{
            color: w.startMs <= timeMs && timeMs < w.endMs
              ? paper ? accent : `color-mix(in srgb, ${accent} 76%, white)` : undefined,
          }}>{i ? ' ' : ''}{w.text}</span>) : cue.text}
      </span>
    </div>}
  </AbsoluteFill>;
}
