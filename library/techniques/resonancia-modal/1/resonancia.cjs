'use strict';
// Modos propios de una superficie excitada por un impulso breve.
function strike({seconds, modes, pitch=1, noise=.13, noiseTime=.003, attack=.00024, seed=1, rate=48000}) {
  const out=new Float32Array(Math.round(rate*seconds));
  if (!out.length || !(noiseTime>0 && attack>0)) throw RangeError('Duración o envolvente inválida');
  for (const [hz, level, decay, phase=0] of modes) {
    if (!(hz*pitch>0 && hz*pitch<rate/2 && decay>0)) throw RangeError('Modo fuera de rango');
    const step=2*Math.PI*hz*pitch/rate;
    const damp=Math.exp(-1/(decay*rate));
    let gain=level;
    for (let i=0;i<out.length;i++,gain*=damp) out[i]+=gain*Math.sin(phase+step*i);
  }
  let prev=0;
  for(let i=0;i<out.length;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const white=seed/2147483648-1, t=i/rate;
    out[i]=(out[i]+(white-.7*prev)*noise*Math.exp(-t/noiseTime))*
      (1-Math.exp(-t/attack))*Math.min(1,(out.length-1-i)/(.012*rate));
    prev=white;
  }
  return out;
}
function envelope(pcm, start, seconds, rate=48000) {
  const j=Math.min(pcm.length,Math.round((start+seconds)*rate));
  let peak=0;
  for(let i=Math.max(0,Math.round(start*rate));i<j;i++) peak=Math.max(peak,Math.abs(pcm[i]));
  return peak;
}
function stereoWav(pcm,{pan=0,echoes=[],peak=.88,rate=48000}={}){
  const taps=[[0,1,pan],...echoes];
  if(!(peak>0 && peak<=1) || !taps.every(([d,g,p])=>d>=0 && Math.abs(p)<=1 && Number.isFinite(g)))
    throw RangeError('Ganancia, panorama o retardo fuera de rango');
  const count=pcm.length+Math.round(rate*Math.max(...taps.map(t=>t[0])));
  const s=new Float32Array(count*2);
  for(const [delay,gain,pos] of taps){
    const l=gain*Math.cos((pos+1)*Math.PI/4), r=gain*Math.sin((pos+1)*Math.PI/4);
    let at=Math.round(delay*rate)*2;
    for(const v of pcm){s[at++]+=v*l; s[at++]+=v*r;}
  }
  const k=32767*peak/(envelope(s,0,count/rate,rate*2)||1);
  const out=Buffer.alloc(44+4*count);
  out.write('RIFF');out.writeUInt32LE(out.length-8,4);out.write('WAVEfmt ',8);
  out.writeUInt32LE(16,16);out.writeUInt16LE(1,20);out.writeUInt16LE(2,22);
  out.writeUInt32LE(rate,24);out.writeUInt32LE(rate*4,28);out.writeUInt16LE(4,32);
  out.writeUInt16LE(16,34);out.write('data',36);out.writeUInt32LE(4*count,40);
  for (let i=0;i<s.length;i++) out.writeInt16LE(Math.round(s[i]*k),44+2*i);
  return out;
}
module.exports={strike,envelope,stereoWav};
