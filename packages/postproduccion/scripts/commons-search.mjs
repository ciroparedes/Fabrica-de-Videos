import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';

const COMMONS_API_URL = 'https://commons.wikimedia.org/w/api.php';

const DEFAULT_HEADERS = {
  'User-Agent': 'FabricaDeVideos/1.0 (https://localhost/fabrica-de-videos; local-editorial-engine) NodeFetch/1.0',
  Accept: 'application/json',
};

function stripHtml(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Search Wikimedia Commons for public video (.webm/.mp4) or high-resolution image assets.
 */
export async function searchCommonsMedia({
  query,
  kind = 'video',
  limit = 8,
  minWidth = 720,
  timeoutMs = 15000,
} = {}) {
  if (typeof query !== 'string' || !query.trim()) {
    throw new Error('Provide a non-empty search query for Commons media.');
  }
  if (!['video', 'image', 'svg', 'vector', 'all'].includes(kind)) {
    throw new Error(`Unsupported Commons media kind: ${kind}. Use video, image, svg or all.`);
  }
  const normalizedKind = kind === 'vector' ? 'svg' : kind;
  const cappedLimit = Math.max(1, Math.min(25, Number(limit) || 8));
  const filetypeFilter =
    normalizedKind === 'video'
      ? ' filetype:video'
      : normalizedKind === 'svg'
        ? ' filetype:drawing'
        : normalizedKind === 'image'
          ? ' filetype:bitmap|drawing'
          : '';
  const searchString = `${query.trim()}${filetypeFilter}`;

  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    generator: 'search',
    gsrnamespace: '6',
    gsrsearch: searchString,
    gsrlimit: String(Math.min(50, cappedLimit * 3)),
    prop: 'imageinfo',
    iiprop: 'url|size|mime|mediatype|extmetadata',
  });

  let payload;
  let response;
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      response = await fetch(`${COMMONS_API_URL}?${params.toString()}`, {
        headers: DEFAULT_HEADERS,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (response.status !== 429 || attempt === 2) break;
    const retryAfterSec = Number(response.headers.get('retry-after') || 0);
    const delayMs =
      Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.min(4000, Math.round(retryAfterSec * 1000))
        : 1100 * (attempt + 1);
    await new Promise(r => setTimeout(r, delayMs));
  }
  if (!response.ok) {
    throw new Error(`Wikimedia Commons API failed (${response.status} ${response.statusText}).`);
  }
  payload = await response.json();

  const pages = Object.values(payload?.query?.pages ?? {});
  const items = [];
  for (const page of pages) {
    const info = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
    if (!info?.url) continue;
    const mime = String(info.mime || '').toLowerCase();
    const width = Number(info.width) || 0;
    const height = Number(info.height) || 0;
    const isSvg =
      mime.includes('svg') ||
      info.mediatype === 'DRAWING' ||
      /\.svg($|\?)/i.test(info.url);
    if (!isSvg && width < minWidth && height < minWidth) continue;

    const isVideo =
      mime.startsWith('video/') ||
      info.mediatype === 'VIDEO' ||
      /\.(webm|mp4|ogv)$/i.test(info.url);
    const isImage =
      (mime.startsWith('image/') && !mime.includes('gif')) || isSvg;

    if (normalizedKind === 'video' && (!isVideo || /\.(ogv|ogg)$/i.test(info.url))) continue;
    if (normalizedKind === 'svg' && !isSvg) continue;
    if (normalizedKind === 'image' && !isImage) continue;

    const ext = info.extmetadata ?? {};
    const durationSec = Number(info.duration) || null;
    items.push({
      pageId: page.pageid,
      title: String(page.title || '').replace(/^File:/i, ''),
      url: info.url,
      descriptionUrl: info.descriptionurl || null,
      mime,
      mediaKind: isVideo ? 'video' : isSvg ? 'svg' : 'image',
      width,
      height,
      bytes: Number(info.size) || 0,
      ...(durationSec ? {durationSec: Number(durationSec.toFixed(2))} : {}),
      license: stripHtml(ext.LicenseShortName?.value || ext.UsageTerms?.value || ''),
      summary: stripHtml(ext.ImageDescription?.value || '').slice(0, 220),
    });
  }

  const exactIntitle = query
    .match(/intitle:"([^"]+)"/i)?.[1]
    ?.trim()
    .toLowerCase()
    .replace(/_/g, ' ');
  const tokens = query
    .replace(/intitle:/gi, ' ')
    .toLowerCase()
    .split(/[^a-z0-9áéíóúñ]+/i)
    .filter(t => t.length >= 3);

  items.sort((a, b) => {
    const score = item => {
      const titleLower = item.title.toLowerCase();
      const normTitle = titleLower.replace(/_/g, ' ').trim();
      const exactBonus =
        exactIntitle &&
        (normTitle === exactIntitle || normTitle === `${exactIntitle}.svg`)
          ? 8000
          : 0;
      const titleHits = tokens.filter(t => titleLower.includes(t)).length;
      const mp4Bonus = /\.mp4($|\?)/i.test(item.url) ? 2000 : /\.webm($|\?)/i.test(item.url) ? 1500 : 0;
      const svgBonus = item.mediaKind === 'svg' ? (normalizedKind === 'svg' ? 2200 : 900) : 0;
      const hdBonus = item.mediaKind === 'svg' ? 1400 : Math.min(1920, Math.max(item.width, item.height));
      const durBonus =
        item.durationSec && item.durationSec >= 4 && item.durationSec <= 90 ? 900 : 0;
      const sizePenalty = item.bytes > 200 * 1024 * 1024 ? -2500 : 0;
      return exactBonus + titleHits * 1800 + mp4Bonus + svgBonus + hdBonus + durBonus + sizePenalty;
    };
    return score(b) - score(a);
  });

  return {
    query: query.trim(),
    kind,
    count: Math.min(cappedLimit, items.length),
    items: items.slice(0, cappedLimit),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {values, positionals} = parseArgs({
    allowPositionals: true,
    options: {
      query: {type: 'string'},
      kind: {type: 'string', default: 'video'},
      limit: {type: 'string', default: '8'},
      'min-width': {type: 'string', default: '720'},
    },
  });
  const result = await searchCommonsMedia({
    query: values.query ?? positionals.join(' '),
    kind: values.kind,
    limit: Number(values.limit),
    minWidth: Number(values['min-width']),
  });
  console.log(JSON.stringify(result, null, 2));
}
