/** Pixel metadata from image containers, independent of FFmpeg's image demuxer.
 * PNG: https://www.w3.org/TR/png-3/
 * WebP: https://developers.google.com/speed/webp/docs/riff_container
 * alpha reports transparency support declared by the container, not edge/matting quality.
 */
import {crc32, deflateSync, inflateSync} from 'node:zlib';

const pngSignature=Buffer.from([137,80,78,71,13,10,26,10]);
export const PAGE_METADATA_KEYWORD='sloth-pagina';
export const CUTOUT_METADATA_KEYWORD='sloth-cutout';
const invalid=message=>{throw new Error(`Invalid image header: ${message}`);};
const dimensions=(format,width,height,alpha,animated=false)=>{
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1)invalid('nonpositive dimensions');
 return {format,width,height,alpha,animated,duration:null};
};
function png(bytes){
 if(bytes.length<33||bytes.toString('ascii',12,16)!=='IHDR'||bytes.readUInt32BE(8)!==13)invalid('PNG has no IHDR');
 const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20),color=bytes[25];
 if(![0,2,3,4,6].includes(color))invalid('unknown PNG color type');
 let alpha=color===4||color===6,animated=false,ended=false;
 for(let pos=8;pos+12<=bytes.length;){
  const size=bytes.readUInt32BE(pos),type=bytes.toString('ascii',pos+4,pos+8),end=pos+12+size;
  if(end>bytes.length)invalid(`truncated PNG chunk ${type}`);
  if(type==='tRNS')alpha=true;
  if(type==='acTL')animated=true;
  pos=end;
  if(type==='IEND'){ended=true;break;}
 }
 if(!ended)invalid('PNG has no IEND');
 return dimensions('png',width,height,alpha,animated);
}
function webp(bytes){
 if(bytes.length<20)invalid('truncated WebP');
 const limit=bytes.readUInt32LE(4)+8;if(limit>bytes.length||limit<20)invalid('RIFF length');
 let extended=null,frame=null,alphaChunk=false,animated=false;
 for(let pos=12;pos+8<=limit;){
  const type=bytes.toString('ascii',pos,pos+4),size=bytes.readUInt32LE(pos+4),start=pos+8,end=start+size;
  if(end>limit)invalid(`truncated WebP chunk ${type}`);
  if(type==='VP8X'){
   if(size<10)invalid('truncated VP8X');
   const flags=bytes[start];extended={width:bytes.readUIntLE(start+4,3)+1,height:bytes.readUIntLE(start+7,3)+1,alpha:!!(flags&0x10)};animated=!!(flags&0x02);
  }else if(type==='VP8 '){
   if(size<10||(bytes[start]&1)!==0||bytes.toString('hex',start+3,start+6)!=='9d012a')invalid('VP8 has no keyframe header');
   frame={width:bytes.readUInt16LE(start+6)&0x3fff,height:bytes.readUInt16LE(start+8)&0x3fff,alpha:false};
  }else if(type==='VP8L'){
   if(size<5||bytes[start]!==0x2f)invalid('VP8L is truncated or has an invalid signature');
   const bits=bytes.readUInt32LE(start+1);if(bits>>>29)invalid('unsupported VP8L version');
   frame={width:(bits&0x3fff)+1,height:((bits>>>14)&0x3fff)+1,alpha:!!(bits&0x10000000)};
  }else if(type==='ALPH')alphaChunk=true;
  else if(type==='ANIM'||type==='ANMF')animated=true;
  pos=end+(size&1);
  if(pos>limit)invalid('truncated WebP padding');
 }
 const size=extended??frame;if(!size||!frame&&!animated)invalid('WebP has no image dimensions');
 if(extended&&frame&&!animated&&(extended.width!==frame.width||extended.height!==frame.height))invalid('WebP canvas does not match its frame');
 return dimensions('webp',size.width,size.height,!!(size.alpha||frame?.alpha||alphaChunk),animated);
}
function jpeg(bytes){
 let pos=2;
 while(pos<bytes.length){
  if(bytes[pos++]!==0xff)invalid('JPEG marker');
  while(bytes[pos]===0xff)pos++;
  if(pos>=bytes.length)invalid('truncated JPEG marker');
  const marker=bytes[pos++];
  if(marker===0xd9||marker===0xda)break;
  if(marker===0x01||marker>=0xd0&&marker<=0xd7)continue;
  if(pos+2>bytes.length)invalid('truncated JPEG segment');
  const length=bytes.readUInt16BE(pos);
  if(length<2||pos+length>bytes.length)invalid('JPEG segment length');
  if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)){
   if(length<8)invalid('truncated JPEG SOF');
   return dimensions('jpeg',bytes.readUInt16BE(pos+5),bytes.readUInt16BE(pos+3),false);
  }
  pos+=length;
 }
 invalid('JPEG has no SOF dimensions');
}
function gif(bytes){
 if(bytes.length<14)invalid('truncated GIF');
 const width=bytes.readUInt16LE(6),height=bytes.readUInt16LE(8),packed=bytes[10];
 let pos=13+((packed&0x80)?3*(1<<((packed&0x07)+1)):0),frames=0,alpha=false,animated=false;
 if(pos>bytes.length)invalid('truncated GIF global color table');
 const skipBlocks=()=>{while(pos<bytes.length){const n=bytes[pos++];if(n===0)return;pos+=n;if(pos>bytes.length)invalid('truncated GIF sub-block');}invalid('unterminated GIF sub-block');};
 while(pos<bytes.length){
  const intro=bytes[pos++];
  if(intro===0x3b)break;
  if(intro===0x21){
   if(pos>=bytes.length)invalid('truncated GIF extension');
   const label=bytes[pos++];
   if(label===0xf9&&pos+5<=bytes.length&&(bytes[pos+1]&0x01))alpha=true;
   if(label===0xff&&pos+12<=bytes.length&&bytes.toString('ascii',pos+1,pos+12)==='NETSCAPE2.0')animated=true;
   skipBlocks();
  }else if(intro===0x2c){
   if(pos+9>bytes.length)invalid('truncated GIF image descriptor');
   const localPacked=bytes[pos+8];pos+=9+((localPacked&0x80)?3*(1<<((localPacked&0x07)+1)):0);
   if(pos>=bytes.length)invalid('truncated GIF image data');
   pos++;skipBlocks();frames++;if(frames>1)animated=true;
  }else break;
 }
 if(frames<1)invalid('GIF has no image frames');
 return dimensions('gif',width,height,alpha,animated);
}
export function imageHeader(input){
 const bytes=Buffer.isBuffer(input)?input:Buffer.from(input);
 if(bytes.length>=8&&bytes.subarray(0,8).equals(pngSignature))return png(bytes);
 if(bytes.length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return webp(bytes);
 if(bytes.length>=6&&(bytes.toString('ascii',0,6)==='GIF89a'||bytes.toString('ascii',0,6)==='GIF87a'))return gif(bytes);
 if(bytes.length>=2&&bytes[0]===0xff&&bytes[1]===0xd8)return jpeg(bytes);
 return null;
}
export function svgHeader(text){
 const element=text.match(/<svg\b[^>]*>/i)?.[0];if(!element)invalid('SVG has no root element');
 const viewBox=element.match(/\bviewBox\s*=\s*["']([^"']+)["']/i)?.[1]?.trim().split(/[\s,]+/).map(Number);
 const number=name=>{const attr=element.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`,'i'))?.[1];return attr&&/^\s*[\d.]+(?:px)?\s*$/.test(attr)?Number(attr.replace('px','').trim()):null;};
 const width=number('width')??viewBox?.[2],height=number('height')??viewBox?.[3];
 if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)invalid('SVG has no valid dimensions or viewBox');
 // SVG has no raster alpha channel; it may paint an opaque canvas or leave it transparent.
 return {format:'svg',width,height,alpha:null,animated:false,duration:null};
}

function parseChunkKeyword(bytes,start,end){
 const sep=bytes.indexOf(0,start);
 if(sep<0||sep>=end)return null;
 return {keyword:bytes.toString('latin1',start,sep),next:sep+1};
}

export function writePngTextChunk(input,keyword=PAGE_METADATA_KEYWORD,payload={}){
 const bytes=Buffer.isBuffer(input)?input:Buffer.from(input);
 if(bytes.length<8||!bytes.subarray(0,8).equals(pngSignature))invalid('PNG signature');
 png(bytes);
 const keyBytes=Buffer.from(String(keyword),'latin1');
 if(!keyBytes.length||keyBytes.length>79||keyBytes.includes(0))invalid('PNG chunk keyword');
 const textBytes=Buffer.from(typeof payload==='string'?payload:JSON.stringify(payload),'utf8');
 const compressed=deflateSync(textBytes);
 // iTXt layout: keyword \0 compressionFlag(1) compressionMethod(0) languageTag \0 translatedKeyword \0 compressedText
 const chunkData=Buffer.concat([keyBytes,Buffer.from([0,1,0,0,0]),compressed]);
 const typeBytes=Buffer.from('iTXt','ascii');
 const lengthBytes=Buffer.alloc(4);lengthBytes.writeUInt32BE(chunkData.length,0);
 const crcBytes=Buffer.alloc(4);crcBytes.writeUInt32BE(crc32(Buffer.concat([typeBytes,chunkData]))>>>0,0);
 const fullChunk=Buffer.concat([lengthBytes,typeBytes,chunkData,crcBytes]);
 const parts=[bytes.subarray(0,8)];
 for(let pos=8;pos+12<=bytes.length;){
  const size=bytes.readUInt32BE(pos),type=bytes.toString('ascii',pos+4,pos+8),start=pos+8,end=start+size,chunkEnd=end+4;
  if(type==='tEXt'||type==='iTXt'){
   const parsed=parseChunkKeyword(bytes,start,end);
   if(parsed?.keyword===keyword){pos=chunkEnd;continue;}
  }
  if(type==='IEND'){
   parts.push(fullChunk,bytes.subarray(pos,chunkEnd));
   break;
  }
  parts.push(bytes.subarray(pos,chunkEnd));
  pos=chunkEnd;
 }
 return Buffer.concat(parts);
}

export function readPngTextChunk(input,keyword=PAGE_METADATA_KEYWORD){
 const bytes=Buffer.isBuffer(input)?input:Buffer.from(input);
 if(bytes.length<8||!bytes.subarray(0,8).equals(pngSignature))return null;
 const info=png(bytes);
 for(let pos=8;pos+12<=bytes.length;){
  const size=bytes.readUInt32BE(pos),type=bytes.toString('ascii',pos+4,pos+8),start=pos+8,end=start+size;
  if(type==='iTXt'){
   const kw=parseChunkKeyword(bytes,start,end);
   if(kw&&kw.keyword===keyword&&kw.next+2<=end){
    const compFlag=bytes[kw.next];
    const lang=parseChunkKeyword(bytes,kw.next+2,end);
    const trans=lang?parseChunkKeyword(bytes,lang.next,end):null;
    if(trans){
     const raw=bytes.subarray(trans.next,end);
     const text=(compFlag===1?inflateSync(raw):raw).toString('utf8');
     try{
      const parsed=JSON.parse(text);
      if(parsed&&typeof parsed==='object'&&Number.isFinite(parsed.ancho)&&Number.isFinite(parsed.alto)){
       if(parsed.ancho!==info.width||parsed.alto!==info.height)return null;
      }
      return parsed;
     }catch{return text;}
    }
   }
  }else if(type==='tEXt'){
   const kw=parseChunkKeyword(bytes,start,end);
   if(kw&&kw.keyword===keyword){
    const text=bytes.toString('latin1',kw.next,end);
    try{return JSON.parse(text);}catch{return text;}
   }
  }
  if(type==='IEND')break;
  pos=end+4;
 }
 return null;
}

const normalizeTextEquivalents=value=>String(value??'')
 .replace(/[“”„«»]/g,'"')
 .replace(/[‘’‚]/g,"'")
 .replace(/[–—−\u00ad]/g,'-')
 .replace(/\u00a0/g,' ');

const normalizeWordToken=value=>normalizeTextEquivalents(value)
 .normalize('NFD')
 .replace(/[\u0300-\u036f]/g,'')
 .toLowerCase()
 .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu,'');

function extractPageWordsAndLines(meta){
 const rawLines=Array.isArray(meta.lineas)?meta.lineas:[];
 const lineBoxes=[];
 const pageWords=[];

 // 1. Canonical VanciVideo sloth-pagina structure (pagina.mjs / ubicar.py):
 //    lineas: [{ palabras: [{ t: "word", r: [x, y, w, h], b, k }], letra: {...} }]
 if(rawLines.length&&rawLines.some(l=>l&&typeof l==='object'&&Array.isArray(l.palabras))){
  rawLines.forEach((line,lineIndex)=>{
   const lineWords=Array.isArray(line?.palabras)?line.palabras:[];
   let lx0=Infinity,ly0=Infinity,lx1=-Infinity,ly1=-Infinity;
   for(const w of lineWords){
    const raw=String(w?.t??w?.text??w?.word??'');
    const r=Array.isArray(w?.r)?w.r:null;
    const x0=Number(r?r[0]:(w?.x0??w?.x??0));
    const y0=Number(r?r[1]:(w?.y0??w?.y??0));
    const x1=Number(r?x0+Number(r[2]??0):(w?.x1??(x0+Number(w?.w??0))));
    const y1=Number(r?y0+Number(r[3]??0):(w?.y1??(y0+Number(w?.h??0))));
    if(!Number.isFinite(x0)||!Number.isFinite(y0)||!Number.isFinite(x1)||!Number.isFinite(y1))continue;
    lx0=Math.min(lx0,x0);ly0=Math.min(ly0,y0);lx1=Math.max(lx1,x1);ly1=Math.max(ly1,y1);
    pageWords.push({index:pageWords.length,raw,norm:normalizeWordToken(raw),x0,y0,x1,y1,lineIndex});
   }
   if(Number.isFinite(ly0)&&Number.isFinite(ly1)){
    lineBoxes.push({lineIndex,x0:lx0,y0:ly0,x1:lx1,y1:ly1});
   }
  });
  return {pageWords:pageWords.filter(w=>w.norm.length>0),lineBoxes};
 }

 // 2. Flat structure: palabras: [[text, x0, y0, x1, y1]] or [{t, r: [x, y, w, h]}] + optional lineas: [[x0, y0, x1, y1]]
 for(let i=0;i<rawLines.length;i++){
  const line=rawLines[i];
  const lx0=Number(Array.isArray(line)?line[0]:(line?.x0??line?.x??0));
  const ly0=Number(Array.isArray(line)?line[1]:(line?.y0??line?.y??line?.top??0));
  const lx1=Number(Array.isArray(line)?line[2]:(line?.x1??(lx0+Number(line?.w??0))));
  const ly1=Number(Array.isArray(line)?line[3]:(line?.y1??line?.bottom??(ly0+Number(line?.h??0))));
  if(Number.isFinite(ly0)&&Number.isFinite(ly1)){
   lineBoxes.push({lineIndex:i,x0:lx0,y0:ly0,x1:lx1,y1:ly1});
  }
 }
 const rawWords=Array.isArray(meta.palabras)?meta.palabras:[];
 for(const entry of rawWords){
  const raw=String(Array.isArray(entry)?entry[0]:(entry?.t??entry?.text??entry?.word??''));
  const r=!Array.isArray(entry)&&Array.isArray(entry?.r)?entry.r:null;
  const x0=Number(Array.isArray(entry)?entry[1]:(r?r[0]:(entry?.x0??entry?.x??0)));
  const y0=Number(Array.isArray(entry)?entry[2]:(r?r[1]:(entry?.y0??entry?.y??0)));
  const x1=Number(Array.isArray(entry)?entry[3]:(r?x0+Number(r[2]??0):(entry?.x1??(x0+Number(entry?.w??0)))));
  const y1=Number(Array.isArray(entry)?entry[4]:(r?y0+Number(r[3]??0):(entry?.y1??(y0+Number(entry?.h??0)))));
  if(!Number.isFinite(x0)||!Number.isFinite(y0)||!Number.isFinite(x1)||!Number.isFinite(y1))continue;
  let lineIndex=-1;
  const cy=(y0+y1)/2;
  for(const lb of lineBoxes){
   if(cy>=lb.y0&&cy<=lb.y1){lineIndex=lb.lineIndex;break;}
  }
  pageWords.push({index:pageWords.length,raw,norm:normalizeWordToken(raw),x0,y0,x1,y1,lineIndex});
 }
 const validWords=pageWords.filter(w=>w.norm.length>0);
 let syntheticIdx=lineBoxes.length;
 for(let i=0;i<validWords.length;i++){
  if(validWords[i].lineIndex!==-1)continue;
  const prev=i>0?validWords[i-1]:null;
  if(prev){
   const overlap=Math.min(prev.y1,validWords[i].y1)-Math.max(prev.y0,validWords[i].y0);
   const minH=Math.min(Math.max(1,prev.y1-prev.y0),Math.max(1,validWords[i].y1-validWords[i].y0));
   if(overlap>minH*0.35){validWords[i].lineIndex=prev.lineIndex;continue;}
  }
  validWords[i].lineIndex=syntheticIdx++;
 }
 return {pageWords:validWords,lineBoxes};
}

export function locateQuoteBoxes(input,quoteText,{paddingRatio=0.08,occurrence=1}={}){
 const meta=Buffer.isBuffer(input)||input instanceof Uint8Array?readPngTextChunk(input):input;
 const width=Number(meta?.ancho??meta?.width),height=Number(meta?.alto??meta?.height);
 if(!meta||typeof meta!=='object'||!(width>0&&height>0)){
  throw new Error('PNG capture does not contain valid sloth-pagina word geometry.');
 }
 const {pageWords,lineBoxes}=extractPageWordsAndLines(meta);
 if(!pageWords.length){
  throw new Error('PNG capture does not contain valid sloth-pagina word geometry.');
 }
 const queryWords=String(quoteText??'').trim().split(/\s+/).map(normalizeWordToken).filter(Boolean);
 if(!queryWords.length)throw new Error('Quote text contains no searchable words.');
 const matches=[];
 for(let i=0;i+queryWords.length<=pageWords.length;i++){
  let ok=true;
  for(let j=0;j<queryWords.length;j++){
   if(pageWords[i+j].norm!==queryWords[j]){ok=false;break;}
  }
  if(ok)matches.push(pageWords.slice(i,i+queryWords.length));
 }
 if(!matches.length)throw new Error(`Quote "${quoteText}" was not found in PNG word geometry.`);
 const chosen=matches[Math.min(matches.length-1,Math.max(0,(occurrence|0)-1))];
 const rx0=Math.min(...chosen.map(w=>w.x0));
 const ry0=Math.min(...chosen.map(w=>w.y0));
 const rx1=Math.max(...chosen.map(w=>w.x1));
 const ry1=Math.max(...chosen.map(w=>w.y1));
 const padX=Math.max(24,Math.round(width*paddingRatio));
 const padY=Math.max(24,Math.round(height*paddingRatio));
 const chosenLines=new Set(chosen.map(w=>w.lineIndex));
 let colX0=rx0,colX1=rx1;
 for(const lb of lineBoxes){
  if(chosenLines.has(lb.lineIndex)&&Number.isFinite(lb.x0)&&Number.isFinite(lb.x1)){
   colX0=Math.min(colX0,lb.x0);
   colX1=Math.max(colX1,lb.x1);
  }
 }
 for(const w of pageWords){
  if(chosenLines.has(w.lineIndex)){
   colX0=Math.min(colX0,w.x0);
   colX1=Math.max(colX1,w.x1);
  }
 }
 let leftNeighborMaxX1=-Infinity,rightNeighborMinX0=Infinity;
 for(const lb of lineBoxes){
  if(chosenLines.has(lb.lineIndex)||!Number.isFinite(lb.x0)||!Number.isFinite(lb.x1))continue;
  if(lb.y1<ry0-padY*1.2||lb.y0>ry1+padY*1.2)continue;
  if(lb.x1<=colX0+4)leftNeighborMaxX1=Math.max(leftNeighborMaxX1,lb.x1);
  else if(lb.x0>=colX1-4)rightNeighborMinX0=Math.min(rightNeighborMinX0,lb.x0);
 }
 for(const lb of lineBoxes){
  if(chosenLines.has(lb.lineIndex)||!Number.isFinite(lb.x0)||!Number.isFinite(lb.x1))continue;
  const spanW=lb.x1-lb.x0;
  const nearVertically=lb.y1>=ry0-padY*1.5&&lb.y0<=ry1+padY*1.5;
  const overlapW=Math.min(lb.x1,colX1)-Math.max(lb.x0,colX0);
  const minW=Math.max(1,Math.min(spanW,colX1-colX0));
  const respectsNeighbors=lb.x0>leftNeighborMaxX1+2&&lb.x1<rightNeighborMinX0-2;
  if(nearVertically&&overlapW>=minW*0.35&&respectsNeighbors&&spanW<=width*0.92){
   colX0=Math.min(colX0,lb.x0);
   colX1=Math.max(colX1,lb.x1);
  }
 }
 let cx0=Math.max(0,colX0-padX),cy0=Math.max(0,ry0-padY),cx1=Math.min(width,colX1+padX),cy1=Math.min(height,ry1+padY);
 if(Number.isFinite(leftNeighborMaxX1)&&leftNeighborMaxX1<colX0){
  cx0=Math.max(cx0,Math.floor((leftNeighborMaxX1+colX0)/2));
 }
 if(Number.isFinite(rightNeighborMinX0)&&rightNeighborMinX0>colX1){
  cx1=Math.min(cx1,Math.ceil((colX1+rightNeighborMinX0)/2));
 }
 for(const lb of lineBoxes){
  if(chosenLines.has(lb.lineIndex))continue;
  if(lb.x1<=cx0||lb.x0>=cx1)continue;
  const ly0=lb.y0,ly1=lb.y1;
  if(ly0<cy0&&ly1>cy0&&ly1<=ry0+2)cy0=ly1;
  if(ly0<cy1&&ly1>cy1&&ly0>=ry1-2)cy1=ly0;
 }
 if(cy1<=cy0){cy0=Math.max(0,ry0-4);cy1=Math.min(height,ry1+4);}
 if(cx1<=cx0){cx0=Math.max(0,colX0-4);cx1=Math.min(width,colX1+4);}
 const clamp01=v=>Math.round(Math.max(0,Math.min(1,v))*10000)/10000;
 const lineGroups=[];
 for(const w of chosen){
  const last=lineGroups[lineGroups.length-1];
  if(!last||last.lineIndex!==w.lineIndex){
   lineGroups.push({lineIndex:w.lineIndex,x0:w.x0,y0:w.y0,x1:w.x1,y1:w.y1});
  }else{
   last.x0=Math.min(last.x0,w.x0);
   last.y0=Math.min(last.y0,w.y0);
   last.x1=Math.max(last.x1,w.x1);
   last.y1=Math.max(last.y1,w.y1);
  }
 }
 return {
  sourceWidth:width,
  sourceHeight:height,
  matchedText:chosen.map(w=>w.raw).join(' '),
  crop:{
   x:clamp01(cx0/width),
   y:clamp01(cy0/height),
   w:clamp01(Math.max(1,cx1-cx0)/width),
   h:clamp01(Math.max(1,cy1-cy0)/height),
  },
  // Normalized in [0..1] of the full source image as required by ParallaxCapture and input-contracts.mjs
  highlightRects:lineGroups.map(g=>({
   x:clamp01(g.x0/width),
   y:clamp01(g.y0/height),
   w:clamp01(Math.max(1,g.x1-g.x0)/width),
   h:clamp01(Math.max(1,g.y1-g.y0)/height),
  })),
 };
}

export function verifyQuoteAndNumbersInSource(quoteText,sourceText,{claimText=''}={}){
 const normSpace=s=>normalizeTextEquivalents(s).replace(/-\s*\n\s*/g,'').replace(/\s+/g,' ').trim().toLowerCase();
 const cleanSource=normSpace(sourceText);
 const cleanQuote=normSpace(quoteText);
 const digitsOnlySource=cleanSource.replace(/(\d)[.,](?=\d{3}\b)/g,'$1');
 const digitsOnlyQuote=cleanQuote.replace(/(\d)[.,](?=\d{3}\b)/g,'$1');
 const quoteFound=Boolean(cleanQuote)&&(cleanSource.includes(cleanQuote)||digitsOnlySource.includes(digitsOnlyQuote));
 const rawNumbers=[...`${quoteText??''} ${claimText??''}`.matchAll(/\d+(?:[.,]\d+)*/g)].map(m=>m[0]);
 const uniqueNumbers=[...new Set(rawNumbers)];
 const missingNumbers=uniqueNumbers.filter(num=>{
  const normNum=num.replace(/(\d)[.,](?=\d{3}\b)/g,'$1');
  return !cleanSource.includes(num.toLowerCase())&&!digitsOnlySource.includes(normNum);
 });
 return {
  valid:quoteFound&&missingNumbers.length===0,
  quoteFound,
  numbers:uniqueNumbers,
  missingNumbers,
 };
}

export function extractAssetMetadataFromBytes(input,{file=undefined,format=undefined}={}){
 const bytes=Buffer.isBuffer(input)?input:Buffer.from(input);
 const extFormat=typeof format==='string'?format.toLowerCase():undefined;
 if(extFormat==='svg'){
  const text=bytes.toString('utf8');
  const svg=svgHeader(text);
  const rootTag=text.match(/<svg\b[^>]*>/i)?.[0]??'';
  const darkAttr=rootTag.match(/\bdata-has-dark-ink\s*=\s*["'](true|false)["']/i)?.[1];
  const numAttr=name=>{const m=rootTag.match(new RegExp(`\\b${name}\\s*=\\s*["']([-0-9.]+)["']`,'i'))?.[1];const n=m!==undefined?Number(m):NaN;return Number.isFinite(n)?n:undefined;};
  const p10Luma=numAttr('data-p10-luma'),meanLuma=numAttr('data-mean-luma'),p90Luma=numAttr('data-p90-luma');
  return {
   ...(file?{file}:{}),
   format:'svg',
   width:svg.width,
   height:svg.height,
   ...(darkAttr!==undefined?{hasDarkInk:darkAttr==='true'}:{}),
   ...(p10Luma!==undefined?{p10Luma}:{}),
   ...(meanLuma!==undefined?{meanLuma}:{}),
   ...(p90Luma!==undefined?{p90Luma}:{}),
  };
 }
 const hdr=imageHeader(bytes);
 if(!hdr)return null;
 const meta={...(file?{file}:{}),format:hdr.format,width:hdr.width,height:hdr.height};
 if(hdr.format==='png'){
  const pageMeta=readPngTextChunk(bytes,PAGE_METADATA_KEYWORD);
  if(pageMeta&&typeof pageMeta==='object'){
   if(pageMeta.crop)meta.crop=pageMeta.crop;
   if(Array.isArray(pageMeta.highlightRects))meta.highlightRects=pageMeta.highlightRects;
   if(Array.isArray(pageMeta.quoteBoxes))meta.quoteBoxes=pageMeta.quoteBoxes;
   if(Array.isArray(pageMeta.lineas))meta.lineas=pageMeta.lineas;
   if(typeof pageMeta.title==='string'&&pageMeta.title)meta.title=pageMeta.title;
   if(typeof pageMeta.sourceUrl==='string'&&pageMeta.sourceUrl)meta.sourceUrl=pageMeta.sourceUrl;
   if(Number.isFinite(pageMeta.deviceScaleFactor))meta.deviceScaleFactor=pageMeta.deviceScaleFactor;
  }
  const cutoutMeta=readPngTextChunk(bytes,CUTOUT_METADATA_KEYWORD);
  if(cutoutMeta&&typeof cutoutMeta==='object'){
   if(cutoutMeta.clippedEdges&&typeof cutoutMeta.clippedEdges==='object')meta.clippedEdges=cutoutMeta.clippedEdges;
   if(cutoutMeta.faceBox&&typeof cutoutMeta.faceBox==='object')meta.faceBox=cutoutMeta.faceBox;
   if(cutoutMeta.personBox&&typeof cutoutMeta.personBox==='object')meta.personBox=cutoutMeta.personBox;
  }
 }
 return meta;
}
