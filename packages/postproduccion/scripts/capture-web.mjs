import {existsSync} from 'node:fs';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {openCapturePage} from './local-browser.mjs';
import {
  PAGE_METADATA_KEYWORD,
  writePngTextChunk,
  locateQuoteBoxes,
  verifyQuoteAndNumbersInSource,
} from './image-header.mjs';

export async function captureVerifiedWebEvidence({
  url,
  htmlFile,
  outFile,
  quote,
  quotes,
  claim,
  style = 'editorial',
  viewport = {width: 1280, height: 900},
  deviceScaleFactor,
  strict = true,
} = {}) {
  if (Boolean(url) === Boolean(htmlFile)) {
    throw new Error('Provide exactly one of url or htmlFile.');
  }
  if (typeof outFile !== 'string' || !outFile.trim()) {
    throw new Error('Provide outFile for the captured PNG.');
  }
  if (!['editorial', 'raw'].includes(style)) {
    throw new Error('Capture style must be "editorial" or "raw".');
  }
  const resolvedHtml = htmlFile ? path.resolve(htmlFile) : null;
  if (resolvedHtml && !existsSync(resolvedHtml)) {
    throw new Error(`HTML file does not exist: ${resolvedHtml}`);
  }
  const width = Math.round(Number(viewport?.width) || 1280);
  const height = Math.round(Number(viewport?.height) || 900);
  const fallbackDpr = url && style === 'editorial' ? 2.5 : 2;
  const dpr = Math.max(1, Math.min(3, Number(deviceScaleFactor ?? viewport?.deviceScaleFactor ?? fallbackDpr) || fallbackDpr));
  if (!(width >= 64 && height >= 64 && width <= 1920 && height <= 2160)) {
    throw new Error('Viewport dimensions must stay within 64x64..1920x2160.');
  }
  const rawQuotes = [
    ...(Array.isArray(quote) ? quote : quote ? [quote] : []),
    ...(Array.isArray(quotes) ? quotes : quotes ? [quotes] : []),
  ]
    .map(q => String(q ?? '').trim())
    .filter(Boolean);
  const primaryQuote = rawQuotes[0] ?? null;
  const claimText = Array.isArray(claim) ? claim.filter(Boolean).join(' ') : (claim ?? '');

  const targetUrl = resolvedHtml ? pathToFileURL(resolvedHtml).href : url;
  if (process.platform === 'darwin' && process.env.CODEX_SANDBOX === 'seatbelt') {
    throw Object.assign(
      new Error('Las capturas de Chrome en macOS se ejecutan desde el coordinador de la Fábrica. Entrega la URL pública, la cita y la ruta prevista al grafo.'),
      {code: 'CAPTURE_WEB_SANDBOX_UNAVAILABLE'},
    );
  }

  const {page, screenshot, close} = await openCapturePage({url: targetUrl, width, height, deviceScaleFactor: dpr});
  let extracted;
  let pngBytes;
  try {
    await page.evaluate(async () => {
      await document.fonts?.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }).catch(() => {});

    if (style === 'editorial') {
      await page.evaluate(async () => {
        const parseRgb = raw => {
          const m = String(raw || '').match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
          if (!m) return null;
          const a = m[4] === undefined ? 1 : Number(m[4]);
          return {r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a};
        };
        const bodyBg = document.body ? parseRgb(window.getComputedStyle(document.body).backgroundColor) : null;
        const rootBg = document.documentElement ? parseRgb(window.getComputedStyle(document.documentElement).backgroundColor) : null;
        const activeBg = (bodyBg && bodyBg.a > 0.05) ? bodyBg : (rootBg && rootBg.a > 0.05) ? rootBg : {r: 255, g: 255, b: 255, a: 1};
        const bgLuma = (0.2126 * activeBg.r + 0.7152 * activeBg.g + 0.0722 * activeBg.b) / 255;
        const linkInk = bgLuma < 0.42 ? '#f4f4f5' : '#18181b';

        const styleEl = document.createElement('style');
        styleEl.setAttribute('data-sloth-editorial', 'true');
        styleEl.textContent = `
          .mw-editsection,
          sup.reference,
          #mw-navigation,
          #mw-panel,
          .vector-column-start,
          .vector-column-end,
          .vector-sticky-header,
          .vector-page-toolbar,
          #siteNotice,
          #centralNotice,
          .mw-indicators,
          [id*="cookie-banner" i],
          [class*="cookie-banner" i],
          [id*="cookie-consent" i],
          [class*="cookie-consent" i],
          [class*="gdpr" i],
          [aria-label*="cookie" i] {
            display: none !important;
          }
          a, a:link, a:visited, a.new, .mw-parser-output a {
            color: ${linkInk} !important;
            text-decoration: none !important;
            background-image: none !important;
          }
          .mw-body-content p, article p {
            line-height: 1.58;
          }
        `;
        (document.head || document.documentElement).appendChild(styleEl);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }).catch(() => {});
    }

    extracted = await page.evaluate(async ({quoteText, vw, vh}) => {
      const normToken = value => String(value ?? '')
        .replace(/[“”„«»]/g, '"')
        .replace(/[‘’‚]/g, "'")
        .replace(/[–—−\u00ad]/g, '-')
        .replace(/\u00a0/g, ' ')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

      const collectWords = (withElements = false) => {
        const words = [];
        if (!document.body) return words;
        const blockIds = new WeakMap();
        let nextBlockId = 1;
        const resolveBlockId = el => {
          let cur = el;
          while (cur && cur !== document.body) {
            const disp = window.getComputedStyle(cur).display;
            if (!['inline', 'inline-block', 'inline-flex', 'contents'].includes(disp)) break;
            cur = cur.parentElement;
          }
          const key = cur || document.body;
          let id = blockIds.get(key);
          if (!id) {
            id = nextBlockId++;
            blockIds.set(key, id);
          }
          return id;
        };
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const text = node.nodeValue;
          if (!text || !text.trim()) continue;
          const el = node.parentElement;
          if (!el || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName)) continue;
          if (typeof el.checkVisibility === 'function' && !el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) continue;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
          const blockId = resolveBlockId(el);
          const regex = /\S+/g;
          let match;
          while ((match = regex.exec(text)) !== null) {
            const range = document.createRange();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            const rect = range.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              words.push({
                t: match[0],
                norm: normToken(match[0]),
                x0: rect.left,
                y0: rect.top,
                x1: rect.right,
                y1: rect.bottom,
                _blockId: blockId,
                ...(withElements ? {_el: el} : {}),
              });
            }
          }
        }
        return words;
      };

      let words = collectWords(Boolean(quoteText));
      if (quoteText) {
        const qTokens = String(quoteText).trim().split(/\s+/).map(normToken).filter(Boolean);
        const normWords = words.filter(w => w.norm.length > 0);
        if (qTokens.length > 0) {
          for (let i = 0; i + qTokens.length <= normWords.length; i++) {
            let ok = true;
            for (let j = 0; j < qTokens.length; j++) {
              if (normWords[i + j].norm !== qTokens[j]) { ok = false; break; }
            }
            if (ok) {
              const slice = normWords.slice(i, i + qTokens.length);
              const minY = Math.min(...slice.map(w => w.y0));
              const maxY = Math.max(...slice.map(w => w.y1));
              if (minY < vh * 0.14 || maxY > vh * 0.78) {
                if (slice[0]?._el?.scrollIntoView) {
                  slice[0]._el.scrollIntoView({block: 'center', inline: 'nearest', behavior: 'instant'});
                }
                const refreshed = slice[0]?._el?.getBoundingClientRect?.();
                if (refreshed && (refreshed.top < vh * 0.10 || refreshed.bottom > vh * 0.85)) {
                  const prevScrollY = window.scrollY || 0;
                  const targetDelta = ((refreshed.top + refreshed.bottom) * 0.5) - (vh * 0.42);
                  window.scrollTo({top: Math.max(0, Math.round(prevScrollY + targetDelta)), left: 0, behavior: 'instant'});
                }
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              }
              break;
            }
          }
        }
        words = collectWords(false);
      }

      const visible = words
        .filter(w => w.x1 > 0 && w.y1 > 0 && w.x0 < vw && w.y0 < vh)
        .map(w => {
          const x0 = Math.max(0, Math.min(vw - 1, w.x0));
          const y0 = Math.max(0, Math.min(vh - 1, w.y0));
          const x1 = Math.max(x0 + 1, Math.min(vw, w.x1));
          const y1 = Math.max(y0 + 1, Math.min(vh, w.y1));
          return {...w, x0, y0, x1, y1};
        });

      const lineas = [];
      for (const w of visible) {
        const entry = {
          t: w.t,
          r: [
            Math.round(w.x0 * 100) / 100,
            Math.round(w.y0 * 100) / 100,
            Math.round((w.x1 - w.x0) * 100) / 100,
            Math.round((w.y1 - w.y0) * 100) / 100,
          ],
        };
        const prevLine = lineas[lineas.length - 1];
        const prevWord = prevLine?._last;
        if (prevWord) {
          const overlap = Math.min(prevWord.y1, w.y1) - Math.max(prevWord.y0, w.y0);
          const minH = Math.min(Math.max(1, prevWord.y1 - prevWord.y0), Math.max(1, w.y1 - w.y0));
          const sameBlock = prevWord._blockId === w._blockId;
          const maxHorizGap = Math.max(42, minH * 2.8);
          if (sameBlock && overlap > minH * 0.35 && w.x0 >= prevWord.x0 - 6 && w.x0 - prevWord.x1 <= maxHorizGap) {
            prevLine.palabras.push(entry);
            prevLine._last = w;
            continue;
          }
        }
        lineas.push({palabras: [entry], _last: w});
      }
      for (const line of lineas) delete line._last;

      return {
        title: document.title || '',
        bodyText: document.body?.innerText || '',
        lineas,
        scrollX: Math.max(0, Math.round(window.scrollX || 0)),
        scrollY: Math.max(0, Math.round(window.scrollY || 0)),
      };
    }, {quoteText: primaryQuote, vw: width, vh: height});

    pngBytes = await screenshot(extracted.scrollX, extracted.scrollY);
  } finally {
    await close();
  }

  const actualWidth = pngBytes.readUInt32BE(16);
  const actualHeight = pngBytes.readUInt32BE(20);
  const sx = actualWidth / width;
  const sy = actualHeight / height;
  const scaledLineas = (extracted.lineas ?? []).map(line => ({
    ...line,
    palabras: (line.palabras ?? []).map(w => ({
      ...w,
      r: [
        Math.round(w.r[0] * sx * 100) / 100,
        Math.round(w.r[1] * sy * 100) / 100,
        Math.round(w.r[2] * sx * 100) / 100,
        Math.round(w.r[3] * sy * 100) / 100,
      ],
    })),
  }));

  const capturedAt = new Date().toISOString();
  const baseMeta = {
    url: url || targetUrl,
    sourceUrl: url || htmlFile,
    title: extracted.title,
    capturedAt,
    ancho: actualWidth,
    alto: actualHeight,
    width: actualWidth,
    height: actualHeight,
    cssWidth: width,
    cssHeight: height,
    deviceScaleFactor: dpr,
    texto: extracted.bodyText,
    lineas: scaledLineas,
  };

  let quoteBoxes = [];
  let crop = {x: 0, y: 0, w: 1, h: 1};
  let highlightRects = [];
  let verification = null;
  const quotesVerified = [];

  if (rawQuotes.length > 0) {
    for (let idx = 0; idx < rawQuotes.length; idx++) {
      const q = rawQuotes[idx];
      const located = locateQuoteBoxes(baseMeta, q);
      const qVerification = verifyQuoteAndNumbersInSource(q, extracted.bodyText, {
        claimText: idx === 0 ? claimText : '',
      });
      if (strict && !qVerification.valid) {
        throw new Error(
          `Quote/claim verification failed against source text (missing numbers: ${qVerification.missingNumbers.join(', ') || 'none'}).`,
        );
      }
      quotesVerified.push({
        quote: q,
        matchedText: located.matchedText,
        crop: located.crop,
        highlightRects: located.highlightRects,
        verification: qVerification,
      });
    }
    quoteBoxes = quotesVerified[0].highlightRects;
    crop = quotesVerified[0].crop;
    highlightRects = quotesVerified.length === 1 ? quotesVerified[0].highlightRects : quotesVerified.flatMap(item => item.highlightRects);
    verification = {
      valid: quotesVerified.every(item => item.verification.valid),
      quoteFound: quotesVerified.every(item => item.verification.quoteFound),
      numbers: [...new Set(quotesVerified.flatMap(item => item.verification.numbers))],
      missingNumbers: [...new Set(quotesVerified.flatMap(item => item.verification.missingNumbers))],
    };
  } else if (claimText) {
    verification = verifyQuoteAndNumbersInSource('', extracted.bodyText, {claimText});
    if (strict && verification.missingNumbers.length > 0) {
      throw new Error(`Claim numbers not found in source text: ${verification.missingNumbers.join(', ')}.`);
    }
  }

  const chunkPayload = {
    ...baseMeta,
    style,
    quote: primaryQuote,
    quotes: rawQuotes,
    quotesVerified,
    quoteBoxes,
    crop,
    highlightRects,
    verification,
  };
  const finalPng = writePngTextChunk(pngBytes, PAGE_METADATA_KEYWORD, chunkPayload);
  const resolvedOut = path.resolve(outFile);
  await mkdir(path.dirname(resolvedOut), {recursive: true});
  await writeFile(resolvedOut, finalPng);

  return {
    file: resolvedOut,
    sourceUrl: url ?? null,
    style,
    title: extracted.title,
    width: actualWidth,
    height: actualHeight,
    cssWidth: width,
    cssHeight: height,
    deviceScaleFactor: dpr,
    quote: primaryQuote,
    quotesVerified,
    quoteBoxes,
    crop,
    highlightRects,
    verification,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const {values} = parseArgs({
    options: {
      url: {type: 'string'},
      'html-file': {type: 'string'},
      out: {type: 'string'},
      quote: {type: 'string', multiple: true},
      claim: {type: 'string'},
      style: {type: 'string'},
      width: {type: 'string'},
      height: {type: 'string'},
      scale: {type: 'string'},
    },
  });
  captureVerifiedWebEvidence({
    url: values.url,
    htmlFile: values['html-file'],
    outFile: values.out,
    quotes: values.quote,
    claim: values.claim,
    style: values.style || 'editorial',
    deviceScaleFactor: values.scale ? Number(values.scale) : undefined,
    viewport: {
      width: values.width ? Number(values.width) : 1280,
      height: values.height ? Number(values.height) : 900,
    },
  })
    .then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => {
      console.error(JSON.stringify({code: error.code ?? 'CAPTURE_WEB_FAILED', message: error.message}));
      process.exitCode = 1;
    });
}
