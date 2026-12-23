import { AbsoluteFill, Composition, registerRoot, useCurrentFrame, useVideoConfig } from 'remotion';
import Scene from '@episode';
import { Caption, Presenter, type Appearance, type ArtContext } from './Presenter';

function Film({presenter, presenterArt, dialogueSubtitles, ...props}: Record<string, unknown> & {
  presenter?: Appearance[]; presenterArt?: ArtContext;
  dialogueSubtitles?: Appearance['captions'];
}) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const timeMs = (frame * 1000) / fps;
  const scene = <Scene {...props} frame={frame} timeMs={timeMs} />;
  const subtitle = dialogueSubtitles?.find(c => c.startMs <= timeMs && timeMs < c.endMs);
  if (!presenter?.length && !subtitle) return scene;
  return (
    <>
      <AbsoluteFill style={{isolation: 'isolate'}}>{scene}</AbsoluteFill>
      {presenter && <Presenter appearances={presenter} art={presenterArt}/>}
      {subtitle && <Caption text={subtitle.text}/>}
    </>
  );
}

const Root = () => (
  <Composition
    id="Episode"
    component={Film}
    width={1080}
    height={1920}
    fps={30}
    durationInFrames={1}
    calculateMetadata={({ props }) => ({ durationInFrames: Number(props.duration) })}
  />
);
registerRoot(Root);
