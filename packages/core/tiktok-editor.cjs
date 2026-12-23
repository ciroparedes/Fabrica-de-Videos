'use strict';
const { sleep } = require('./flow/cdp.cjs');
const { createControls, waitUntil, astra, clickVisible } = require('./tiktok-ui.cjs');
// Keep decisions and already dismissed dialogs scoped to a single live upload.
const controlsByPage = new WeakMap();

const videoSelector = 'input[type=file][accept*="video" i],input[type=file][accept*=".mp4" i]';
const coverSelector = ':is(dialog[open],[role=dialog],[aria-modal=true],[class*="modal-content" i],[class*="modal__content" i],[class*="cover" i],[data-e2e*="cover" i]) input[type=file]:is([accept*="image" i],[accept*=".png" i])';
const captionSelector = [
  '[data-e2e*="caption"] [contenteditable="true"]','.public-DraftEditor-content[contenteditable="true"]',
  'textarea[name="caption"]','textarea[name="description"]',
  ':is([contenteditable="true"],textarea):is([aria-label*="caption" i],[aria-label*="description" i],[aria-label*="descripci" i])',
  '[contenteditable="true"][role="textbox"]',
].join(',');

// Bind the file to the exact node in the checked document. On navigation the object expires.
async function selectFile(page, selector, file) {
  const { result } = await page.send('Runtime.evaluate', {
    expression: 'location.origin === "https://www.tiktok.com" && /^\\/tiktokstudio\\/upload\\/?$/.test(location.pathname) && ' +
      '((inputs) => inputs.length === 1 && !inputs[0].disabled && inputs[0])(document.querySelectorAll(' + JSON.stringify(selector) + '))',
  });
  if (!result?.objectId) throw new Error('TikTok cambió de pantalla. Revisa la sesión.');
  try {
    await page.send('DOM.setFileInputFiles', { objectId: result.objectId, files: [file] });
  } finally {
    await page.send('Runtime.releaseObject', { objectId: result.objectId }).catch(() => {});
  }
}

async function editCaption(page, text) {
  const focus = (selector,locate) => {
    if (location.origin!=='https://www.tiktok.com' || !/^\/tiktokstudio\/upload\/?$/.test(location.pathname)) return false;
    const editors=[...document.querySelectorAll(selector)].filter(e=>e.getClientRects().length);
    if (editors.length!==1) return false;
    const el=editors[0];
    if (!locate) return document.activeElement===el;
    el.scrollIntoView({block:'nearest',behavior:'instant'});
    const r=el.getBoundingClientRect();
    const x=Math.round(r.left+r.width/2), y=Math.round(r.top+r.height/2);
    return el.contains(document.elementFromPoint(x,y)) && {x,y};
  };
  if (!await clickVisible(page,focus,captionSelector) || !await page.evaluate(focus,captionSelector)) return false;
  await page.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'a',code:'KeyA',commands:['selectAll']});
  await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA'});
  if (!await page.evaluate(focus,captionSelector)) return false;
  await page.insertText(text);
  return true;
}

function readEditor(selector, text, post = null) {
  if (location.origin !== 'https://www.tiktok.com' || !/^\/tiktokstudio\/upload\/?$/.test(location.pathname)) return {};
  const editors = [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length);
  const el = editors.length === 1 ? editors[0] : null;
  const norm = s => s?.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim();
  const preview = document.querySelector('[data-e2e*="cover"] img,img.cover-image,[class*="cover" i]:not([class*="music" i]) img,[class*="cover" i]:not([class*="music" i])[style*="background-image"]');
  const cover = preview?.currentSrc || preview?.src || preview?.style.backgroundImage || '';
  const actual = norm(el?.value ?? el?.innerText);
  const expected = norm(text);
  const feed = document.querySelector('.meta-data-top .caption');
  const count = document.querySelector('.word-count span');
  const tags = expected.match(/(?:#[^\s#]+\s*)+$/u)?.[0];
  // Draft can render hashtag decorations twice. Only trust the exact viewer preview
  // and the matching Studio character counter in this particular case.
  const decorated = tags && actual === expected + tags && Number(count?.innerText) === expected.length &&
    feed?.getClientRects().length && norm(feed.innerText) === expected;
  const counterOK = !count || [expected.length,Array.from(expected).length].includes(Number(count.innerText));
  // The viewer can display the paragraph break before the hashtags as a space.
  // In this layout also require the unabridged editor, preview text and counter.
  const viewer = norm(feed?.innerText);
  const previewOK = !feed?.getClientRects().length || viewer === expected ||
    (actual === expected && Number(count?.innerText) === expected.length &&
      norm(feed.textContent) === expected && viewer === expected.replace(/\n+(?=#)/g, ' '));
  const caption = !!el && counterOK && previewOK && (actual === expected || !!decorated);
  if (post) {
    if (!caption || !cover || (post.click && cover !== post.coverPreview)) return false;
    const {handle,click} = post;
    const visible = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
    if ([...document.querySelectorAll('header a[href*="/@"],nav a[href*="/@"],aside a[href*="/@"]')]
          .some(a => a.pathname.match(/^\/@[\w.]+\/?$/) && a.pathname.split('/')[1].toLowerCase() !== handle)) return false;
    if ([...document.querySelectorAll('dialog[open],[role=alertdialog],[role=dialog],[aria-modal=true],[role=alert],[role=progressbar],.react-joyride__tooltip')]
         .some(x => visible(x) && (x.getAttribute('role') !== 'progressbar' || x.getAttribute('aria-valuenow') !== '100'))) return false;
    const buttons = [...document.querySelectorAll('button,[role=button]')].filter(b =>
      visible(b) && /^(publicar|post|publish|publicar ahora|post now)$/i.test((b.innerText || b.getAttribute('aria-label') || '').trim()) && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
    if (buttons.length !== 1) return false;
    if (!click) return true;
    const button=buttons[0];
    button.scrollIntoView({block:'nearest',behavior:'instant'});
    const r=button.getBoundingClientRect();
    const x=Math.round(r.left+r.width/2), y=Math.round(r.top+r.height/2);
    return button.contains(document.elementFromPoint(x,y)) && {x,y};
  }
  return {caption, cover};
}

async function fillEditor(page, files, choose) {
  const ui = createControls(page, choose);
  controlsByPage.set(page,ui);
  const read = () => page.evaluate(readEditor, captionSelector, files.caption);
  const hasInput = () => page.evaluate(s => !!document.querySelector(s), coverSelector);
  await ui.settle('video');
  await selectFile(page, videoSelector, files.video);
  // Work within this upload. A popup must never cause a second video selection.
  const entered = await waitUntil(async () => {
    await ui.settle('descripción');
    return editCaption(page, files.caption);
  }, 60000);
  if (!entered) throw Error('No se encontró un único editor para la descripción de TikTok.');
  let initial;
  for (let attempt=0; attempt<2 && !initial; attempt++) {
    initial = await waitUntil(async () => {
      await ui.settle('descripción');
      const check = await read();
      return check.caption && check;
    }, 5000);
    if (!initial && attempt===0) await editCaption(page, files.caption);
  }
  if (!initial) throw Error('El texto de TikTok no coincide con la descripción y los hashtags de la entrega.');
  if(await page.evaluate(s=>document.activeElement?.matches(s),captionSelector)){
    await page.pressKey('Escape');
    await page.pressKey('Tab');
  }
  const original = await waitUntil(async () => {
    await ui.settle('portada');
    return (await read()).cover;
  }, 60000);
  if (!original || !await ui.use('cover',{timeout:20000})) throw Error('No se localizó el editor de portada de TikTok.');
  const upload = await waitUntil(async()=>{
    await ui.settle('cover');
    return hasInput();
  },1200);
  if (!upload) await ui.use('local');
  if (!await waitUntil(async () => {
    await ui.settle('cover');
    return hasInput();
  },5000)) throw Error('TikTok no habilitó la carga de la portada local.');
  await selectFile(page, coverSelector, files.cover);
  await sleep(800);
  if (await ui.settle('cover')==='cover' && !await ui.use('apply',{timeout:10000}))
    throw Error('No se pudo guardar la portada seleccionada en TikTok.');
  const applied = await waitUntil(async () => {
    if (await ui.settle('cover')!=='page') return false;
    const check = await read();
    return check.cover && check.cover !== original && check;
  }, 15000);
  if (!applied) throw Error('TikTok no mostró la portada actualizada.');
  if (!await ui.use('ai',{timeout:1200})) {
    if (!await ui.use('more') || !await ui.use('ai',{timeout:6000}))
      throw Error('No se identificó el control de contenido generado con IA.');
  }
  await sleep(450);
  if (!await ui.use('ai',{readOnly:true,timeout:8000})) throw Error('TikTok no confirmó la etiqueta de IA.');
  await ui.settle('ai');
  const final = await read();
  return {videoSelected:true,captionFilled:final.caption,coverApplied:final.cover===applied.cover,
    coverPreview:applied.cover,aiEnabled:true};
}

async function submit(page, files, handle, reserve, coverPreview) {
  const ui = controlsByPage.get(page) || createControls(page);
  const ready = await waitUntil(async()=>{
    await ui.settle('envío');
    return await page.evaluate(readEditor,captionSelector,files.caption,{handle,click:false})===true;
  }, 240000);
  if (!ready) throw Error('TikTok Studio no ha confirmado la carga.');
  const check = async () => {
    await ui.settle('envío');
    if (!await ui.use('ai',{readOnly:true})) throw Error('TikTok Studio no ha confirmado la etiqueta de IA.');
    const current = await page.evaluate(readEditor,captionSelector,files.caption);
    if (!current.cover || current.cover !== coverPreview || !current.caption) throw Error('Revisa la portada y la descripción.');
  };
  // Allow Studio's optional upload checks to finish in this editor.
  await waitUntil(async()=>page.evaluate(()=>!document.body.innerText.split('\n').some(line=>
    /^(checking(?:\b|…)|running checks|comprobando|verificando|revisando)/i.test(line.trim()))),90000);
  await check();
  // The account and asset verification may span another UI update. Check again
  // directly before writing the one-shot receipt, then click at most once.
  await reserve(check);
  const clicked = await clickVisible(page,readEditor,captionSelector,files.caption,{handle,click:true,coverPreview});
  if (clicked !== true) throw Error('Cambió la pantalla antes de publicar. Comprueba el estado del envío.');
  const confirmed = await waitUntil(async () => {
    const success = await page.evaluate((caption,handle) => {
      if (location.origin !== 'https://www.tiktok.com' || !location.pathname.startsWith('/tiktokstudio/')) return false;
      if (location.pathname.startsWith('/tiktokstudio/content')) {
        const video = [...document.querySelectorAll('a[href*="/video/"]')].find(link =>
          link.origin === location.origin && link.pathname.toLowerCase().startsWith('/'+handle+'/video/') &&
          /^\d+$/.test(link.pathname.split('/')[3]) && link.getClientRects().length &&
          (link.innerText.trim().startsWith(caption.slice(0,60)) || link.title.startsWith(caption.slice(0,60))));
        if (video) return video.origin + video.pathname;
      }
      return [...document.querySelectorAll('[role=alert],[role=status],[role=dialog],h1,h2,h3,[class*="toast" i]')]
        .some(el => el.getClientRects().length && /^(?:your video has been posted|video posted successfully|post published|tu v[ií]deo se ha publicado|se ha publicado tu v[ií]deo|publicaci[oó]n realizada con [eé]xito)\b/i.test(el.innerText.trim()));
    },files.caption,handle).catch(() => false);
    if (success) return success;
    await ui.settle('afterPost').catch(error=>{
      if (!/execution context|context was destroyed|cannot find context/i.test(error.message)) throw error;
    });
    return false;
  }, 120000);
  return {confirmed:!!confirmed, url:typeof confirmed === 'string' ? confirmed : undefined};
}

module.exports = {fillEditor, submit, waitUntil, astra};
