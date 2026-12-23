'use strict';
const path = require('node:path');
const { execFile } = require('node:child_process');
const { sleep } = require('./flow/cdp.cjs');

async function waitUntil(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  do {
    const value = await fn();
    if (value) return value;
    await sleep(350);
  } while (Date.now() < end);
  return null;
}

// The model gets a bounded dialog excerpt, current step, roles and candidate
// labels. It cannot operate Chrome or authorize a post or a change of audience.
async function astra(task, labels, context = {}) {
  return new Promise(resolve => {
    const child = execFile('python3', [path.join(__dirname, '../../scripts/workflows/tiktok_controls.py')],
      { timeout: 55000, maxBuffer: 4096 }, (err, out) => {
        const index = Number(out);
        resolve(!err && out.trim() && Number.isInteger(index) && index >= 0 && index < labels.length ? index : -1);
      });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({task, labels, context}));
  });
}

// Serialized into the Studio document. Every action re-reads its scope and control
// so that a recommendation for a stale dialog cannot activate its replacement.
function observe(task, selection, locate) {
  if (location.origin !== 'https://www.tiktok.com' || !/^\/tiktokstudio\/upload\/?$/.test(location.pathname))
    return {kind:'navigation'};
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' &&
    !el.closest('[hidden],[inert],[aria-hidden=true]:not(input)');
  const norm = s => (s || '').replace(/\s+/g,' ').trim().toLowerCase();
  const accessible = el => norm(el.getAttribute('aria-label') ||
    (el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id=>document.getElementById(id)?.textContent).join(' ') ||
    el.title || el.getAttribute('alt') || el.querySelector('svg title')?.textContent);
  const label = el => norm(el.innerText) || accessible(el) ||
    norm(el.getAttribute('data-e2e')?.replace(/[-_]+/g,' ').replace(/ button$/i,''));
  const ai = /generad[oa] (?:por |con )?(?:ia|inteligencia artificial)|ai[- ]generated|contenido de ia|creado con ia/;
  const cover = /cover|portada|thumbnail|miniatura/;
  const dialogs = [...document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true],'+
    '[class*="modal-content" i],[class*="modal__content" i],.TUXModal,.react-joyride__tooltip,'+
    '[role=tooltip],[data-e2e*="onboarding"],[popover]:popover-open')].filter(el =>
      visible(el) && (!el.matches('[role=tooltip]') || el.querySelector('button,[role=button]')));
  // Prefer the actual foremost surface over the last node in document order.
  const top = dialogs.filter(el=>{
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
  }).at(-1) || dialogs.at(-1);
  const modal = top?.closest('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true],.TUXModal') || top;
  const scope = modal || document;
  const message = norm([modal?.innerText,modal?.getAttribute('aria-label'),
    ...Array.from(modal?.querySelectorAll('img[alt]') || [],img=>img.alt)].filter(Boolean).join(' '));
  const title = norm(modal?.querySelector('h1,h2,h3,[role=heading]')?.innerText || modal?.innerText?.split('\n')[0]);
  const automatic = /automatic (?:content )?checks?|(?:comprobaciones|revisiones|verificaciones) autom[aá]ticas/.test(message);
  const tour = /new (?:editing )?features?|what.s new|quick tour|novedades|nuevas? (?:funciones|herramientas)|visita guiada/.test(message);
  const accountWide = /all (?:future )?(?:posts|videos)|todos (?:tus |los )?v[ií]deos|todas (?:tus |las )?publicaciones|by default|por defecto|account settings|ajustes de (?:la )?cuenta/;
  let kind = 'page';
  if ([...document.querySelectorAll('iframe[src*="captcha" i],[id*="captcha" i],[data-e2e=login-button]')].some(visible) ||
      /captcha|verify (?:your identity|you are human)|verifica tu identidad|inicia sesi[oó]n|log in|sign in|verification code/.test(message)) kind='auth';
  else if (modal) {
    if (/terms (?:of|and)|condiciones|consent|privacy|privacidad|cookies|audience|audiencia|who can see|qui[eé]n puede ver|promot(?:e|ion)|pago|payment|delete|eliminar|discard|descartar|schedule|programar|publish|publicar|post now|violaci[oó]n|infracci[oó]n/.test(message)) kind='protected';
    else if (automatic) kind='optional';
    else if (accountWide.test(message)) kind='protected';
    else if (ai.test(title) && /label|etiquet|marcar|identificar/.test(message)) kind='aiConfirm';
    else if (cover.test(title) || (cover.test(message) && modal.querySelector('input[type=file]'))) kind='cover';
    else if (/copyright|derechos de autor|violation|restriction|restringid/.test(message)) kind='protected';
    else kind=tour?'tour':'notice';
  }
  // Only an explicit, standalone confirmation of this same post can continue the submission.
  if (task==='afterPost' && modal && kind!=='auth' &&
      (message.replace(/’/g,"'").replace(/cancel\s*post now$/, 'cancel post now')==="continue to post? we're still checking your video for potential issues. do you want to continue posting before the check is complete? cancel post now" ||
      /^(?:post (?:this )?video now|publish (?:this )?video now|¿?publicar (?:este |el )?v[ií]deo ahora)\? (?:cancel|cancelar)\s*(?:post now|publish now|publicar ahora)$/.test(message)))
    kind='confirmPost';
  const result = {kind, text:message.slice(0,480), choices:[]};
  if (['auth','protected'].includes(kind)) return result;
  if (task==='popup' || task==='afterPost') {
    const image = modal && [...modal.querySelectorAll('img,canvas')].find(el=>{
      const r=el.getBoundingClientRect();
      return visible(el) && r.width>=100 && r.height>=60 && r.left>=0 && r.top>=0 &&
        r.right<=innerWidth && r.bottom<=innerHeight && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;
    });
    if (image && kind==='notice') {
      const {x,y,width,height}=image.getBoundingClientRect();
      result.graphic={x:x+scrollX,y:y+scrollY,width,height,scale:Math.min(1,640/width,480/height)};
    }
  }
  const popup = task === 'popup' || task === 'afterPost';
  if (popup && ['page','cover'].includes(kind)) return result;
  if (!popup && kind !== (['local','apply'].includes(task)?'cover':'page')) return result;
  const toggle = '[role=switch],input[type=checkbox],[role=checkbox],button[aria-pressed]';
  const buttons = 'button,[role=button],[role=tab],label,[role=menuitem]';
  const selector = task==='ai' ? toggle : popup ? buttons :
    buttons+',[data-e2e*="cover"],[class*="cover" i],[class*="more" i],[class*="edit-container" i],[aria-expanded]';
  const exact = {
    cover:/^(edit cover|editar portada|seleccionar portada|select cover|cambiar portada|change cover)$/,
    local:/^(subir|cargar|upload|upload cover|subir portada|upload from device|subir desde el dispositivo|subir imagen)$/,
    apply:/^(guardar|save|apply|aplicar|confirmar|confirm|listo|done|aceptar)$/,
    more:/^(mostrar m[aá]s|ver m[aá]s|m[aá]s opciones|show more|see more|more options|more settings|m[aá]s ajustes)$/,
    ai,
  };
  const related = {cover,local:/subir|upload|cargar|device|dispositivo|archivo|file|computer|equipo/,
    more:/opciones|ajustes|settings|m[aá]s|more|advanced|avanzad|details|detalles|preferences|preferencias/,
    apply:/guardar|save|actualizar|usar|use |aplicar|apply|listo|done|confirm|finish|finalizar/,
    ai:/\bia\b|\bai\b|\baigc\b|artificial|sint[eé]tic|synthetic/};
  const dismiss = /^(close|cerrar|not now|ahora no|skip|omitir|later|m[aá]s tarde|no gracias|no thanks|dismiss|maybe later|quiz[aá]s despu[eé]s|skip tour|saltar tutorial|no, thanks|×)$/;
  const candidates = [];
  for (const el of scope.querySelectorAll(selector)) {
    if (!visible(el) || el.closest('a[href]') || (el.matches('button') && el.form && el.type==='submit')) continue;
    let name = label(el), checked = null;
    if (task==='ai') {
      name = norm(el.labels?.[0]?.innerText) || accessible(el) || norm(el.innerText);
      for (let n=el.parentElement; !name && n && n!==document.body; n=n.parentElement) {
        if (n.querySelectorAll(toggle).length!==1) break;
        name = norm(n.innerText);
      }
      if (accountWide.test(name) || /\b(music|music[ao]|música|captions?|subt[ií]tulos|effects?|efectos|filtros?|filters?|replies|comments?|comentarios|not generated|no generado)\b/.test(name)) continue;
      const state = el.checked ?? el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed');
      if (!['true','false'].includes(String(state))) continue;
      checked = String(state)==='true';
    }
    if ((el.disabled || el.getAttribute('aria-disabled')==='true') && !checked) continue;
    if (!name || name.length>280 || (kind!=='confirmPost' && /\b(post|publish|publicar|eliminar|delete|programar|schedule|descartar|discard|privacy|privacidad|audience|audiencia|promote|promocionar|payment|consent|terms|condiciones|copyright|age|edad)\b/.test(name))) continue;
    let match;
    if (popup) {
      if (kind==='confirmPost') {
        if (!/^(post now|publish now|publicar ahora)$/.test(name)) continue;
        match=true;
      } else if (kind==='aiConfirm') {
        if (!/^(activar|turn on|enable|confirmar|confirm|habilitar|add label|a[nñ]adir etiqueta|etiquetar|marcar como ia|enable label|activar etiqueta)$/.test(name)) continue;
        match = /^(activar|turn on|enable|confirmar|confirm|habilitar|add label|a[nñ]adir etiqueta)$/.test(name);
      } else {
        if (!dismiss.test(name) && !(kind==='optional' && /^(cancel|cancelar)$/.test(name)) &&
            !(kind==='tour' && /^(got it|entendido|ok|listo|done|finish|finalizar)$/.test(name)) &&
            !(kind==='notice' && /^(got it|entendido|cerrar aviso|skip for now|en otro momento)$/.test(name))) continue;
        match = kind!=='notice';
      }
    } else {
      match = exact[task].test(name);
      if (!match && !related[task].test(name)) continue;
      if (task==='more' && el.getAttribute('aria-expanded')==='true') continue;
    }
    const parent = candidates.findIndex(c=>c.el.contains(el) && c.name===name);
    if (parent>=0) {
      if (candidates[parent].el.matches(buttons) && !el.matches(buttons)) continue;
      candidates.splice(parent,1);
    }
    candidates.push({el,name,exact:match,checked,role:el.getAttribute('role')||el.localName});
  }
  result.choices = candidates.slice(0,16).map(({name,exact,checked,role})=>({name,exact,checked,role}));
  if (!selection) return result;
  if (JSON.stringify(result)!==selection.snapshot) return false;
  const item = candidates[selection.index];
  if (!item) return false;
  if (item.checked || selection.readOnly) return item.checked===true;
  if (!locate) return false;
  item.el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
  const r=item.el.getBoundingClientRect();
  const x=Math.round(r.left+r.width/2), y=Math.round(r.top+r.height/2);
  const hit=document.elementFromPoint(x,y);
  const wrapper=item.el.parentElement;
  const switchFace=task==='ai' && item.el.matches('[role=switch]') &&
    wrapper.querySelectorAll(toggle).length===1 && wrapper.contains(hit) &&
    hit.matches('.Switch__thumb,.Switch__content,.Switch__track');
  return (item.el.contains(hit) || switchFace) && {x,y};
}

// Resolve again after scrolling. Never press through an overlay or act on stale coordinates.
async function clickVisible(page, resolve, ...args) {
  const point = await page.evaluate(resolve,...args,true);
  if (!point || !Number.isFinite(point.x)) return false;
  const current = await page.evaluate(resolve,...args,true);
  if (!current || current.x!==point.x || current.y!==point.y) return false;
  await page.clickPoint(point.x,point.y);
  return true;
}

const goals = {
  ai:'Identificar la etiqueta que indica que este video se creó con IA.',
  aiConfirm:'Confirmar únicamente la etiqueta de contenido generado con IA para este video.',
  cover:'Abrir el editor de portada del video.', local:'Subir una imagen local como portada.',
  apply:'Aplicar la portada elegida al video.', more:'Desplegar los ajustes adicionales del video.',
  notice:'Cerrar un aviso informativo o tutorial sin aceptar ni cambiar nada. Si no es informativo devuelve -1.',
  tour:'Cerrar el recorrido de novedades sin iniciar otra tarea.',
  optional:'Omitir la oferta de comprobaciones automáticas sin modificar la configuración de la cuenta.',
};
const redact = s => s.replace(/https?:\/\/\S+|\S+@\S+|@[\w.]+|\d{5,}/gi,'…');
function createControls(page, choose = astra) {
  const decisions = new Map();
  const dismissed = new Set();
  async function perform(task, state, readOnly, phase) {
    const key = JSON.stringify(state);
    const choices = state.choices;
    if (!choices?.length) return false;
    const matches = choices.filter(x=>x.exact);
    let index = !state.graphic && matches.length===1 ? choices.indexOf(matches[0]) : -1;
    if (state.kind==='confirmPost' && index<0) return false;
    let graphic;
    if (index<0) {
      const goal = goals[['popup','afterPost'].includes(task)?state.kind:task];
      const context = {stage:phase, dialog:redact(state.text), roles:choices.map(c=>c.role)};
      const labels = choices.map(x=>redact(x.name));
      // Only the visible illustration in an ambiguous notice, never the editor or login page.
      if (state.graphic) {
        if (JSON.stringify(await page.evaluate(observe,task))!==key) return false;
        const {data}=await page.send('Page.captureScreenshot',{format:'png',clip:state.graphic});
        if (!data || data.length>2000000) return false;
        graphic=context.graphic=data;
      }
      const cacheKey = JSON.stringify([goal,labels,context]);
      if (!decisions.has(cacheKey)) {
        if (decisions.size>=10) throw Error('TikTok cambió repetidamente de interfaz. Se detuvo la operación.');
        decisions.set(cacheKey,await choose(goal,labels,context));
      }
      index = decisions.get(cacheKey);
    }
    if (!Number.isInteger(index) || index<0 || index>=choices.length) return false;
    const choice={snapshot:key,index,readOnly};
    if (readOnly || choices[index].checked) return await page.evaluate(observe,task,choice) === true;
    if (state.graphic) {
      const {data}=await page.send('Page.captureScreenshot',{format:'png',clip:state.graphic});
      if (data!==graphic) return false;
    }
    return clickVisible(page,observe,task,choice);
  }
  let continued=false;
  async function settle(phase) {
    const task=phase==='afterPost'?'afterPost':'popup';
    const stage = {afterPost:'la confirmación del envío',cover:'la edición de portada',ai:'el etiquetado de IA',video:'la carga del video',
      'descripción':'la edición de la descripción','envío':'la comprobación final'}[phase] || phase;
    for (let i=0;i<10;i++) {
      const state = await page.evaluate(observe,task);
      const kind = state.kind;
      if (kind==='page' || (kind==='cover' && phase==='cover')) return kind;
      if (kind==='navigation' && task==='afterPost') return kind;
      if (kind==='navigation') throw Error('TikTok salió del editor de carga. Revisa la sesión.');
      if (kind==='auth') throw Error('TikTok requiere una comprobación humana. Abre la cuenta en Configuración → TikTok.');
      if (kind==='protected' && phase==='afterPost')console.error('Aviso de Studio',state.text);
      if (kind==='protected' || kind==='cover' || (kind==='aiConfirm' && phase!=='ai'))
        throw Error('TikTok solicita una decisión adicional durante '+stage+'. Se conservaron los ajustes de la cuenta.');
      if (kind==='confirmPost' && continued) throw Error('TikTok volvió a pedir confirmación. No se repetirá.');
      const signature = JSON.stringify(state);
      if (dismissed.has(signature)) throw Error('TikTok volvió a mostrar el mismo aviso. No se repetirá la acción.');
      if (!await perform(task,state,false,phase)) {
        await sleep(350);
        if (JSON.stringify(await page.evaluate(observe,task))!==signature) continue;
        throw Error('No se identificó una opción segura para el aviso de TikTok durante '+stage+'.');
      }
      if (kind==='confirmPost') continued=true;
      dismissed.add(signature);
      if (dismissed.size>8) throw Error('Demasiados avisos consecutivos de TikTok.');
      const changed = await waitUntil(async()=>JSON.stringify(await page.evaluate(observe,task))!==signature,3000);
      if (!changed) throw Error('TikTok no cerró el aviso. No se repetirá la acción.');
    }
    throw Error('El editor no se estabilizó tras los avisos de TikTok.');
  }
  async function use(task,{readOnly=false,timeout=2500}={}) {
    const phase = ['cover','apply','local'].includes(task)?'cover':'ai';
    return !!await waitUntil(async()=>{
      await settle(phase);
      const state = await page.evaluate(observe,task);
      return perform(task,state,readOnly,phase);
    },timeout);
  }
  return {settle,use};
}

module.exports = {createControls,astra,waitUntil,clickVisible};
