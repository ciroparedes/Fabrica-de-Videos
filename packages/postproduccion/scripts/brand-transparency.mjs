import path from 'node:path';
import {readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {run,python} from './runtime.mjs';
import {rasterizeStaticSvg} from './svg-safety.mjs';
import {CUTOUT_METADATA_KEYWORD, writePngTextChunk} from './image-header.mjs';

const inspected=new Map();
/** A declaration cannot claim transparency on the strength of a container header. */
export function validateBrandDeclaration(resource){
 if(resource?.representation!=='brand')return false;
 if(!['png','svg','webp'].includes(resource.format))throw new Error(`Brand ${resource.id}: use a transparent SVG, PNG or WebP with genuine alpha; opaque backgrounds are not allowed.`);
 return true;
}

/** Decode the pixels that will be composited. Equivalent SVG shapes receive the same test. */
export async function inspectBrandAsset(file,resource){
 if(!validateBrandDeclaration(resource))return null;
 const bytes=await readFile(file),sha256=createHash('sha256').update(bytes).digest('hex'),key=resource.format+':'+sha256;
 if(inspected.has(key))return inspected.get(key);
 let pixels;
 if(['png','webp'].includes(resource.format)){
  const script=`import json,sys
import numpy as np
from PIL import Image
im=Image.open(sys.argv[1]).convert('RGBA')
arr=np.array(im,dtype=np.uint8)
h,w=arr.shape[:2]
alpha=arr[:,:,3]
lo,hi=int(alpha.min()),int(alpha.max())
edge_max=int(max(alpha[0,:].max(),alpha[-1,:].max(),alpha[:,0].max(),alpha[:,-1].max()))
corners_max=int(max(alpha[0,0],alpha[0,w-1],alpha[h-1,0],alpha[h-1,w-1]))
vis=alpha>=64
if np.any(vis):
 rgb=arr[:,:,:3][vis].astype(np.float32)/255.0
 luma=np.sort(0.2126*rgb[:,0]+0.7152*rgb[:,1]+0.0722*rgb[:,2])
 n=len(luma)
 p10=round(float(luma[min(n-1,int((n-1)*0.10))]),4)
 p90=round(float(luma[min(n-1,int((n-1)*0.90))]),4)
 mean_l=round(float(luma.mean()),4)
 has_dark=bool(p10<0.16 or mean_l<0.22)
else:
 p10,mean_l,p90,has_dark=0.0,0.0,0.0,False
print(json.dumps({'width':w,'height':h,'alphaMin':lo,'alphaMax':hi,'perimeterMax':edge_max,'cornersMax':corners_max,'nonTransparent':hi>0,'p10Luma':p10,'meanLuma':mean_l,'p90Luma':p90,'hasDarkInk':has_dark}))`;
  pixels=JSON.parse(await run(python,['-B','-c',script,file],{capture:true}));
 }else{
    const canvas=await rasterizeStaticSvg(file);
    const {width,height}=canvas,ctx=canvas.getContext('2d');
    const data=ctx.getImageData(0,0,width,height).data;let alphaMin=255,alphaMax=0,perimeterMax=0,cornersMax=0;
    const lumas=new Float32Array(width*height);let visCount=0,lumaSum=0;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
     const idx=(y*width+x)*4,a=data[idx+3];
     if(a<alphaMin)alphaMin=a;
     if(a>alphaMax)alphaMax=a;
     if(x===0||y===0||x===width-1||y===height-1){
      if(a>perimeterMax)perimeterMax=a;
      if((x===0||x===width-1)&&(y===0||y===height-1)&&a>cornersMax)cornersMax=a;
     }
     if(a>=64){
      const luma=(0.2126*data[idx]+0.7152*data[idx+1]+0.0722*data[idx+2])/255;
      lumas[visCount++]=luma;
      lumaSum+=luma;
     }
    }
    let p10Luma=0,meanLuma=0,p90Luma=0,hasDarkInk=false;
    if(visCount>0){
     const sorted=lumas.subarray(0,visCount);sorted.sort();
     p10Luma=Number(sorted[Math.min(visCount-1,Math.floor((visCount-1)*0.10))].toFixed(4));
     p90Luma=Number(sorted[Math.min(visCount-1,Math.floor((visCount-1)*0.90))].toFixed(4));
     meanLuma=Number((lumaSum/visCount).toFixed(4));
     hasDarkInk=p10Luma<0.16||meanLuma<0.22;
    }
    pixels={width,height,alphaMin,alphaMax,perimeterMax,cornersMax,nonTransparent:alphaMax>0,p10Luma,meanLuma,p90Luma,hasDarkInk};
 }
 if(!pixels.nonTransparent||pixels.alphaMin!==0||(pixels.cornersMax??pixels.perimeterMax)!==0)throw new Error(`Brand ${resource.id}: opaque background or perimeter; the artwork must remain visible with transparent background/corners. Remove the background before importing it.`);
 const result={version:1,sha256,format:resource.format,perimeterTransparent:pixels.perimeterMax===0,...pixels};
 if(inspected.size>=128)inspected.clear();inspected.set(key,result);return result;
}

/** Clean residual perimeter alpha (<24 -> 0), crop to tight alpha bbox, optionally apply
 * a tonal grade, 2D clipped-shoulder cosine ramp (`mode: 'person'`), or die-cut sticker border,
 * and guarantee a >=2px transparent border. */
export async function prepareTransparentCutout(
 inputFile,
 outputFile,
 {paddingPx=4,stickerBorderPx=0,toneGrade=null,mode='generic',clippedEdges=null,faceBox=null,personBox=null}={}
){
 const pad=Math.max(2,Math.round(Number(paddingPx)||4));
 const border=Math.max(0,Math.round(Number(stickerBorderPx)||0));
 const script=`import json,sys
import numpy as np
from PIL import Image, ImageFilter

cfg = json.loads(sys.argv[1])
im = Image.open(cfg['input']).convert('RGBA')
arr = np.array(im, dtype=np.uint8)
orig_h, orig_w = arr.shape[:2]
alpha = arr[:, :, 3]

passed_clip = cfg.get('clippedEdges') or {}
detected_clip = {
    'left': bool(passed_clip.get('left')) or bool(orig_h > 0 and float(np.mean(alpha[:, 0] >= 24)) > 0.06),
    'right': bool(passed_clip.get('right')) or bool(orig_h > 0 and float(np.mean(alpha[:, -1] >= 24)) > 0.06),
    'top': bool(passed_clip.get('top')) or bool(orig_w > 0 and float(np.mean(alpha[0, :] >= 24)) > 0.06),
    'bottom': bool(passed_clip.get('bottom')) or bool(orig_w > 0 and float(np.mean(alpha[-1, :] >= 24)) > 0.06),
}

alpha = np.where(alpha < 24, 0, alpha).astype(np.uint8)
arr[:, :, 3] = alpha
ys, xs = np.nonzero(alpha > 0)
if len(xs) == 0 or len(ys) == 0:
    raise ValueError('Cutout contains no visible pixels after alpha threshold.')
x0, x1 = int(xs.min()), int(xs.max()) + 1
y0, y1 = int(ys.min()), int(ys.max()) + 1
arr = arr[y0:y1, x0:x1]
ch, cw = arr.shape[:2]

if cfg.get('mode') == 'person' and cw >= 16 and ch >= 16 and (detected_clip['left'] or detected_clip['right']):
    face = cfg.get('faceBox')
    if isinstance(face, dict) and all(isinstance(face.get(k), (int, float)) for k in ('x', 'y', 'w', 'h')):
        face_bot_orig = (float(face['y']) + float(face['h'])) * orig_h
        shoulder_y0 = int(np.clip(round(face_bot_orig - y0), 0, ch))
    else:
        shoulder_y0 = int(round(ch * 0.34))
    v_band = max(12, min(48, int(round(ch * 0.12))))
    y_start = max(0, shoulder_y0 - v_band // 2)
    ys_grid = np.arange(ch, dtype=np.float32)
    vy = 0.5 - 0.5 * np.cos(np.pi * np.clip((ys_grid - float(y_start)) / float(max(1, v_band)), 0.0, 1.0))
    ramp_w = min(36, max(8, cw // 4))
    mult = np.ones((ch, cw), dtype=np.float32)
    ramp_idx = np.arange(ramp_w, dtype=np.float32)
    hx = 0.5 - 0.5 * np.cos(np.pi * (ramp_idx + 0.5) / float(ramp_w))
    if detected_clip['left']:
        mult[:, :ramp_w] *= (1.0 - vy[:, None] * (1.0 - hx[None, :]))
    if detected_clip['right']:
        mult[:, cw - ramp_w:] *= (1.0 - vy[:, None] * (1.0 - hx[::-1][None, :]))
    faded_alpha = np.round(arr[:, :, 3].astype(np.float32) * mult).astype(np.uint8)
    arr[:, :, 3] = np.where(faded_alpha < 8, 0, faded_alpha)

tone = cfg.get('toneGrade')
if tone in ('natural', 'mono', 'teal', 'warm', 'deep'):
    rgb = arr[:, :, :3].astype(np.float32) / 255.0
    luma = 0.2126 * rgb[:, :, 0] + 0.7152 * rgb[:, :, 1] + 0.0722 * rgb[:, :, 2]
    p5, p95 = np.percentile(luma[arr[:, :, 3] > 24], [5, 95]) if np.any(arr[:, :, 3] > 24) else (0.0, 1.0)
    span = max(0.15, float(p95 - p5))
    norm_luma = np.clip((luma - p5) / span, 0.0, 1.0)
    if tone == 'mono':
        rgb = np.stack([norm_luma, norm_luma, norm_luma], axis=-1)
    elif tone == 'teal':
        tint = np.stack([norm_luma * 0.72, norm_luma * 0.95, np.clip(norm_luma * 1.08 + 0.05, 0, 1)], axis=-1)
        rgb = 0.55 * rgb + 0.45 * tint
    elif tone == 'warm':
        tint = np.stack([np.clip(norm_luma * 1.08 + 0.04, 0, 1), norm_luma * 0.92, norm_luma * 0.75], axis=-1)
        rgb = 0.55 * rgb + 0.45 * tint
    elif tone == 'deep':
        rgb = np.clip((rgb - 0.5) * 1.18 + 0.46, 0.0, 1.0)
    else:
        rgb = np.clip((rgb - p5) / span, 0.0, 1.0)
    arr[:, :, :3] = np.round(np.clip(rgb, 0.0, 1.0) * 255.0).astype(np.uint8)

cropped = Image.fromarray(arr, mode='RGBA')
pad = int(cfg['pad'])
border = int(cfg['border'])
margin = pad + border
out_w = cropped.width + margin * 2
out_h = cropped.height + margin * 2
canvas = Image.new('RGBA', (out_w, out_h), (0, 0, 0, 0))
canvas.paste(cropped, (margin, margin))

if border > 0:
    a = canvas.getchannel('A')
    k = border * 2 + 1
    dilated = a.filter(ImageFilter.MaxFilter(k)).filter(ImageFilter.GaussianBlur(radius=1.0))
    da = np.array(dilated, dtype=np.uint8)
    da = np.where(da < 32, 0, 255).astype(np.uint8)
    da[:pad, :] = 0; da[-pad:, :] = 0; da[:, :pad] = 0; da[:, -pad:] = 0
    sticker = Image.new('RGBA', (out_w, out_h), (255, 255, 255, 0))
    sticker.putalpha(Image.fromarray(da, mode='L'))
    canvas = Image.alpha_composite(sticker, canvas)

out_arr = np.array(canvas, dtype=np.uint8)
out_arr[:pad, :, 3] = 0
out_arr[-pad:, :, 3] = 0
out_arr[:, :pad, 3] = 0
out_arr[:, -pad:, 3] = 0
final_img = Image.fromarray(out_arr, mode='RGBA')
final_img.save(cfg['output'])

def reproject_box(box):
    if not isinstance(box, dict) or not all(isinstance(box.get(k), (int, float)) for k in ('x', 'y', 'w', 'h')):
        return None
    bx0 = float(box['x']) * orig_w - x0 + margin
    by0 = float(box['y']) * orig_h - y0 + margin
    bx1 = (float(box['x']) + float(box['w'])) * orig_w - x0 + margin
    by1 = (float(box['y']) + float(box['h'])) * orig_h - y0 + margin
    cx0 = float(np.clip(bx0, 0.0, float(out_w - 1)))
    cy0 = float(np.clip(by0, 0.0, float(out_h - 1)))
    cx1 = float(np.clip(bx1, cx0 + 1.0, float(out_w)))
    cy1 = float(np.clip(by1, cy0 + 1.0, float(out_h)))
    return {
        'x': round(cx0 / float(out_w), 4),
        'y': round(cy0 / float(out_h), 4),
        'w': round(max(1e-4, (cx1 - cx0) / float(out_w)), 4),
        'h': round(max(1e-4, (cy1 - cy0) / float(out_h)), 4),
    }

reprojected_face = reproject_box(cfg.get('faceBox'))
reprojected_person = reproject_box(cfg.get('personBox'))
print(json.dumps({
    'width': final_img.width,
    'height': final_img.height,
    'paddingPx': pad,
    'stickerBorderPx': border,
    'clippedEdges': detected_clip,
    'faceBox': reprojected_face,
    'personBox': reprojected_person,
}))`;
 const meta=JSON.parse(await run(python,['-B','-c',script,JSON.stringify({input:inputFile,output:outputFile,pad,border,toneGrade,mode,clippedEdges,faceBox,personBox})],{capture:true}));
 const ext=path.extname(outputFile).slice(1).toLowerCase()||'png';
 if(ext==='png'&&(mode==='person'||clippedEdges||faceBox||personBox)){
  const rawBytes=await readFile(outputFile);
  const tagged=writePngTextChunk(rawBytes,CUTOUT_METADATA_KEYWORD,{
   version:1,
   clippedEdges:meta.clippedEdges,
   faceBox:meta.faceBox??null,
   personBox:meta.personBox??null,
  });
  await writeFile(outputFile,tagged);
 }
 const verified=await inspectBrandAsset(outputFile,{id:path.basename(outputFile),representation:'brand',format:ext==='webp'?'webp':'png'});
 return {...verified,...meta};
}
