import type {CSSProperties} from 'react';
import {OffthreadVideo, Sequence, staticFile, useCurrentFrame} from 'remotion';

export type Shot = {file: string; firstFrame: number; frames: number; width: number; height: number};

/** Use at the episode root. The media clock starts at zero at the first absolute frame. */
export function Shot3D({shot, style}: {shot: Shot; style?: CSSProperties}) {
  const frame = useCurrentFrame();
  if (!shot || !/^shot3d\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.mp4$/.test(shot.file)) {
    throw new Error('Falta el plano 3D preparado');
  }
  if (frame < shot.firstFrame || frame >= shot.firstFrame + shot.frames) return null;
  return (
    <Sequence from={shot.firstFrame} durationInFrames={shot.frames} layout="none">
      <OffthreadVideo muted src={staticFile(shot.file)} style={{width: '100%', height: '100%', ...style}}/>
    </Sequence>
  );
}

export default Shot3D;
