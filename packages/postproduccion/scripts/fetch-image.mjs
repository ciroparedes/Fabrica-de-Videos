import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {run, python} from './runtime.mjs';
import {inspectImageSubjects, pickSubjectBoxes} from './image-vision.mjs';
import {inspectSvg, rasterizeStaticSvg} from './svg-safety.mjs';

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept': 'image/svg+xml,image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8,*/*;q=0.5',
};

function isLikelySvgBuffer(buffer) {
  const head = buffer.subarray(0, 4096).toString('utf8').toLowerCase();
  return head.includes('<svg') && !head.includes('<html') && !head.includes('<body');
}

function looksLikeHtmlOrJson(buffer) {
  if (isLikelySvgBuffer(buffer)) return false;
  const head = buffer.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  return (
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    (head.startsWith('<!doctype') && !head.includes('svg')) ||
    (head.startsWith('<?xml') && !head.includes('<svg')) ||
    head.startsWith('{')
  );
}

export async function sanitizeSvgFile(inputFile, outFile, {padViewBoxRatio = 0, overrideFill = null} = {}) {
  const script = `import json, re, sys, xml.etree.ElementTree as ET

in_file, out_file = sys.argv[1], sys.argv[2]
pad_ratio = float(sys.argv[3])
override_fill = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] else None
raw = open(in_file, encoding='utf-8', errors='replace').read()
if re.search(r'<!ENTITY', raw, re.I):
    raise ValueError('SVG with XML entities is not allowed.')

# Strip harmless XML/DOCTYPE prologues exported by vector editors so static SVG inspection succeeds
cleaned = re.sub(r'^\\s*<\\?xml[^>]*\\?>\\s*', '', raw, flags=re.I)
cleaned = re.sub(r'<!DOCTYPE\\s+svg[^>]*>\\s*', '', cleaned, count=1, flags=re.I | re.S)
cleaned = re.sub(r'<\\?xml-stylesheet[^>]*\\?>\\s*', '', cleaned, flags=re.I)

ET.register_namespace('', 'http://www.w3.org/2000/svg')
ET.register_namespace('xlink', 'http://www.w3.org/1999/xlink')
root = ET.fromstring(cleaned)
if root.tag.split('}')[-1].lower() != 'svg':
    raise ValueError('Root element is not <svg>.')

BLOCKED_TAGS = {'script', 'foreignobject', 'iframe', 'animate', 'animatemotion', 'animatetransform', 'set', 'metadata'}
COLOR_ATTRS = {'fill', 'stroke', 'stop-color', 'color', 'flood-color'}
SHAPE_TAGS = {'path', 'circle', 'rect', 'polygon', 'polyline', 'ellipse', 'text', 'tspan', 'use'}
current_color_fill = override_fill if override_fill else '#0F172A'

def normalize_css_colors(css_text):
    if not css_text:
        return css_text
    out = re.sub(r'\\bcurrentColor\\b', current_color_fill, css_text, flags=re.I)
    if override_fill:
        def _repl_fill(m):
            val = m.group(1).strip()
            if val.lower() in ('none', 'transparent'):
                return m.group(0)
            return f'fill:{override_fill}'
        def _repl_stroke(m):
            val = m.group(1).strip()
            if val.lower() in ('none', 'transparent'):
                return m.group(0)
            return f'stroke:{override_fill}'
        def _repl_stop_color(m):
            val = m.group(1).strip()
            if val.lower() in ('none', 'transparent'):
                return m.group(0)
            return f'stop-color:{override_fill}'
        out = re.sub(r'(?<![-\\w])fill\\s*:\\s*([^;!}]+)', _repl_fill, out, flags=re.I)
        out = re.sub(r'(?<![-\\w])stroke\\s*:\\s*([^;!}]+)', _repl_stroke, out, flags=re.I)
        out = re.sub(r'(?<![-\\w])stop-color\\s*:\\s*([^;!}]+)', _repl_stop_color, out, flags=re.I)
    return out

def sanitize_attrs(elem):
    for k in list(elem.attrib.keys()):
        kl = k.split('}')[-1].lower()
        v = elem.attrib[k]
        if kl.startswith('on') or ('sodipodi' in k or 'inkscape' in k):
            del elem.attrib[k]
        elif kl == 'href' and not v.strip().startswith('#'):
            del elem.attrib[k]
        elif kl in COLOR_ATTRS and v.strip().lower() == 'currentcolor':
            elem.set(k, current_color_fill)
        elif kl == 'style':
            elem.set(k, normalize_css_colors(v))

def prune(parent):
    for child in list(parent):
        local = child.tag.split('}')[-1].lower()
        ns = child.tag.split('}')[0].lstrip('{') if '}' in child.tag else ''
        if local in BLOCKED_TAGS or 'sodipodi' in ns or 'inkscape' in ns:
            parent.remove(child)
            continue
        sanitize_attrs(child)
        if local == 'style' and child.text:
            child.text = normalize_css_colors(child.text)
        if override_fill:
            if child.attrib.get('fill', '').strip().lower() not in ('', 'none', 'transparent'):
                child.set('fill', override_fill)
            if child.attrib.get('stroke', '').strip().lower() not in ('', 'none', 'transparent'):
                child.set('stroke', override_fill)
            if local == 'stop' and 'stop-color' in child.attrib:
                child.set('stop-color', override_fill)
        prune(child)

sanitize_attrs(root)
if override_fill:
    root_fill = root.attrib.get('fill', '').strip().lower()
    root_style_fill_none = bool(re.search(r'(?<![-\\w])fill\\s*:\\s*(none|transparent)\\b', root.attrib.get('style', ''), flags=re.I))
    if root_fill not in ('none', 'transparent') and not root_style_fill_none:
        root.set('fill', override_fill)
    if root.attrib.get('stroke', '').strip().lower() not in ('', 'none', 'transparent'):
        root.set('stroke', override_fill)
prune(root)

def parse_num(val):
    if not val:
        return 0.0
    m = re.match(r'^\\s*([0-9]+(?:\\.[0-9]+)?)', str(val))
    return float(m.group(1)) if m else 0.0

vb = root.attrib.get('viewBox') or root.attrib.get('viewbox')
w = parse_num(root.attrib.get('width'))
h = parse_num(root.attrib.get('height'))
vx, vy, vw, vh = 0.0, 0.0, 0.0, 0.0
if vb:
    parts = [float(x) for x in re.split(r'[\\s,]+', vb.strip()) if x]
    if len(parts) == 4 and parts[2] > 0 and parts[3] > 0:
        vx, vy, vw, vh = parts
        w = w or vw
        h = h or vh
if vw <= 0 or vh <= 0:
    vw = w if w > 0 else 512.0
    vh = h if h > 0 else 512.0
    vx, vy = 0.0, 0.0

if pad_ratio > 0:
    px = vw * pad_ratio
    py = vh * pad_ratio
    vx -= px
    vy -= py
    vw += px * 2.0
    vh += py * 2.0
    if w <= 64 and h <= 64:
        scale = 512.0 / max(vw, vh)
        w = vw * scale
        h = vh * scale
root.set('viewBox', f'{vx:g} {vy:g} {vw:g} {vh:g}')

w = int(round(w)) if w > 0 else 512
h = int(round(h)) if h > 0 else 512
root.set('width', str(w))
root.set('height', str(h))
if 'class' in root.attrib:
    del root.attrib['class']

serialized = ET.tostring(root, encoding='unicode')
if 'xmlns=' not in serialized[:220]:
    serialized = serialized.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"', 1)
open(out_file, 'w', encoding='utf-8').write(serialized + '\\n')
print(json.dumps({'width': w, 'height': h, 'format': 'svg', 'animated': False, 'hasAlpha': True}))
`;
  const meta = JSON.parse(
    await run(python, ['-B', '-c', script, inputFile, outFile, String(padViewBoxRatio || 0), overrideFill ?? ''], {
      capture: true,
    }),
  );
  await inspectSvg(outFile);
  return meta;
}

async function normalizeImageFile(inputFile, outFile) {
  const script = `import json, shutil, sys
from PIL import Image, ImageOps

cfg = json.loads(sys.argv[1])
in_file, out_file, target_ext = cfg['input'], cfg['output'], cfg['ext']

with Image.open(in_file) as raw:
    is_animated = getattr(raw, 'is_animated', False) and getattr(raw, 'n_frames', 1) > 1
    if is_animated and target_ext == 'gif':
        shutil.copyfile(in_file, out_file)
        print(json.dumps({'width': raw.width, 'height': raw.height, 'format': 'gif', 'animated': True, 'hasAlpha': raw.mode in ('RGBA', 'LA', 'PA')}))
    else:
        im = ImageOps.exif_transpose(raw)
        has_alpha = 'A' in im.getbands()
        if target_ext in ('jpg', 'jpeg'):
            im = im.convert('RGB')
            im.save(out_file, format='JPEG', quality=94, optimize=True)
            fmt = 'jpg'
        elif target_ext == 'webp':
            im = im.convert('RGBA' if has_alpha else 'RGB')
            im.save(out_file, format='WEBP', quality=92, method=4)
            fmt = 'webp'
        else:
            im = im.convert('RGBA' if has_alpha else 'RGB')
            im.save(out_file, format='PNG', optimize=True)
            fmt = 'png'
        print(json.dumps({'width': im.width, 'height': im.height, 'format': fmt, 'animated': False, 'hasAlpha': has_alpha}))`;
  const ext = path.extname(outFile).slice(1).toLowerCase() || 'png';
  return JSON.parse(await run(python, ['-B', '-c', script, JSON.stringify({input: inputFile, output: outFile, ext})], {capture: true}));
}

/**
 * Download a public web image (or copy/normalize a local image), validate real pixel payload,
 * fix EXIF orientation, and extract Vision face/person bounding boxes for smart framing.
 */
export async function fetchPublicImage({url, file, outFile, target = 'largest', timeoutMs = 15000} = {}) {
  if (Boolean(url) === Boolean(file)) {
    throw new Error('Provide exactly one of url or file.');
  }
  if (!outFile || typeof outFile !== 'string') {
    throw new Error('Provide outFile for the fetched image.');
  }
  const dest = path.resolve(outFile);
  await mkdir(path.dirname(dest), {recursive: true});

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'fetch-image-'));
  try {
    let sourcePath;
    if (file) {
      sourcePath = path.resolve(file);
      if (!existsSync(sourcePath)) throw new Error(`Image file does not exist: ${sourcePath}`);
    } else {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error(`Invalid image URL: ${url}`);
      }
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw new Error(`Unsupported URL protocol for fetch-image: ${parsed.protocol}`);
      }
      const isWikimedia = /(?:^|\.)wikimedia\.org$/i.test(parsed.hostname) || /(?:^|\.)wikipedia\.org$/i.test(parsed.hostname);
      const reqHeaders = isWikimedia
        ? {
            ...DEFAULT_HEADERS,
            'User-Agent': 'FabricaDeVideos/1.0 (https://localhost/fabrica-de-videos; local-media-pipeline) NodeFetch/1.0',
          }
        : DEFAULT_HEADERS;
      let response;
      for (let attempt = 0; attempt < 3; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          response = await fetch(url, {headers: reqHeaders, redirect: 'follow', signal: controller.signal});
        } finally {
          clearTimeout(timer);
        }
        if (response.status !== 429 || attempt === 2) break;
        await new Promise(r => setTimeout(r, 900 * (attempt + 1)));
      }
      if (!response.ok) {
        throw new Error(`Failed to fetch image (${response.status} ${response.statusText}): ${url}`);
      }
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        throw new Error(`URL returned an HTML page instead of an image (${contentType}): ${url}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length < 32 || looksLikeHtmlOrJson(bytes)) {
        throw new Error(`Downloaded payload from ${url} is not a valid raster image.`);
      }
      sourcePath = path.join(tempDir, 'downloaded');
      await writeFile(sourcePath, bytes);
    }

    const rawBytes = await readFile(sourcePath);
    const inputIsSvg = isLikelySvgBuffer(rawBytes) || /\.svg$/i.test(sourcePath);
    const targetExt = path.extname(dest).slice(1).toLowerCase() || 'png';

    if (inputIsSvg && targetExt === 'svg') {
      const media = await sanitizeSvgFile(sourcePath, dest);
      return {
        file: dest,
        ...(url ? {sourceUrl: url} : {}),
        origin: url ? 'public-web' : 'user-provided',
        ...media,
        faceBox: null,
        personBox: null,
        facesCount: 0,
      };
    }

    let rasterSourcePath = sourcePath;
    if (inputIsSvg) {
      const cleanSvgPath = path.join(tempDir, 'sanitized.svg');
      await sanitizeSvgFile(sourcePath, cleanSvgPath);
      rasterSourcePath = path.join(tempDir, 'rasterized.png');
      const canvas = await rasterizeStaticSvg(cleanSvgPath, {enlarge: true});
      await writeFile(rasterSourcePath, await canvas.encode('png'));
    }

    const media = await normalizeImageFile(rasterSourcePath, dest);
    const vision = await inspectImageSubjects(dest);
    const picked = pickSubjectBoxes(vision, {target});
    return {
      file: dest,
      ...(url ? {sourceUrl: url} : {}),
      origin: url ? 'public-web' : 'user-provided',
      ...media,
      faceBox: picked.faceBox,
      personBox: picked.personBox,
      facesCount: vision.faces?.length ?? 0,
    };
  } finally {
    await rm(tempDir, {recursive: true, force: true});
  }
}
