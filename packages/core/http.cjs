'use strict';
const fs = require('node:fs');
const path = require('node:path');
const core = require('./projects.cjs');
const flow = require('./flow/index.cjs');
const { studio: tiktok, validId: validTikTokId } = require('./tiktok.cjs');
const { accountOptions, listAccounts, registerAccount, updateAccount, removeAccount } = require('./flow/accounts.cjs');
const { resolveFlowPaths } = require('./flow/state.cjs');

const effortLevels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const reasoningFile = () => path.join(core.cfg.libraryRoot, '.runtime', 'reasoning.json');

function reasoningEffort() {
  const file = reasoningFile();
  if (!fs.existsSync(file)) return 'low';
  try {
    const effort = core.read(file)?.effort;
    return effortLevels.includes(effort) ? effort : null;
  } catch {
    return null;
  }
}

function flowStorage(cfg) {
  try {
    return resolveFlowPaths(accountOptions(undefined, { cfg })).profileDir;
  } catch { return null; } // A broken registry must not hide the other locations.
}

function directoryStatus(dir, writable = true) {
  try {
    if (!dir || !fs.statSync(dir).isDirectory()) return 'unavailable';
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.X_OK | (writable ? fs.constants.W_OK : 0));
    return 'ready';
  } catch (err) {
    return err.code === 'ENOENT' ? 'missing' : 'unavailable';
  }
}

function readStudioStorage(cfg) {
  const paths = {
    projectsRoot: cfg.projectsRoot,
    libraryRoot: cfg.libraryRoot,
    studioData: cfg.studioData,
    voiceRoot: cfg.voiceRoot,
    flowProfileDir: flowStorage(cfg),
  };
  const pathStatus = {};
  for (const [key, dir] of Object.entries(paths)) {
    pathStatus[key] = directoryStatus(dir, key !== 'libraryRoot');
  }
  let temporaryFiles = null;
  try {
    const segments = fs.readdirSync(path.join(cfg.studioData, 'segment_cache'), { withFileTypes: true });
    const data = fs.readdirSync(cfg.studioData, { withFileTypes: true });
    temporaryFiles = segments.filter(entry => entry.isFile()).length +
      data.filter(entry => entry.isFile() && entry.name.startsWith('tmp_')).length;
  } catch { /* An unreadable cache is not an empty cache. */ }
  return { paths, pathStatus, temporaryFiles };
}

function flowStatus({ runtimeRoot, chromeExecutable, profileDir, cooldown, ...status }) {
  // Keep browser paths and the raw provider notice out of account cards.
  if (!cooldown) return { ...status, cooldown: null };
  const { reason, source, until } = cooldown;
  return { ...status, cooldown: { reason, source, until } };
}

function flowSettings() {
  const { defaultId, accounts } = listAccounts({ cfg: core.cfg });
  const rows = accounts.map(({ id, email, backup, flow }) => ({ id, email, backup, flow: flowStatus(flow) }));
  return { flowAccounts: { defaultId, accounts: rows }, flow: rows.find(row => row.id === defaultId).flow };
}

function requireStudioOrigin(req) {
  const { origin, host, 'sec-fetch-site': site } = req.headers;
  const scheme = req.socket?.encrypted ? 'https' : 'http';
  if ((origin && origin !== `${scheme}://${host}`) || (site && !['same-origin', 'none'].includes(site))) {
    throw Object.assign(new Error('Abre la configuración en el mismo estudio.'), { statusCode: 403 });
  }
}

function tikTokStatus() {
  try { return tiktok.status(); }
  catch { return { unavailable:true, accounts:[], defaultId:null }; }
}

async function handleTikTok(req, res, action) {
  try {
    requireStudioOrigin(req);
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(req.headers.host || '') ||
        !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
      return json(res, 403, {error:{message:'Usa el estudio local para conectar TikTok.'}});
    }
    if (action === 'status' && req.method === 'GET') return json(res, 200, {tiktok:tikTokStatus()});
    if (req.method !== 'POST' || action === 'status') return json(res, 405, {error:{message:'Método no permitido.'}});
    if (!req.headers.origin || req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
      return json(res, 403, {error:{message:'Inicia la operación desde el estudio local.'}});
    }
    const body = await readJsonBody(req, 2048);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => k !== 'id') ||
        (!(action === 'login' && body.id === undefined) && !validTikTokId(body.id))) {
      return json(res, 400, {error:{message:'Cuenta de TikTok no válida.'}});
    }
    json(res, 200, await tiktok.act(action, body.id));
  } catch (error) {
    json(res, error.statusCode || 500, { error: { message: error.statusCode ? error.message :
      'No se pudo completar la operación. Revisa la ventana de TikTok en Chrome.' } });
  }
}

async function handleFlowSettings(req, res, action) {
  const options = { cfg: core.cfg };
  let accountId;
  try {
    requireStudioOrigin(req);
    const mutation = action === 'accounts' && ({
      POST: { fields: ['email', 'backup'], apply: registerAccount },
      PATCH: { fields: ['id', 'backup', 'makeDefault'], apply: updateAccount },
      DELETE: { fields: ['id'], apply: removeAccount },
    })[req.method];
    if (req.method !== 'POST' && !mutation) {
      throw Object.assign(new Error('Método no permitido.'), { statusCode: 405 });
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw Object.assign(new Error('Se requiere una solicitud JSON.'), { statusCode: 415 });
    }
    const body = await readJsonBody(req, 2048);
    const fields = {
      accounts: mutation?.fields,
      inspect: ['accountId', 'verifyLive', 'headed'],
      login: ['accountId', 'email', 'timeoutSec'],
    }[action];
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(key => !fields.includes(key)) ||
        ['verifyLive', 'headed'].some(key => key in body && typeof body[key] !== 'boolean') ||
        ('email' in body && (typeof body.email !== 'string' || !body.email.trim())) ||
        ('timeoutSec' in body && (!Number.isSafeInteger(body.timeoutSec) || body.timeoutSec < 1))) {
      throw Object.assign(new Error('Datos de cuenta de Flow inválidos.'), { statusCode: 400 });
    }
    if (mutation) {
      const id = mutation.apply(body, options);
      const result = { ok: true, accountId: id, ...flowSettings() };
      if (req.method === 'DELETE') {
        result.removedAccountId = id;
        result.accountId = result.flowAccounts.defaultId;
      }
      if (body.makeDefault) {
        const flowProfileDir = flowStorage(core.cfg);
        result.paths = { flowProfileDir };
        result.pathStatus = { flowProfileDir: directoryStatus(flowProfileDir) };
      }
      json(res, 200, result);
      return;
    }
    // Pin the account before opening Chrome. A failed login must never show the
    // healthy status of a different profile, even if the default changes.
    const selected = accountOptions(body.accountId, options);
    accountId = selected.accountId;
    if (body.email && body.email.trim().toLowerCase() !== selected.defaultEmail) {
      throw Object.assign(new Error('El correo no coincide con la cuenta seleccionada.'), { statusCode: 400 });
    }
    req.setTimeout?.(0);
    res.setTimeout?.(0);
    if (action === 'inspect') {
      const doctor = await flow.inspectFlowAccount({ accountId, verifyLive: body.verifyLive !== false,
        headed: body.headed === true, overrides: options });
      json(res, 200, { ok: true, accountId, flow: flowStatus(doctor) });
    } else {
      const { ok, email, sessionStatus, liveVerified } = await flow.loginFlowAccount({
        accountId, email: selected.defaultEmail, timeoutSec: body.timeoutSec ?? 300, overrides: options,
      });
      const doctor = flow.readFlowDoctorState(selected);
      json(res, 200, { ok: true, accountId, result: { ok, email, sessionStatus, liveVerified },
        flow: { ...flowStatus(doctor), liveVerified } });
    }
  } catch (error) {
    let status;
    if (accountId) {
      try {
        status = flowStatus(flow.readFlowDoctorState({ ...options, accountId }));
      } catch { /* Return the original error if this profile can no longer be read. */ }
    }
    const message = error.code === 'FLOW_PROFILE_IN_USE' ? 'Cierra el perfil de Chrome de esta cuenta antes de volver a intentarlo.'
      : error.statusCode ? error.message : 'No se pudo verificar esta cuenta de Google Flow.';
    json(res, error.statusCode || 500, {
      accountId, flow: status, error: { message, code: error.code || null },
    });
  }
}

function visualStyleOptions(cfg) {
  const thumbnails = path.join(cfg.studioRoot, 'public', 'style-thumbs');
  return {
    defaultStyle: core.visualStyles.getDefaultStyleId(cfg),
    styles: core.visualStyles.listVisualStyles(cfg).map((style) => ({
      ...style,
      hasThumbnail: /^[a-z0-9][a-z0-9-]{0,48}$/.test(style.id)
        && fs.existsSync(path.join(thumbnails, style.id + '.webp')),
    })),
  };
}
function readVisualSystemCatalog(cfg, styleId) {
  const options = visualStyleOptions(cfg);
  const activeStyle = styleId || options.defaultStyle;
  return {
    ...core.visualStyles.readStylePack(activeStyle, cfg),
    activeStyle,
    ...options,
  };
}
function resolveVisualStylePublicAsset(cfg, rawStyleId, rawRelPath) {
  return core.visualStyles.resolveStylePublicFile(rawStyleId, rawRelPath, cfg);
}
function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes)
      throw Object.assign(new Error('El cuerpo de la solicitud supera el límite permitido.'), {
        statusCode: 413,
      });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('JSON inválido en la solicitud.'), { statusCode: 400 });
  }
}
function streamWithRange(
  req,
  res,
  file,
  contentType,
  { cacheControl = 'no-store', downloadName = null } = {},
) {
  const stat = fs.statSync(file);
  const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
  let start = 0,
    end = stat.size - 1;
  if (range) {
    start = Number(range[1]);
    end = range[2] ? Math.min(Number(range[2]), end) : end;
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': contentType,
    'Content-Length': end - start + 1,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${stat.size}` } : {}),
    ...(downloadName ? { 'Content-Disposition': `attachment; filename="${downloadName}"` } : {}),
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}
async function handleFabricaRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');

  const font = /^\/api\/fabrica\/fonts\/(geist-(?:sans|mono)\.woff2)$/.exec(url.pathname);
  if (font && ['GET', 'HEAD'].includes(req.method)) {
    const file = path.join(core.cfg.libraryRoot, 'fonts', font[1]);
    if (fs.existsSync(file)) streamWithRange(req, res, file, 'font/woff2', { cacheControl: 'max-age=86400' });
    else json(res, 404, { error: { message: 'Fuente no instalada' } });
    return true;
  }

  if (url.pathname === '/api/fabrica/visual-system/save') {
    try {
      if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) {
        json(res, 405, { error: { message: 'Método inválido' } });
        return true;
      }
      const body = await readJsonBody(req);
      core.visualStyles.saveEpisodeStyle(body.id, body.episode, body.replace === true, core.cfg, body.draft === true);
      json(res, 200, readVisualSystemCatalog(core.cfg, body.id));
    } catch (e) {
      json(res, e.statusCode || 400, { error: { message: e.message } });
    }
    return true;
  }
  if (url.pathname === '/api/fabrica/visual-system') {
    try {
      if (req.method !== 'GET') {
        json(res, 405, { error: { message: 'Método no permitido.' } });
        return true;
      }
      const requestedStyle = url.searchParams.get('style') || null;
      json(res, 200, readVisualSystemCatalog(core.cfg, requestedStyle));
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  if (url.pathname === '/api/fabrica/visual-system/active-style') {
    try {
      if (req.method !== 'PUT') {
        json(res, 405, { error: { message: 'Método no permitido.' } });
        return true;
      }
      const body = await readJsonBody(req);
      const styleId = String(body?.styleId || body?.style || '').trim();
      core.visualStyles.setDefaultVisualStyle(styleId, core.cfg);
      json(res, 200, readVisualSystemCatalog(core.cfg, styleId));
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  const visualStyleMatch = url.pathname.match(/^\/api\/fabrica\/visual-styles\/([^/]+)\/(.+)$/);
  if (visualStyleMatch) {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        json(res, 405, { error: { message: 'Método no permitido.' } });
        return true;
      }
      let styleId, relFile;
      try {
        styleId = decodeURIComponent(visualStyleMatch[1]);
        relFile = decodeURIComponent(visualStyleMatch[2]);
      } catch {
        json(res, 400, { error: { message: 'Ruta codificada inválida.' } });
        return true;
      }
      const resolved = resolveVisualStylePublicAsset(core.cfg, styleId, relFile);
      streamWithRange(req, res, resolved.file, resolved.contentType, { cacheControl: 'no-cache' });
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  if (url.pathname === '/api/fabrica/editorial') {
    try {
      if (req.method !== 'GET') {
        json(res, 405, { error: { message: 'Método no permitido.' } });
        return true;
      }
      const sync = url.searchParams.get('sync') === '1';
      const minutes = url.searchParams.get('minutes');
      const pillar = url.searchParams.get('pillar');
      const topic = url.searchParams.get('topic');
      json(
        res,
        200,
        core.editorial.buildEditorialContext({ minutes, pillar, topic, sync }, { cfg: core.cfg }),
      );
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  if (url.pathname === '/api/fabrica/editorial/style') {
    try {
      if (req.method === 'GET') {
        json(res, 200, { ok: true, styleProfile: core.editorial.readStyleProfile({ cfg: core.cfg }) });
        return true;
      }
      if (req.method === 'PUT') {
        const body = await readJsonBody(req);
        json(
          res,
          200,
          core.editorial.saveStyleProfile(body?.styleProfile ?? body?.content ?? '', { cfg: core.cfg }),
        );
        return true;
      }
      json(res, 405, { error: { message: 'Método no permitido.' } });
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  if (url.pathname === '/api/fabrica/editorial/check-duplicate') {
    try {
      if (req.method !== 'POST') {
        json(res, 405, { error: { message: 'Método no permitido.' } });
        return true;
      }
      const body = await readJsonBody(req);
      json(res, 200, core.editorial.checkTopicDuplication(body || {}, { cfg: core.cfg }));
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  if (url.pathname === '/api/fabrica/editorial/sync') {
    try {
      if (req.method !== 'POST') {
        json(res, 405, { error: { message: 'Método no permitido.' } });
        return true;
      }
      json(res, 200, core.editorial.syncRegistryFromWorkspaceAndDelivery({ cfg: core.cfg }));
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  if (url.pathname === '/api/fabrica/editorial/radar') {
    try {
      if (req.method !== 'GET') {
        json(res, 405, { error: { message: 'Método no permitido.' } });
        return true;
      }
      const refresh = url.searchParams.get('refresh') === '1';
      const pillar = url.searchParams.get('pillar') || null;
      const lang = url.searchParams.get('lang') || null;
      const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 25;
      const maxAgeDays = url.searchParams.get('maxAgeDays')
        ? Number(url.searchParams.get('maxAgeDays'))
        : null;
      json(
        res,
        200,
        await core.radar.runEditorialRadar({ refresh, pillar, lang, limit, maxAgeDays }, { cfg: core.cfg }),
      );
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  if (url.pathname === '/api/fabrica/editorial/radar/policy') {
    try {
      if (req.method !== 'PUT') {
        json(res, 405, { error: { message: 'Método no permitido.' } });
        return true;
      }
      const body = await readJsonBody(req);
      const updated = core.radar.updateRadarTopicPolicy(
        {
          excludedTerms: Array.isArray(body?.excludedTerms) ? body.excludedTerms : undefined,
          requireTechAiDomain:
            typeof body?.requireTechAiDomain === 'boolean' ? body.requireTechAiDomain : undefined,
        },
        { cfg: core.cfg },
      );
      json(res, 200, { ok: true, topicPolicy: updated });
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  if (url.pathname === '/api/fabrica/editorial/inspect-video') {
    try {
      if (req.method !== 'POST') {
        json(res, 405, { error: { message: 'Método no permitido.' } });
        return true;
      }
      if (typeof req.setTimeout === 'function') req.setTimeout(0);
      if (typeof res.setTimeout === 'function') res.setTimeout(0);
      const body = await readJsonBody(req);
      const rawKey = req.headers?.['x-gemini-api-key'] ?? req.headers?.['X-Gemini-Api-Key'] ?? '';
      const headerKey =
        typeof (Array.isArray(rawKey) ? rawKey[0] : rawKey) === 'string'
          ? (Array.isArray(rawKey) ? rawKey[0] : rawKey).trim()
          : '';
      json(
        res,
        200,
        await core.radar.inspectYouTubeVideo(
          {
            url: body?.url || null,
            videoId: body?.videoId || null,
            refresh: Boolean(body?.refresh),
            apiKey: headerKey || null,
          },
          { cfg: core.cfg },
        ),
      );
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  if (url.pathname === '/api/fabrica/editorial/youtube-key') {
    try {
      if (req.method === 'GET') {
        json(res, 200, {
          ok: true,
          youtubeApiConfigured: Boolean(core.radar.readEnvKey('YOUTUBE_API_KEY', { cfg: core.cfg })),
          geminiApiConfigured: Boolean(core.radar.readEnvKey('GEMINI_API_KEY', { cfg: core.cfg })),
        });
        return true;
      }
      if (req.method === 'PUT') {
        const body = await readJsonBody(req);
        json(
          res,
          200,
          await core.radar.saveYouTubeApiKeyToDotEnv(
            body?.apiKey ?? '',
            { verify: body?.verify !== false },
            { cfg: core.cfg },
          ),
        );
        return true;
      }
      json(res, 405, { error: { message: 'Método no permitido.' } });
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  const apiVerify = /^\/api\/fabrica\/settings\/(gemini|youtube)\/verify$/.exec(url.pathname);
  if (apiVerify) {
    try {
      if (req.method !== 'POST') {
        throw Object.assign(new Error('Método no permitido.'), { statusCode: 405 });
      }
      if (!req.headers['content-type']?.startsWith('application/json')) {
        throw Object.assign(new Error('Se requiere una solicitud JSON.'), { statusCode: 415 });
      }
      const body = await readJsonBody(req, 1024);
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
        throw Object.assign(new Error('La verificación solo admite la clave ya configurada.'), { statusCode: 400 });
      }
      json(res, 200, await core.radar.verifyConfiguredApi(apiVerify[1], { cfg: core.cfg }));
    } catch (error) {
      json(res, error.statusCode || 500, {
        error: { message: error.statusCode ? error.message : 'No se pudo comprobar la conexión.' },
        checkedAt: error.checkedAt || new Date().toISOString(),
      });
    }
    return true;
  }
  if (url.pathname === '/api/fabrica/settings/reasoning') {
    try {
      requireStudioOrigin(req);
      if (req.method !== 'PUT') {
        json(res, 405, {error: {message: 'Método no permitido.'}});
        return true;
      }
      const effort = (await readJsonBody(req, 1024))?.effort;
      if (!effortLevels.includes(effort)) {
        json(res, 400, {error: {message: 'Nivel de razonamiento inválido.'}});
        return true;
      }
      core.atomic(reasoningFile(), {effort});
      json(res, 200, {effort});
    } catch (error) {
      json(res, error.statusCode || 500, {error: {message: 'No se pudo guardar el nivel de razonamiento.'}});
    }
    return true;
  }
  if (url.pathname === '/api/fabrica/settings/overview') {
    try {
      if (req.method !== 'GET') {
        json(res, 405, { error: { message: 'Método no permitido.' } });
        return true;
      }
      requireStudioOrigin(req);
      let flowInfo;
      try {
        flowInfo = flowSettings();
      } catch {
        flowInfo = { flow: { error: 'No se pudo leer la configuración de cuentas de Flow.' } };
      }
      let visualStyles;
      try {
        visualStyles = visualStyleOptions(core.cfg);
      } catch {
        visualStyles = null;
      }
      json(res, 200, {
        ok: true,
        visualStyles,
        reasoningEffort: reasoningEffort(),
        apis: core.radar.readApiSettings({ cfg: core.cfg }),
        ...flowInfo,
        tiktok: tikTokStatus(),
        ...readStudioStorage(core.cfg),
      });
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  if (url.pathname === '/api/fabrica/settings/gemini-key') {
    try {
      if (req.method !== 'PUT') {
        json(res, 405, { error: { message: 'Método no permitido.' } });
        return true;
      }
      const body = await readJsonBody(req);
      json(
        res,
        200,
        await core.radar.saveGeminiApiKeyToDotEnv(
          body?.apiKey ?? '',
          { verify: body?.verify !== false },
          { cfg: core.cfg },
        ),
      );
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  const tikTokAction = url.pathname.match(/^\/api\/fabrica\/tiktok\/(status|login|verify|disconnect|default)$/);
  if (tikTokAction) {
    await handleTikTok(req, res, tikTokAction[1]);
    return true;
  }
  const flowAction = url.pathname.match(/^\/api\/fabrica\/flow\/(accounts|inspect|login)$/);
  if (flowAction) {
    await handleFlowSettings(req, res, flowAction[1]);
    return true;
  }
  const researchSubMatch = url.pathname.match(
    /^\/api\/fabrica\/projects\/([^/]+)\/research(?:\/(draft|promote))?$/,
  );
  if (researchSubMatch) {
    try {
      const id = decodeURIComponent(researchSubMatch[1]);
      const sub = researchSubMatch[2] || null;
      if (!sub && req.method === 'GET') {
        const ctx = core.context(id);
        const research = core.editorial.readProjectResearch(id, {
          currentScriptText: ctx.project.scriptText || '',
          cfg: core.cfg,
        });
        json(res, 200, { ok: true, projectId: id, projectName: ctx.project.name, research });
        return true;
      }
      if (sub === 'draft' && req.method === 'PUT') {
        const body = await readJsonBody(req);
        json(
          res,
          200,
          core.editorial.updateProjectResearchDraft(
            id,
            { scriptText: body?.scriptText, researchMarkdown: body?.researchMarkdown },
            { cfg: core.cfg },
          ),
        );
        return true;
      }
      if (sub === 'promote' && req.method === 'POST') {
        json(res, 200, core.editorial.promoteProjectResearchToVoice(id, { cfg: core.cfg }));
        return true;
      }
      json(res, 405, { error: { message: 'Método no permitido.' } });
      return true;
    } catch (error) {
      json(res, error.statusCode || 500, { error: { message: error.message } });
      return true;
    }
  }
  const match = url.pathname.match(/^\/api\/fabrica\/projects\/([^/]+)\/(status|file|save-package|stage-activity)$/);
  if (!match) return false;
  try {
    const id = decodeURIComponent(match[1]);
    const action = match[2];
    if (action === 'save-package' && req.method === 'POST') {
      const {sha} = await readJsonBody(req);
      if (!/^[a-f0-9]{64}$/.test(sha)) throw Object.assign(new Error('Actualiza la entrega.'), {statusCode:400});
      const {dir} = core.saveTikTokPackage(id,sha);
      json(res,200,{dir});
      return true;
    }
    if (action === 'status' && req.method === 'GET') {
      json(res, 200, core.status(id));
      return true;
    }
    if (action === 'stage-activity' && (req.method === 'POST' || req.method === 'DELETE')) {
      core.context(id);
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      const opAction =
        req.method === 'DELETE'
          ? 'stop'
          : String(body?.action || 'start')
              .trim()
              .toLowerCase();
      let telemetry = null;
      if (opAction === 'stop' || opAction === 'clear') {
        telemetry = core.telemetry.clearStageActivity(id, {
          stage: body?.stage || null,
          status: body?.status || 'ok',
          detail: body?.detail,
          force: Boolean(body?.force),
        });
      } else {
        const stage = String(body?.stage || '').trim();
        if (!core.telemetry.STAGES.includes(stage))
          throw Object.assign(
            new Error(`Etapa inválida: "${stage}". Usa: ${core.telemetry.STAGES.join(', ')}.`),
            { statusCode: 400 },
          );
        telemetry = core.telemetry.setStageActivity(id, {
          stage,
          label: body?.label,
          detail: body?.detail,
          ttlSec: body?.ttlSec,
          force: Boolean(body?.force),
        });
      }
      json(res, 200, { ok: true, projectId: id, telemetry });
      return true;
    }
    if (action === 'file' && ['GET', 'HEAD'].includes(req.method)) {
      const kind = url.searchParams.get('kind');
      if (['contact-sheet', 'cover', 'tiktok-md', 'research-md', 'script-md'].includes(kind)) {
        if (typeof core.resolveProjectSpecialFile !== 'function')
          throw Object.assign(new Error('Archivo no soportado.'), { statusCode: 400 });
        const special = core.resolveProjectSpecialFile(id, kind);
        const download = url.searchParams.get('download') === '1';
        streamWithRange(req, res, special.file, special.contentType, {
          downloadName: download ? special.fileName : null,
        });
        return true;
      }
      const { file, downloadName } = core.resolveProjectMediaFile(id, kind, {
        scene: url.searchParams.get('scene'),
        sha: url.searchParams.get('sha'),
      });
      streamWithRange(req, res, file, 'video/mp4', {
        downloadName: url.searchParams.get('download') === '1' ? downloadName : null,
      });
      return true;
    }
    json(res, 405, { error: { message: 'Método no permitido.' } });
    return true;
  } catch (error) {
    json(res, error.statusCode || 500, { error: { message: error.message } });
    return true;
  }
}
module.exports = { handleFabricaRequest };
