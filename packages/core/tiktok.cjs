'use strict';
// Dedicated Chrome profile. Only a separate, explicit CLI command may publish.
const { randomUUID, createHash } = require('node:crypto');
const { acquireFileLockSync } = require('./file-lock.cjs');
const fs = require('node:fs');
const path = require('node:path');
const core = require('./projects.cjs');
const { waitUntil, fillEditor, submit } = require('./tiktok-editor.cjs');
const { launchFlowBrowser } = require('./flow/cdp.cjs');

const UPLOAD = 'https://www.tiktok.com/tiktokstudio/upload';
const LOGIN = 'https://www.tiktok.com/login?redirect_url=' + encodeURIComponent(UPLOAD);
const handlePattern = /^@[a-z0-9_.]{1,24}$/i;
const problem = (message, statusCode = 409) => Object.assign(new Error(message), { statusCode });

// Executed in the top-level document. Only account navigation can identify the owner.
// An upload control alone may be visible before TikTok redirects to login.
function inspectStudio(editing = false) {
  if (location.origin !== 'https://www.tiktok.com' || !/^\/tiktokstudio\/upload\/?$/.test(location.pathname)) return {};
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const login = [...document.querySelectorAll('a[href*="/login"],[data-e2e="login-button"],[role="dialog"]')]
    .some(el => visible(el) && /log in|iniciar sesi[oó]n|sign in|captcha|verifica tu identidad/i.test(el.innerText));
  const video = document.querySelector('input[type=file][accept*="video" i],input[type=file][accept*=".mp4" i]');
  if (login || (!editing && (!video || video.disabled))) return {};
  const owners = new Set();
  for (const el of document.querySelectorAll(
    'header a[href*="/@"],aside a[href*="/@"],nav a[href*="/@"],[data-e2e*="profile"] a[href*="/@"],a[data-e2e*="profile"],[data-e2e*="username"],[data-e2e*="user-name"],header [class*="username" i],aside [class*="username" i],[data-tt*="username"]'
  )) {
    if (!visible(el)) continue;
    const match = el.pathname?.match(/^\/(@[\w.]{1,24})\/?$/) || el.textContent.trim().match(/^(@[\w.]{1,24})$/);
    if (match) owners.add(match[1].toLowerCase());
  }
  return { uploader: true, handle: owners.size === 1 ? [...owners][0] : null };
}

// Some Studio layouts only expose the handle through TikTok's main profile link.
function ownProfile() {
  if (location.origin !== 'https://www.tiktok.com') return null;
  const links = document.querySelectorAll('[data-e2e="nav-profile"],[data-e2e="nav-profile"] a,[data-e2e="profile-icon"],a[href^="/@"][aria-label="Profile"],a[href^="/@"][aria-label="Perfil"]');
  const owners = new Set();
  for (const node of links) {
    const link = node.closest('a');
    if (!link || !link.getClientRects().length) continue;
    const match = link.pathname?.match(/^\/(@[\w.]{1,24})\/?$/);
    if (match) owners.add(match[1].toLowerCase());
  }
  return owners.size === 1 ? [...owners][0] : null;
}

async function identify(browser, page, editing) {
  const studio = await waitUntil(async () => {
    const info = await page.evaluate(inspectStudio, !!editing).catch(() => null);
    return info?.uploader && info;
  });
  if (!studio) return null;
  if (studio.handle) return studio.handle;
  const home = await browser.attachPage({ forceNew: true, url: 'https://www.tiktok.com/' });
  try {
    return await waitUntil(() => home.evaluate(ownProfile).catch(() => null), 10000);
  } finally {
    await home.close().catch(() => {});
  }
}

function packageFor(projectId, sha) {
  const ctx = core.context(projectId);
  const dir = core.episodeDirectory(ctx);
  const creative = ctx.manifest.render?.status !== 'ready';
  const current = creative ? ctx.manifest.preview : ctx.manifest.render;
  if (!current || current.status !== 'ready' || !/^[a-f0-9]{64}$/.test(current.sha256) ||
      (sha && current.sha256 !== sha)) throw problem('No hay una entrega vigente para este proyecto.');
  sha = current.sha256;
  const {file: video} = core.resolveProjectMediaFile(projectId, creative ? 'preview' : 'final', {sha});
  const {file: cover} = core.resolveProjectSpecialFile(projectId, 'cover');
  const {file: description} = core.resolveProjectSpecialFile(projectId, 'tiktok-md');
  const expected = /^work\/reviews\/(?:creative|episode)-[a-f0-9]{64}-0-\d+\/candidate\.mp4$/;
  if (!dir || !expected.test(path.relative(dir, video)) || cover !== path.join(dir, 'output/portada-tiktok.png') ||
      description !== path.join(dir, 'output/descripcion.txt') ||
      [video, cover, description].some(file => fs.realpathSync(file) !== file || !fs.statSync(file).size) ||
      core.fileHash(video) !== sha) throw problem('Actualiza la entrega. Se necesitan el video, la portada y la descripción vigentes.');
  const caption = fs.readFileSync(description, 'utf8').trim();
  if (!caption) throw problem('La descripción está vacía.');
  return { video, cover, caption, sha, coverSha: core.fileHash(cover), episode:ctx.manifest.episodeId };
}

const validId = id => typeof id === 'string' && /^tt-[a-f0-9]{32}$/.test(id);
function safePath(base, name) {
  const file = path.join(base, name);
  if (fs.lstatSync(file, {throwIfNoEntry:false})?.isSymbolicLink()) throw problem('Perfil de TikTok no válido.');
  return file;
}

// Only a fresh Studio listing covering the time of the attempt can authorize a retry.
async function checkListing(browser,handle,caption,attemptedAt) {
  const page=await browser.attachPage({forceNew:true,url:'https://www.tiktok.com/tiktokstudio/content'});
  try {
    const snapshot=()=>page.evaluate((handle,caption)=>{
      if(location.origin!=='https://www.tiktok.com'||!/^\/tiktokstudio\/content\/?$/.test(location.pathname))return null;
      const text=document.body.innerText.replace(/[\u00a0\u202f]/g,' ');
      const links=[...document.links].filter(a=>a.origin===location.origin &&
        a.pathname.toLowerCase().startsWith('/'+handle+'/video/') && /^\d+$/.test(a.pathname.split('/')[3]) && a.getClientRects().length);
      if(!links.length || !/Posts \d+/.test(text) || !text.includes('Posts (Created on)'))return null;
      const prefix=caption.slice(0,60);
      const match=links.find(a=>[a.innerText,a.title].some(t=>t.trim().startsWith(prefix)));
      if(match)return {url:match.origin+match.pathname};
      if(text.includes(prefix)||/processing|under review|uploading|pending|scheduled|captcha|verify your identity|try again|drag the slider/i.test(text) ||
        !/Drafts 0\b/.test(text))return null;
      const dates=[...text.matchAll(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}), (\d{1,2}):(\d\d) (AM|PM)$/gm)];
      if(!dates.length)return null;
      const times=dates.map(m=>{
        const now=new Date();
        const date=new Date(m[1]+' '+m[2]+', '+now.getFullYear()+' '+m[3]+':'+m[4]+' '+m[5]);
        if(date-now>180*86400000)date.setFullYear(now.getFullYear()-1);
        return date.getTime();
      });
      if(times.some((v,i)=>!Number.isFinite(v)||(i && v>times[i-1])))return null;
      return {latest:links[0].href,newest:times[0],count:links.length};
    },handle,caption);
    const result=await waitUntil(()=>snapshot().catch(()=>null),15000);
    if(result?.url)return result;
    if(!result || !(result.newest+60000<Date.parse(attemptedAt))) throw problem('Studio no permite descartar un envío pendiente o duplicado.');
    await new Promise(resolve=>setTimeout(resolve,1200));
    if(JSON.stringify(await snapshot())!==JSON.stringify(result))throw problem('La lista de TikTok cambió durante la verificación.');
    return result;
  } finally { await page.close().catch(()=>{}); }
}

function createTikTok({root, chrome, launch = launchFlowBrowser, verify = identify, prepare = fillEditor,
                      publish = submit, assets = packageFor, inspect = checkListing}) {
  const browsers = new Map();
  const home = id => {
    if (!validId(id)) throw problem('Cuenta de TikTok no válida.', 400);
    return safePath(root, id);
  };
  function readRegistry() {
    if (fs.lstatSync(root, {throwIfNoEntry:false})?.isSymbolicLink()) throw problem('Carpeta de TikTok no válida.');
    const registry = core.read(safePath(root, 'accounts.json'), {accounts:[], defaultId:null});
    if (!Array.isArray(registry.accounts) || registry.accounts.some(a => !validId(a.id) ||
      (a.handle !== null && !handlePattern.test(a.handle)))) throw problem('Revisa el registro local de TikTok.');
    return registry;
  }
  function status() {
    const {accounts, defaultId} = readRegistry();
    return {defaultId, chromeAvailable:fs.existsSync(chrome), accounts: accounts.map(({id, handle, verifiedAt}) => ({
      id, handle, verifiedAt, connected:!!handle && !!verifiedAt && fs.existsSync(safePath(home(id),'profile')),
    }))};
  }
  function target(account) {
    const {accounts, defaultId} = status();
    const selected = account === undefined ? accounts.find(a => a.id === defaultId) :
      accounts.find(a => a.id === account || (a.handle && a.handle === '@' + account.trim().replace(/^@/, '').toLowerCase()));
    if (!selected?.connected) throw problem('Verifica la cuenta indicada en Configuración → TikTok. No se usará otra cuenta.');
    return selected;
  }
  async function locked(fn) {
    readRegistry();
    fs.mkdirSync(root, {recursive:true, mode:0o700});
    const release = acquireFileLockSync(path.join(root, '.tiktok.lock'),
      {action:'tiktok', timeoutMs:0, coordinationRoot:root, busyMessage:'Hay otra operación de TikTok en curso.'});
    try { return await fn(readRegistry()); }
    finally { release(); }
  }
  function save(registry) {
    core.atomic(safePath(root, 'accounts.json'), registry);
  }
  async function close(id) {
    const browser = browsers.get(id);
    browsers.delete(id);
    if (browser && !browser.conn.closed) await browser.close();
  }
  async function open(id, url) {
    // Only an explicit login is interactive. Never reopen a visible session for a post.
    const headless = url !== LOGIN;
    const profileDir = safePath(home(id), 'profile');
    let browser = browsers.get(id);
    if (!browser || browser.conn.closed) {
      if (!fs.existsSync(chrome)) throw problem('Instala Google Chrome o configura STUDIO_CHROME.');
      fs.mkdirSync(profileDir, {recursive:true, mode:0o700});
      try {
        browser = await launch({chromeExecutable:chrome, profileDir, headless, initialUrl:url,
          windowWidth:1280, windowHeight:900});
      } catch (error) {
        throw problem(error.code === 'FLOW_PROFILE_IN_USE' ? 'Cierra la ventana anterior de esta sesión de TikTok y vuelve a intentarlo.'
          : 'No se pudo abrir Chrome para TikTok. Comprueba la instalación y el perfil local.');
      }
      browsers.set(id, browser);
      return browser.attachPage();
    }
    return browser.attachPage({forceNew:true, url});
  }
  async function verifyOwner(registry, account, page, editing = false) {
    const handle = (await verify(browsers.get(account.id), page, editing))?.toLowerCase();
    if (!handlePattern.test(handle) || (account.handle && account.handle !== handle)) {
      account.verifiedAt = null;
      save(registry);
      throw problem(handle ? 'La sesión corresponde a otra cuenta. Vuelve a entrar con ' + account.handle + '.'
        : 'No se pudo identificar tu cuenta. Completa el inicio de sesión en Chrome y vuelve a verificar.');
    }
    if (registry.accounts.some(a => a.id !== account.id && a.handle === handle)) {
      throw problem(handle + ' ya está conectada. Usa otra cuenta o quita esta sesión pendiente.');
    }
    if (!registry.defaultId && !registry.accounts.some(a => a.handle)) registry.defaultId = account.id;
    account.handle = handle;
    account.verifiedAt = new Date().toISOString();
    save(registry);
    return handle;
  }
  // Web settings have no path to the publisher.
  async function act(action, id) {
    return locked(async registry => {
      const adding = action === 'login' && id === undefined;
      if (adding) id = 'tt-' + randomUUID().replaceAll('-', '');
      const account = registry.accounts.find(a => a.id === id);
      if (!adding && !account) throw problem('Cuenta de TikTok no encontrada.', 404);
      if (action === 'login') {
        if (account?.verifiedAt) {
          account.verifiedAt = null;
          save(registry);
        }
        const page = await open(id, LOGIN);
        try {
          await page.send('Page.bringToFront');
          if (adding) {
            registry.accounts.push({id, handle:null, verifiedAt:null});
            save(registry);
          }
        } finally { await page.detach().catch(() => {}); }
      } else if (action === 'verify') {
        // Flush login cookies and verify the same way the chat will later open Studio.
        await close(id);
        try {
          const page = await open(id, UPLOAD);
          await verifyOwner(registry, account, page);
        } finally { await close(id); }
      } else if (action === 'default') {
        target(id);
        registry.defaultId = id;
        save(registry);
      } else if (action === 'disconnect') {
        await close(id);
        const dir = home(id);
        if (fs.lstatSync(path.join(safePath(dir,'profile'), 'SingletonLock'), {throwIfNoEntry:false})) {
          throw problem('Cierra la ventana de Chrome de esta cuenta y vuelve a intentarlo.');
        }
        registry.accounts = registry.accounts.filter(a => a.id !== id);
        if (registry.defaultId === id) registry.defaultId = null;
        save(registry);
        fs.rmSync(dir, {recursive:true, force:true});
      } else throw problem('Acción no disponible.', 400);
      return {accountId:id, tiktok:status()};
    });
  }

  function plan(projectId, account) {
    const files = assets(projectId);
    const {id, handle} = target(account);
    const key = createHash('sha256').update(handle + ':' + files.sha).digest('hex');
    const receipt = safePath(safePath(root,'receipts'), key + '.json');
    return {files, id, handle, receipt};
  }
  function describe(projectId, account) {
    const {files, id, handle, receipt} = plan(projectId, account);
    return {projectId, accountId:id, handle, episode:files.episode, sha:files.sha, coverSha:files.coverSha,
      caption:files.caption, aiGenerated:true, receipt:core.read(receipt)};
  }
  async function post(projectId, account, sha, retryAt) {
    if (!handlePattern.test(account)) throw problem('Indica el usuario de TikTok verificado en el plan.');
    return locked(async registry => {
      const {files, id, handle, receipt} = plan(projectId, account);
      if (sha !== files.sha) throw problem('La entrega cambió. Vuelve a comprobar el proyecto.');
      const previous=core.read(receipt);
      const captionSha=createHash('sha256').update(files.caption).digest('hex');
      if(retryAt!==undefined && (!previous || previous.status!=='unconfirmed' || previous.attemptedAt!==retryAt ||
          !(Date.now()-Date.parse(retryAt)>120000) || previous.handle!==handle || previous.projectId!==projectId ||
          previous.sha!==sha || previous.coverSha!==files.coverSha || previous.episode!==files.episode ||
          (previous.captionSha && previous.captionSha!==captionSha))) throw problem('Reintento no válido o todavía pendiente. Consulta el plan actualizado.');
      if (fs.existsSync(receipt) && !retryAt) throw problem('Ya se intentó publicar este video en ' + handle + '. Comprueba el registro antes de repetir.');
      const owner = registry.accounts.find(a => a.id === id);
      try {
        const page = await open(id, UPLOAD);
        await verifyOwner(registry, owner, page);
        const reconcile=async()=>{
          const listing=await inspect(browsers.get(id),handle,files.caption,retryAt);
          if(listing.url){
            const found={...previous,status:'submitted',url:listing.url,confirmedAt:new Date().toISOString()};
            core.atomic(receipt,found);
            return found;
          }
          if(!listing.latest)throw problem('No se pudo verificar la lista de TikTok.');
        };
        if(retryAt){
          const found=await reconcile();
          if(found)return found;
        }
        const prepared = await prepare(page, files);
        if (!prepared.videoSelected || !prepared.captionFilled || !prepared.coverApplied || !prepared.aiEnabled) {
          throw problem('No se publicó. No se pudo verificar el video, la descripción, la portada o la etiqueta de IA.');
        }
        const info = {projectId, episode:files.episode, handle, sha, coverSha:files.coverSha, aiGenerated:true,
          status:'unconfirmed',captionSha};
        if(retryAt){
          const {history=[],...prior}=previous;
          info.history=[...history,prior];
        }
        // Persist intent BEFORE the irreversible click, even if Chrome or the network then fails.
        const reserve = async (check) => {
          await verifyOwner(registry, owner, page, true);
          const current = assets(projectId, sha);
          if (current.coverSha !== files.coverSha || current.caption !== files.caption || current.sha !== files.sha) {
            throw problem('La entrega cambió durante la carga. No se publicó.');
          }
          if(retryAt){
            if(await reconcile())throw problem('Studio ya muestra el video. Se canceló el reintento.');
            await page.send('Page.bringToFront');
            if(JSON.stringify(core.read(receipt))!==JSON.stringify(previous))throw problem('El registro cambió.');
          }
          if (check) await check();
          info.attemptedAt = new Date().toISOString();
          fs.mkdirSync(path.dirname(receipt), {recursive:true, mode:0o700});
          if(retryAt)core.atomic(receipt,info);
          else fs.writeFileSync(receipt, JSON.stringify(info), {flag:'wx', mode:0o600});
        };
        const result = await publish(page, files, handle, reserve, prepared.coverPreview);
        if (!result?.confirmed || !fs.existsSync(receipt)) throw problem('TikTok no confirmó el envío. No se volverá a pulsar Publicar.');
        const record = {...info, status:'submitted', confirmedAt:new Date().toISOString()};
        if (result.url) record.url = result.url;
        core.atomic(receipt, record);
        return record;
      } finally { await close(id); }
    });
  }
  return {status, act, describe, post, closeAll:() => Promise.all([...browsers.keys()].map(close))};
}
const studio = createTikTok({root:core.cfg.tiktokRuntimeRoot, chrome:core.cfg.flowChromeExecutable});
module.exports = { studio, createTikTok, packageFor, inspectStudio, ownProfile, validId };
