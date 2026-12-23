'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {createTikTok, studio} = require('../packages/core/tiktok.cjs');
const {handleFabricaRequest} = require('../packages/core/http.cjs');

const sha = 'a'.repeat(64);
const ready = {videoSelected:true, captionFilled:true, coverApplied:true, aiEnabled:true};
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-test-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const data = {who:'@demo_studio', profiles:[], modes:[], uploads:0, posts:0, prepared:ready, confirmed:true,
    package:{episode:'demo',sha,coverSha:'b'.repeat(64),caption:'Descripción #IA'}};
  const options = {root, chrome:process.execPath,
    launch:async ({profileDir,headless})=>{
      data.profiles.push(profileDir);
      data.modes.push(headless);
      return {conn:{closed:false}, close:async()=>{}, attachPage:async()=>({
        send:async()=>{},detach:async()=>{},
      })};
    },
    verify:async()=>data.who,
    assets:()=>({...data.package}),
    prepare:async()=>{data.uploads++; return data.prepared;},
    publish:async(page,files,handle,reserve)=>{
      assert.equal(handle,data.who);
      await reserve();
      data.posts++;
      return {confirmed:data.confirmed};
    }
  };
  const tt = createTikTok(options);
  async function add(who){
    data.who=who;
    const {accountId}=await tt.act('login');
    await tt.act('verify',accountId);
    return accountId;
  }
  return {tt, data, add, root, options};
}

test('TikTok mantiene perfiles separados y el destino persiste sin publicar',async t=>{
  const {tt,data,add,options}=fixture(t);
  const first=await add('@demo_studio'), second=await add('@segunda');
  assert.equal(tt.status().defaultId, first);
  assert.deepEqual(data.modes,[false,true,false,true]);
  assert.equal(data.profiles[0],data.profiles[1]);
  assert.notEqual(data.profiles[0],data.profiles[2]);
  assert.equal(tt.describe('uno','segunda').handle,'@segunda');
  assert.equal(tt.describe('uno').handle,'@demo_studio');
  await tt.act('default',second);
  const reopened=createTikTok(options);
  assert.equal(reopened.describe('uno').handle,'@segunda');
  assert.equal(reopened.describe('uno','@demo_studio').accountId,first);
  assert.equal(reopened.status().defaultId,second);
  assert.equal(data.uploads,0);
  assert.equal(data.posts,0);
  await reopened.act('disconnect',second);
  assert.equal(reopened.status().defaultId,null);
  assert.throws(()=>reopened.describe('uno'),/Verifica/);
  assert.equal(reopened.describe('uno',first).handle,'@demo_studio');
  data.who='@demo_studio';
  await reopened.act('verify', first);
  assert.equal(reopened.status().defaultId, null);
  assert.ok(fs.existsSync(data.profiles[0]));
  assert.ok(!fs.existsSync(data.profiles[2]));
});

test('TikTok rechaza pendientes, duplicados, enlaces y cambios de identidad antes de enviar',async t=>{
  const {tt,data,add,root}=fixture(t);
  const first=await add('@demo_studio');
  const {accountId:other}=await tt.act('login');
  await assert.rejects(tt.act('default',other), /Verifica/);
  await assert.rejects(tt.act('verify',other), /ya está/);
  await assert.rejects(tt.act('disconnect','../'), /no encontrada/);
  await assert.rejects(tt.post('uno','@otra',sha), /Verifica/);
  await assert.rejects(tt.post('uno','@demo_studio','b'.repeat(64)), /cambió/);
  data.who='@distinta';
  await assert.rejects(tt.post('uno','@demo_studio',sha), /otra cuenta/);
  assert.equal(tt.status().accounts[0].connected,false);
  assert.equal(data.uploads,0);
  assert.equal(data.posts,0);
  fs.rmSync(path.join(root,first,'profile'),{recursive:true});
  fs.symlinkSync(path.join(root,other),path.join(root,first,'profile'));
  await assert.rejects(tt.act('disconnect',first), /Perfil/);
  assert.ok(fs.existsSync(path.join(root,other)));
});

test('TikTok exige cuatro comprobaciones y bloquea clics duplicados aun tras perder confirmación',async t=>{
  const {tt,add,data,options}=fixture(t);
  await add('@demo_studio');
  for (const field of Object.keys(ready)) {
    data.prepared={...ready,[field]:false};
    await assert.rejects(tt.post('uno','@demo_studio',sha),/No se publicó/);
  }
  assert.equal(data.posts,0);
  data.prepared=ready;
  data.confirmed=false;
  await assert.rejects(tt.post('uno','@demo_studio',sha),/no confirmó/);
  const again=createTikTok(options);
  assert.equal(again.describe('uno').receipt.status,'unconfirmed');
  await assert.rejects(again.post('uno','@demo_studio',sha),/Ya se intentó/);
  assert.equal(data.posts,1);
  await add('@segunda');
  data.confirmed=true;
  assert.equal((await tt.post('uno','@segunda',sha)).status,'submitted');
  assert.equal(data.modes.at(-1),true);
  assert.equal(tt.describe('uno').handle,'@demo_studio');
  assert.equal(data.posts,2);
  await assert.rejects(tt.post('uno','@segunda',sha),/Ya se intentó/);
});

test('TikTok vuelve a comprobar entrega e identidad al terminar la carga',async t=>{
  const {add, data, options}=fixture(t);
  await add('@demo_studio');
  const changed=createTikTok({...options,prepare:async()=>{
    data.package.coverSha='d'.repeat(64);
    return ready;
  }});
  await assert.rejects(changed.post('uno','@demo_studio',sha),/cambió durante/);
  const switched=createTikTok({...options,verify:async(browser,page,editing)=>editing?'@otra':'@demo_studio'});
  await assert.rejects(switched.post('uno','@demo_studio',sha),/otra cuenta/);
  assert.equal(switched.status().accounts[0].connected,false);
  assert.equal(data.posts,0);
});

test('TikTok solo ofrece gestión de cuentas por HTTP local',async t=>{
  const server=http.createServer(async(req,res)=>{
    if(!await handleFabricaRequest(req,res))res.writeHead(404).end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const request=async(action,body={},site=origin)=>fetch(origin+'/api/fabrica/tiktok/'+action,{
    method:'POST', headers:{origin:site,'Content-Type':'application/json'},body:JSON.stringify(body),
  });
  const original=studio.act;
  t.after(()=>{studio.act=original;});
  const called=[];
  studio.act=async(action,id)=>{called.push([action,id]); return {tiktok:{accounts:[]}};};
  assert.equal((await request('publish')).status,404);
  assert.equal((await request('prepare')).status,404);
  assert.equal((await request('login',{},'https://otra.test')).status,403);
  assert.equal((await request('login',{profileDir:'/tmp'})).status,400);
  assert.equal((await request('verify',{id:'../test'})).status,400);
  assert.equal((await request('login')).status,200);
  assert.deepEqual(called,[['login',undefined]]);
});

const {fillEditor,submit}=require('../packages/core/tiktok-editor.cjs');
const {createControls}=require('../packages/core/tiktok-ui.cjs');

async function withEditor(t, html, check) {
  const {flowChromeExecutable:chromeExecutable}=require('../packages/core/config.cjs');
  if(!chromeExecutable || !fs.existsSync(chromeExecutable))return t.skip('Chrome local no disponible');
  const {launchFlowBrowser}=require('../packages/core/flow/cdp.cjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'tt-editor-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const browser=await launchFlowBrowser({profileDir:path.join(root,'chrome'),chromeExecutable});
  try {
    const page=await browser.attachPage();
    const url='https://www.tiktok.com/tiktokstudio/upload';
    // Intercept the entire page before navigation. No request is continued to TikTok.
    browser.conn.on('Fetch.requestPaused',({requestId,request})=>{
      const response=request.url===url?{responseCode:200,body:Buffer.from(html).toString('base64'),
        responseHeaders:[{name:'Content-Type',value:'text/html; charset=utf-8'}]}:{responseCode:404};
      page.send('Fetch.fulfillRequest',{requestId,...response}).catch(()=>{});
    });
    await page.send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]});
    await page.goto(url);
    const files={video:path.join(root,'demo.mp4'),cover:path.join(root,'demo.png'),caption:'Un día distinto #IA #edición'};
    fs.writeFileSync(files.video,'video');
    fs.writeFileSync(files.cover,'portada');
    await check(page,files);
  }finally{await browser.close();}
}

test('TikTok Studio en Chrome aislado rellena el editor y exige la misma portada antes de enviar',async t=>{
    const html=`<!doctype html><meta charset="utf-8"><header><a href="/@demo">@demo</a></header>
      <input type="file" accept="video/*" onchange="document.querySelector('main').hidden=false">
      <main hidden><textarea name="caption">candidate.mp4</textarea>
      <div class="cover"><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAUEBA=="></div>
      <button onclick="document.querySelector('dialog').showModal()">Editar portada</button>
      <dialog role="dialog"><h3>Editar portada</h3><input type="file" accept="image/png">
      <button onclick="document.querySelector('img').src='data:image/gif;base64,R0lGODlhAQABAIAAAAABBA==';this.parentNode.close()">Guardar</button></dialog>
      <button onclick="document.querySelector('label').hidden=false">Mostrar más</button>
      <label hidden>Contenido generado por IA<input type=checkbox></label>
      <button onclick="this.setAttribute('role','status');this.innerText='Tu video se ha publicado';window.posted=true">Publicar</button></main>`;
  await withEditor(t,html,async(page,files)=>{
    const state=await fillEditor(page,files);
    for(const field of Object.keys(ready))assert.equal(state[field],true,field);
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('input[type=file]')].map(input=>input.files[0].name)),['demo.mp4','demo.png']);
    let attempts=0;
    const reserve=()=>{attempts++;};
    await assert.rejects(submit(page,files,'@demo',reserve,'otra portada'),/portada/);
    assert.equal(attempts,0);
    assert.equal(await page.evaluate(()=>!!window.posted),false);
    assert.equal((await submit(page,files,'@demo',reserve,state.coverPreview)).confirmed,true);
    assert.equal(attempts,1);
    assert.equal(await page.evaluate(()=>window.posted),true);
  });
});

test('TikTok admite saltos de línea colapsados antes de los hashtags y detecta cambios en el texto',async t=>{
  const html=`<!doctype html><meta charset="utf-8"><header><a href="/@demo">@demo</a></header>
    <input type=file accept="video/*">
    <textarea name="caption" oninput="viewer.textContent=this.value; counter.textContent=this.value.length"></textarea>
    <div class="word-count"><span id=counter>0</span></div>
    <div class="meta-data-top"><div class=caption id=viewer></div></div>
    <div class=cover><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAUEBA=="></div>
    <button onclick="picture.showModal()">Editar portada</button>
    <dialog id=picture><h3>Editar portada</h3><input type=file accept="image/png">
      <button onclick="document.querySelector('img').src='data:image/gif;base64,R0lGODlhAQABAIAAAAABBA==';picture.close()">Guardar</button></dialog>
    <label>Contenido generado por IA<input type=checkbox></label>
    <button onclick="window.posted=true">Publicar</button>`;
  await withEditor(t,html,async(page,files)=>{
    files.caption='Una historia 🎅🎁\n\n#PapáNoel #Navidad';
    const state=await fillEditor(page,files);
    assert.equal(state.captionFilled,true);
    assert.equal(await page.evaluate(()=>viewer.innerText),'Una historia 🎅🎁 #PapáNoel #Navidad');
    const reserve=async check=>{
      await page.evaluate(()=>{viewer.textContent=viewer.textContent.replace('#Navidad','#Cuentos');});
      await check();
    };
    await assert.rejects(submit(page,files,'@demo',reserve,state.coverPreview),/descripción/);
    assert.equal(await page.evaluate(()=>!!window.posted),false);
  });
});

test('TikTok Studio en segundo plano resuelve avisos, Draft, controles renombrados y confirmación de IA',async t=>{
  const html=`<!doctype html><meta charset="utf-8"><header><a href="/@demo">@demo</a></header>
    <input type=file accept=".mp4" onchange="uploads++; main.hidden=false; checks.showModal()">
    <main id=main hidden>
      <div class="public-DraftEditor-content" contenteditable=true role=combobox>candidate</div>
      <div class="word-count"><span>9</span>/4000</div>
      <div class="meta-data-top"><div class=caption></div></div>
      <section data-e2e="cover_container"><img class=cover-image src="data:image/gif;base64,R0lGODlhAQABAIAAAAUEBA==">
        <div class=edit-container onclick="picture.showModal()">Edit cover</div></section>
      <dialog id=picture><h3>Edit cover</h3><input type=file accept="image/png">
        <button onclick="document.querySelector('img').src='data:image/gif;base64,R0lGODlhAQABAIAAAAABBA==';picture.close();tour.hidden=false">Save</button>
      </dialog>
      <div hidden id=tour class=react-joyride__tooltip aria-modal=true><h3>New editing features added</h3>
        <button onclick="tour.hidden=true">Got it</button></div>
      <button aria-label="Ajustes avanzados" onclick="opts.hidden=false"></button>
      <section hidden id=opts>
        <label>Audience control<input type=checkbox role=switch id=age onchange="wrong++"></label>
        <div>Contenido sintético<div><div><div><span><span>
          <input id=aigc type=checkbox role=switch aria-hidden=true onchange="aigc.checked=false;aiDialog.showModal()">
        </span></span></div></div></div></div>
      </section>
      <dialog id=checks role=dialog><h3>Turn on automatic content checks?</h3>Music copyright check
        <button onclick="checks.close()">Cancel</button><button onclick="wrong++">Turn on</button></dialog>
      <dialog role=dialog id=aiDialog><div class=modal-content><h3>Labeling AI-generated content</h3>
        Creators should label content that’s completely AI-generated.</div>
        <button onclick="wrong++">Not now</button><button onclick="aigc.checked=true;aiDialog.close()">Turn on</button></dialog>
      <button aria-label="Publicar" onclick="if(!event.isTrusted)wrong++;posts++;confirmPost.showModal()"></button>
      <dialog id=confirmPost><h3>Continue to post?</h3>
        We're still checking your video for potential issues. Do you want to continue posting before the check is complete?
        <button onclick="wrong++">Cancel</button>
        <button onclick="if(!event.isTrusted)wrong++;confirmPost.close();success.innerText='Tu video se ha publicado'">Post now</button>
      </dialog><div id=success role=status></div>
    </main>
    <script>
      let wrong=0,uploads=0,posts=0;
      const editor=document.querySelector('[contenteditable]');
      editor.onpaste=()=>wrong++;
      editor.oninput=e=>{
        if (!e.isTrusted) wrong++;
        const text=editor.innerText;
        editor.innerText=text+text.slice(text.indexOf('#'));
        document.querySelector('.word-count span').innerText=String(text.length);
        document.querySelector('.caption').innerText=text;
      };
    </script>`;
  await withEditor(t,html,async(page,files)=>{
    const choices=[];
    const choose=async(goal,labels,context)=>{
      choices.push([labels,context.stage]);
      assert.ok(!labels.some(x=>/audience|publicar|turn on/i.test(x)));
      return labels.findIndex(label=>/sintético|avanzados/.test(label));
    };
    const state=await fillEditor(page,files,choose);
    for(const field of Object.keys(ready))assert.equal(state[field],true,field);
    assert.ok(choices.some(([labels])=>labels.includes('contenido sintético')));
    assert.ok(choices.some(([labels])=>labels.includes('ajustes avanzados')));
    assert.deepEqual(await page.evaluate(()=>[uploads,wrong,posts,aigc.checked,age.checked]),[1,0,0,true,false]);
    const modelCalls=choices.length;
    await page.evaluate(()=>{
      const tip=document.createElement('dialog');
      tip.innerHTML='<h3>Nuevas herramientas</h3><button onclick="this.parentElement.close()">Entendido</button>';
      document.body.append(tip);
      tip.showModal();
    });
    let attempts=0;
    const reserve=async check=>{await check();attempts++;};
    const result=await submit(page,files,'@demo',reserve,state.coverPreview);
    assert.equal(result.confirmed,true);
    assert.equal(choices.length,modelCalls);
    assert.equal(attempts,1);
    assert.deepEqual(await page.evaluate(()=>[uploads,wrong,posts]),[1,0,1]);
  });
});

test('TikTok evalúa el diálogo actual, rechaza una elección obsoleta y conserva los ajustes sensibles',async t=>{
  const html=`<meta charset="utf-8"><dialog open><h3>Descubre nuestro editor de video</h3>
    <button onclick="wrong++">Activar</button><button onclick="this.parentElement.close()">Más tarde</button>
    </dialog><script>let wrong=0</script>`;
  await withEditor(t,html,async(page)=>{
    let model=0;
    const ui=createControls(page,async(goal,labels,ctx)=>{
      assert.deepEqual(labels,['más tarde']);
      assert.match(ctx.dialog,/descubre nuestro editor/);
      assert.equal(ctx.stage,'descripción');
      model++;
      return 0;
    });
    await ui.settle('descripción');
    assert.equal(model,1);
    assert.equal(await page.evaluate(()=>wrong),0);
    await page.evaluate(()=>document.querySelector('dialog').showModal());
    const stale=createControls(page,async()=>{
      await page.evaluate(()=>{document.querySelector('h3').innerText='Confirmar cambio de audiencia';});
      return 0;
    });
    await assert.rejects(stale.settle('envío'),/decisión adicional/);
    assert.ok(await page.evaluate(()=>document.querySelector('dialog').open));
    for (const [title,error] of [['Confirma las condiciones del servicio',/decisión adicional/],
        ['Verifica tu identidad',/humana/],['Descartar borrador',/decisión adicional/],
        ['Label AI-generated content for all future posts',/decisión adicional/]]) {
      await page.evaluate(title=>{document.querySelector('h3').innerText=title;},title);
      await assert.rejects(ui.settle('ai'),error);
    }
    assert.equal(model,1);
    assert.equal(await page.evaluate(()=>wrong),0);
    await page.evaluate(()=>{
      document.querySelector('dialog').close();
      document.body.insertAdjacentHTML('beforeend',
        '<label>AI-generated music<input type=checkbox onchange="wrong++"></label>'+
        '<label>AI-generated content for all posts<input type=checkbox onchange="wrong++"></label>'+
        '<span id=ai-label>Contenido generado con IA</span><button role=switch aria-labelledby=ai-label aria-checked=true onclick="wrong++"></button>');
    });
    assert.equal(await ui.use('ai'),true);
    assert.equal(await page.evaluate(()=>wrong),0);
    assert.equal(model,1);
  });
});

test('TikTok limita la captura al gráfico del aviso y rechaza botones tapados',async t=>{
  await withEditor(t,`<dialog open><canvas width=160 height=90></canvas>
    <button onclick="this.parentElement.close()">Cerrar</button></dialog>
    <button onclick="wrong++">Mostrar más</button>
    <script>let wrong=0</script>`,async page=>{
    const ui=createControls(page,async(goal,labels,context)=>{
      const png=Buffer.from(context.graphic,'base64');
      assert.equal(png.readUInt32BE(16),160);
      assert.equal(png.readUInt32BE(20),90);
      return labels.indexOf('cerrar');
    });
    assert.equal(await ui.settle('afterPost'),'page');
    await page.evaluate(()=>document.body.insertAdjacentHTML('beforeend',
      '<div style="position:fixed;inset:0;background:white;z-index:999"></div>'));
    assert.equal(await ui.use('more',{timeout:50}),false);
    assert.equal(await page.evaluate(()=>wrong),0);
  });
});

test('Reintento vinculado al registro, con doble comprobación e historial',async t=>{
  const {tt,data,add,root,options}=fixture(t);
  await add('@demo_studio');
  data.confirmed=false;
  const args=['uno','@demo_studio',sha];
  await assert.rejects(tt.post(...args));
  const file=path.join(root,'receipts',fs.readdirSync(path.join(root,'receipts'))[0]);
  const ts=new Date(Date.now()-300000).toISOString();
  fs.writeFileSync(file,JSON.stringify({...tt.describe('uno').receipt,attemptedAt:ts}));
  data.confirmed=true;
  let checks=0;
  const next=createTikTok({...options,inspect:async()=>{checks++;return {latest:'other'};}});
  const receipt=await next.post(...args,ts);
  assert.equal(checks,2);
  assert.equal(receipt.history[0].attemptedAt,ts);
  await assert.rejects(next.post(...args,ts));
  assert.equal(data.posts,2);
});

test('Si Studio ya muestra la publicación se resuelve sin cargar de nuevo',async t=>{
  const {tt,data,add,root,options}=fixture(t);
  await add('@demo_studio');
  data.confirmed=false;
  const args=['uno','@demo_studio',sha];
  await assert.rejects(tt.post(...args));
  const file=path.join(root,'receipts',fs.readdirSync(path.join(root,'receipts'))[0]);
  const ts=new Date(Date.now()-300000).toISOString();
  fs.writeFileSync(file,JSON.stringify({...tt.describe('uno').receipt,attemptedAt:ts}));
  const url='https://www.tiktok.com/@demo_studio/video/123';
  const next=createTikTok({...options,inspect:async()=>({url})});
  assert.equal((await next.post(...args,ts)).url,url);
  assert.equal(data.uploads,1);
  assert.equal(data.posts,1);
});
