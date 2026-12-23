import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {root,python,run} from './runtime.mjs';
export async function inspectSvg(file){
 return JSON.parse(await run(python,['-B',path.join(root,'scripts/inspect-svg.py'),file],{capture:true}));
}

// Only decode checked local bytes. Passing a URL to loadImage would allow network access.
export async function rasterizeStaticSvg(file, {enlarge = false} = {}) {
  await inspectSvg(file);
  const {createCanvas, loadImage} = await import('@napi-rs/canvas');
  const image = await loadImage(await readFile(file));
  const longest = Math.max(image.naturalWidth, image.naturalHeight);
  const scale = enlarge ? Math.min(4, Math.max(1, 1024 / longest), 4096 / longest) : Math.min(1, 2048 / longest);
  const width = Math.max(2, Math.ceil(image.naturalWidth * scale));
  const height = Math.max(2, Math.ceil(image.naturalHeight * scale));
  const canvas = createCanvas(width, height);
  canvas.getContext('2d').drawImage(image, 0, 0, width, height);
  return canvas;
}
