import React from 'react';
import {AbsoluteFill, useVideoConfig} from 'remotion';

// Alignment reference for the explicit Flow equipment check only.
export default function Signal({frame, duration}: {frame: number; duration: number}) {
  const {fps} = useVideoConfig();
  const progress = frame / Math.max(1, duration - 1);
  const x = 104 + progress * 872;
  return <AbsoluteFill style={{background: '#08191f', color: '#ecfaf6', fontFamily: 'sans-serif'}}>
    <div style={{position: 'absolute', left: 104, top: 640, fontSize: 35, letterSpacing: 6}}>
      CIRO · SINCRONÍA
    </div>
    <div style={{position: 'absolute', left: 100, top: 708, fontSize: 130, fontVariantNumeric: 'tabular-nums'}}>
      {(frame / fps).toFixed(2)} s
    </div>
    <svg width={1080} height={1920}>
      <path d="M104 960H976" stroke="#3d555d" strokeWidth={6}/>
      <path d={`M104 960H${x}`} stroke="#6eecc4" strokeWidth={6}/>
      {Array.from({length: 31}, (_, i) => <path key={i}
        d={`M${104 + i * 872 / 30} 986v${i % 5 ? 15 : 36}`} stroke="#80989f" strokeWidth={3}/>)}
      <circle cx={x} cy={960} r={18} fill="#6eecc4"/>
    </svg>
  </AbsoluteFill>;
}
