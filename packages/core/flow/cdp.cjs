'use strict';
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const fileLock = require('../file-lock.cjs');

const KEY_DEFS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38, nativeVirtualKeyCode: 38 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 },
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/**
 * Pre-allocate an explicit localhost TCP port via Node and close it before launching Chrome.
 * Never pass --remote-debugging-port=0 directly to Chromium.
 */
function allocateFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((closeErr) => {
        if (closeErr) reject(closeErr);
        else resolve(port);
      });
    });
  });
}

class CdpConnection {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    this._downloadQueue = Promise.resolve();
  }

  runSerializedDownload(taskFn) {
    const next = this._downloadQueue.then(taskFn, taskFn);
    this._downloadQueue = next.catch(() => {});
    return next;
  }

  async connect(timeoutMs = 10000) {
    if (typeof globalThis.WebSocket !== 'function') {
      throw new Error('Node >= 24 con WebSocket nativo es requerido para el motor CDP de Flow.');
    }
    await new Promise((resolve, reject) => {
      const ws = new globalThis.WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error(`Timeout conectando WebSocket CDP (${this.wsUrl}).`));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', (ev) => {
        clearTimeout(timer);
        reject(new Error(ev?.message || `Error en WebSocket CDP (${this.wsUrl}).`));
      });
      ws.addEventListener('close', () => {
        this.closed = true;
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error('Conexión CDP cerrada.'));
        }
        this.pending.clear();
      });
      ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
        } catch {
          return;
        }
        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
          } else {
            entry.resolve(msg.result ?? {});
          }
          return;
        }
        if (msg.method) {
          const handlers = this.listeners.get(msg.method);
          if (handlers) {
            for (const fn of [...handlers]) {
              try {
                fn(msg.params || {}, msg.sessionId || null);
              } catch {}
            }
          }
        }
      });
    });
    return this;
  }

  on(method, handler) {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  send(method, params = {}, sessionId = null, timeoutMs = 30000) {
    if (this.closed || !this.ws) {
      return Promise.reject(new Error(`No hay conexión CDP activa para ejecutar ${method}.`));
    }
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout CDP (${timeoutMs}ms) en ${method}.`));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  async close() {
    if (this.closed || !this.ws) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {}
  }
}

class CdpPage {
  constructor(conn, sessionId, targetId, browserContextId = null) {
    this.conn = conn;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.browserContextId = browserContextId || null;
  }

  send(method, params = {}, timeoutMs = 30000) {
    return this.conn.send(method, params, this.sessionId, timeoutMs);
  }

  async init() {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('DOM.enable');
    return this;
  }

  async setNarrowViewport(width = 800, height = 1000) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    try {
      const win = await this.conn.send('Browser.getWindowForTarget', { targetId: this.targetId });
      if (win?.windowId) {
        await this.conn.send('Browser.setWindowBounds', {
          windowId: win.windowId,
          bounds: { width, height },
        });
      }
    } catch {}
  }

  async goto(url, { timeoutMs = 35000 } = {}) {
    await this.send('Page.navigate', { url }, timeoutMs);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const ready = await this.evaluate(() => document.readyState);
        if (ready === 'complete' || ready === 'interactive') break;
      } catch {}
      await sleep(120);
    }
  }

  async evaluate(fnOrExpression, ...args) {
    const expression =
      typeof fnOrExpression === 'function'
        ? `(${fnOrExpression.toString()})(...${JSON.stringify(args)})`
        : String(fnOrExpression);
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const text =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Excepción durante evaluación en página de Flow.';
      throw new Error(text);
    }
    return res.result?.value;
  }

  async waitFor(predicateFn, arg = null, { timeoutMs = 20000, intervalMs = 250, label = 'condición DOM' } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastErr = null;
    while (Date.now() < deadline) {
      try {
        const value = await this.evaluate(predicateFn, arg);
        if (value) return value;
      } catch (err) {
        lastErr = err;
      }
      await sleep(intervalMs);
    }
    throw new Error(
      `Timeout esperando ${label} tras ${timeoutMs}ms${lastErr ? ` (${lastErr.message})` : ''}.`,
    );
  }

  async clickPoint(x, y) {
    const px = Math.round(Number(x));
    const py = Math.round(Number(y));
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py, button: 'none' });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: px,
      y: py,
      button: 'left',
      clickCount: 1,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: px,
      y: py,
      button: 'left',
      clickCount: 1,
    });
  }

  async insertText(text) {
    await this.send('Input.insertText', { text: String(text) });
  }

  async pressKey(keyName) {
    const def = KEY_DEFS[keyName] || {
      key: keyName,
      code: keyName,
      windowsVirtualKeyCode: keyName.charCodeAt(0),
      nativeVirtualKeyCode: keyName.charCodeAt(0),
    };
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...def });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...def });
  }

  async setFileInputFiles(selector, filePaths) {
    const resolved = filePaths.map((f) => path.resolve(f));
    for (const file of resolved) {
      if (!fs.existsSync(file)) {
        throw new Error(`Archivo de referencia inexistente para subir a Flow: ${file}`);
      }
    }
    const doc = await this.send('DOM.getDocument', { depth: -1, pierce: true });
    const found = await this.send('DOM.querySelector', {
      nodeId: doc.root.nodeId,
      selector,
    });
    if (!found?.nodeId) {
      throw new Error(`No se encontró el selector de carga "${selector}" en Flow.`);
    }
    await this.send('DOM.setFileInputFiles', {
      nodeId: found.nodeId,
      files: resolved,
    });
  }

  async detach() {
    if (!this.sessionId || this.conn.closed) return;
    const sid = this.sessionId;
    this.sessionId = null;
    await this.conn.send('Target.detachFromTarget', { sessionId: sid }, null, 5000).catch(() => {});
  }

  async close() {
    if (!this.targetId || this.conn.closed) return;
    await this.conn.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {});
  }

  async awaitDownload(triggerFn, downloadDir, { timeoutMs = 120000 } = {}) {
    return this.conn.runSerializedDownload(async () => {
    fs.mkdirSync(downloadDir, { recursive: true });
    try {
      await this.conn.send('Browser.setDownloadBehavior', {
        behavior: 'allowAndName',
        downloadPath: downloadDir,
        eventsEnabled: true,
      });
    } catch (dlBehavErr) {
      let bctxId = this.browserContextId;
      if (!bctxId && this.targetId && !this.conn.closed) {
        const info = await this.conn.send('Target.getTargetInfo', { targetId: this.targetId }, null, 5000).catch(() => null);
        bctxId = info?.targetInfo?.browserContextId || null;
        if (bctxId) this.browserContextId = bctxId;
      }
      if (bctxId) {
        await this.conn.send('Browser.setDownloadBehavior', {
          behavior: 'allowAndName',
          browserContextId: bctxId,
          downloadPath: downloadDir,
          eventsEnabled: true,
        });
      } else {
        throw dlBehavErr;
      }
    }

    let activeGuid = null;
    let suggestedFilename = null;
    let downloadUrl = null;
    let settleResolve;
    let settleReject;
    const completedPromise = new Promise((resolve, reject) => {
      settleResolve = resolve;
      settleReject = reject;
    });
    completedPromise.catch(() => {});

    const offBegin = this.conn.on('Browser.downloadWillBegin', (params) => {
      if (!activeGuid) {
        activeGuid = params.guid;
        suggestedFilename = params.suggestedFilename || null;
        downloadUrl = params.url || null;
      }
    });
    const offProgress = this.conn.on('Browser.downloadProgress', (params) => {
      if (!activeGuid || params.guid !== activeGuid) return;
      if (params.state === 'completed') {
        settleResolve({
          guid: activeGuid,
          filePath: path.join(downloadDir, activeGuid),
          suggestedFilename,
          downloadUrl,
        });
      } else if (params.state === 'canceled') {
        settleReject(Object.assign(new Error('La descarga desde Google Flow fue cancelada por el navegador.'), { code: 'FLOW_DOWNLOAD_FAILED' }));
      }
    });

    const timer = setTimeout(() => {
      settleReject(Object.assign(new Error(`Timeout (${timeoutMs}ms) esperando descarga binaria desde Google Flow.`), { code: 'FLOW_DOWNLOAD_FAILED' }));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    try {
      await triggerFn({ isDownloadStarted: () => Boolean(activeGuid) });
      const result = await completedPromise;
      const deadline = Date.now() + 3000;
      const completedFile = () => fs.statSync(result.filePath, { throwIfNoEntry: false });
      while (Date.now() < deadline && !completedFile()?.size) {
        await sleep(80);
      }
      if (!completedFile()) {
        throw Object.assign(new Error('Chrome reportó que terminó la descarga, pero el archivo no apareció.'), { code: 'FLOW_DOWNLOAD_FAILED' });
      }
      return result;
    } catch (error) {
      if (activeGuid && !this.conn.closed) {
        await this.conn.send('Browser.cancelDownload', {
          guid: activeGuid,
          ...(this.browserContextId ? { browserContextId: this.browserContextId } : {}),
        }, null, 1500).catch(() => {});
        fs.rmSync(path.join(downloadDir, `${activeGuid}.crdownload`), { force: true });
      }
      if (this.conn.closed) throw Object.assign(new Error('Conexión CDP cerrada.'), { code: 'FLOW_BROWSER_CLOSED' });
      throw error;
    } finally {
      clearTimeout(timer);
      offBegin();
      offProgress();
    }
    });
  }
}

async function fetchDebuggerWsUrl(port, timeoutMs, canceled) {
  const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), canceled]);
  let lastError = null;
  while (!signal.aborted) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal });
      if (res.ok) {
        const info = await res.json();
        if (info?.webSocketDebuggerUrl) return info.webSocketDebuggerUrl;
      }
    } catch (err) {
      lastError = err;
    }
    await sleep(150);
  }
  throw new Error(
    `Chrome no expuso el puerto CDP 127.0.0.1:${port} tras ${timeoutMs}ms${lastError ? ` (${lastError.message})` : ''}.`,
  );
}

const AUTH_COOKIE_URLS = [
  'https://accounts.google.com/',
  'https://www.google.com/',
  'https://myaccount.google.com/',
  'https://flow.google.com/',
  'https://flow.google.com/fx/tools/flow',
  'https://flow.google.com/fx/es/tools/flow',
  'https://labs.google/',
  'https://labs.google/fx/tools/flow',
  'https://labs.google/fx/es/tools/flow',
];

function rankPageTargets(targetInfos = []) {
  const pages = (Array.isArray(targetInfos) ? targetInfos : []).filter((t) => {
    if (!t || t.type !== 'page' || !t.targetId) return false;
    const url = String(t.url || '').toLowerCase();
    if (
      url.startsWith('devtools://') ||
      url.startsWith('chrome-extension://') ||
      url.startsWith('chrome-untrusted://') ||
      url.includes('.top-chrome')
    ) {
      return false;
    }
    return true;
  });
  const scoreTarget = (t) => {
    const url = String(t.url || '').toLowerCase();
    if (url.includes('flow.google.com') || url.includes('labs.google')) return 0;
    if (url.includes('accounts.google.') || url.includes('gds.google.')) return 1;
    if (url.includes('.google.') || url.includes('://google.')) return 2;
    if (url.startsWith('https://') || url.startsWith('http://')) return 3;
    if (url === 'about:blank' || url === '' || url.startsWith('data:')) return 4;
    if (url.startsWith('chrome://')) return 6;
    return 5;
  };
  return pages.slice().sort((a, b) => scoreTarget(a) - scoreTarget(b));
}

function evaluateCookiesAuthStatus(cookies = []) {
  const hasSapisid = cookies.some(
    (c) =>
      ['SAPISID', '__Secure-1PAPISID', '__Secure-3PAPISID'].includes(c?.name) &&
      typeof c.value === 'string' &&
      c.value.length > 0 &&
      String(c.domain || '').includes('google.'),
  );
  const hasFlowOsid = cookies.some(
    (c) =>
      ['OSID', '__Secure-OSID', '__Secure-1PSID', '__Secure-3PSID', 'SID'].includes(c?.name) &&
      typeof c.value === 'string' &&
      c.value.length > 0 &&
      (String(c.domain || '').includes('flow.google.com') ||
        String(c.domain || '').includes('labs.google') ||
        String(c.domain || '').includes('accounts.google.') ||
        String(c.domain || '').includes('.google.') ||
        String(c.domain || '').startsWith('google.')),
  );
  const hasDedicatedFlowCookie = cookies.some(
    (c) =>
      ['OSID', '__Secure-OSID'].includes(c?.name) &&
      typeof c.value === 'string' &&
      c.value.length > 0 &&
      (String(c.domain || '').includes('flow.google.com') || String(c.domain || '').includes('labs.google')),
  );
  return {
    authenticated: Boolean(hasSapisid && (hasDedicatedFlowCookie || hasFlowOsid)),
    hasSapisid,
    hasDedicatedFlowCookie,
  };
}

const CHROME_SINGLETON_FILES = Object.freeze(['SingletonLock', 'SingletonSocket', 'SingletonCookie']);

function removeChromeSingletonFiles(profileDir) {
  const removed = [];
  for (const name of CHROME_SINGLETON_FILES) {
    const filePath = path.join(profileDir, name);
    let exists = false;
    try {
      fs.lstatSync(filePath);
      exists = true;
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err;
    }
    if (exists) {
      fs.rmSync(filePath, { force: true });
      removed.push(name);
    }
  }
  return removed;
}

function cleanStaleChromeProfileLocks(
  profileDir,
  { pidAlive = fileLock.pidAlive, hostname = os.hostname() } = {},
) {
  if (!profileDir || !fs.existsSync(profileDir)) {
    return { cleaned: false, stalePid: null, removed: [] };
  }
  const lockPath = path.join(profileDir, 'SingletonLock');
  let lstat = null;
  try {
    lstat = fs.lstatSync(lockPath);
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err;
  }

  if (!lstat) {
    // No SingletonLock; clean up any dangling SingletonSocket/SingletonCookie left after a crash.
    const removed = removeChromeSingletonFiles(profileDir);
    return { cleaned: removed.length > 0, stalePid: null, removed };
  }

  if (lstat.isSymbolicLink()) {
    let target = '';
    try {
      target = fs.readlinkSync(lockPath);
    } catch {
      target = '';
    }
    const match = /^(.*)-(\d+)$/.exec(target);
    if (match) {
      const lockHost = match[1];
      const lockPid = Number(match[2]);
      const validPid = Number.isInteger(lockPid) && lockPid > 0;
      if (lockHost !== hostname || (validPid && pidAlive(lockPid))) {
        throw Object.assign(
          new Error(
            `El perfil de Chrome en "${profileDir}" está reservado por ${lockHost} (PID ${lockPid}).`,
          ),
          {
            code: 'FLOW_PROFILE_IN_USE',
            statusCode: 409,
            pid: lockPid,
            host: lockHost,
            profileDir,
          },
        );
      }
      const removed = removeChromeSingletonFiles(profileDir);
      return { cleaned: removed.length > 0, stalePid: validPid ? lockPid : null, removed };
    }
  }

  // Non-symlink or malformed/dangling SingletonLock: safe to clean.
  const removed = removeChromeSingletonFiles(profileDir);
  return { cleaned: removed.length > 0, stalePid: null, removed };
}

async function launchFlowBrowser({
  profileDir,
  chromeExecutable,
  headless = true,
  initialUrl = 'about:blank',
  windowWidth = 800,
  windowHeight = 1000,
  wsEndpoint = null,
  spawnImpl = spawn,
} = {}) {
  let child = null;
  let port = null;
  let wsUrl = wsEndpoint;

  if (!wsUrl) {
    if (!chromeExecutable || !fs.existsSync(chromeExecutable)) {
      throw Object.assign(
        new Error(`No se encontró Google Chrome local en "${chromeExecutable}". Configura STUDIO_CHROME si está en otra ruta.`),
        { code: 'FLOW_CHROME_MISSING' },
      );
    }
    fs.mkdirSync(profileDir, { recursive: true });
    cleanStaleChromeProfileLocks(profileDir);
    port = await allocateFreeLocalPort();
    const args = [
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${port}`,
      '--remote-debugging-address=127.0.0.1',
      '--no-first-run',
      '--no-default-browser-check',
      `--window-size=${windowWidth},${windowHeight}`,
      ...(headless ? ['--headless=new', '--mute-audio'] : []),
      initialUrl,
    ];
    try {
      child = spawnImpl(chromeExecutable, args, { stdio: ['ignore', 'ignore', 'pipe'], detached: false });
    } catch (cause) {
      throw Object.assign(new Error('No se pudo iniciar el proceso de Chrome para Flow.', { cause }), { code: 'FLOW_BROWSER_UNAVAILABLE' });
    }
    let stderrBuf = '';
    child.stderr?.on('data', (chunk) => {
      if (stderrBuf.length < 4096) stderrBuf += chunk.toString('utf8');
    });
    const earlyExit = new Promise((_, reject) => {
      child.once('error', (cause) => {
        reject(Object.assign(new Error('No se pudo iniciar el proceso de Chrome para Flow.', { cause }), { code: 'FLOW_BROWSER_UNAVAILABLE' }));
      });
      child.once('exit', (code) => {
        reject(
          Object.assign(new Error(
            `Chrome se cerró prematuramente (código ${code}). Verifica que el perfil "${profileDir}" no esté abierto en otra ventana. ${stderrBuf.trim()}`,
          ), { code: 'FLOW_BROWSER_UNAVAILABLE' }),
        );
      });
    });
    const cancelProbe = new AbortController();
    try {
      wsUrl = await Promise.race([fetchDebuggerWsUrl(port, 15000, cancelProbe.signal), earlyExit]);
    } catch (error) {
      if (child.exitCode === null && !child.killed) child.kill('SIGTERM');
      throw error;
    } finally {
      cancelProbe.abort();
    }
  }

  let conn;
  try {
    conn = await new CdpConnection(wsUrl).connect();
  } catch (error) {
    if (child?.exitCode === null && !child.killed) child.kill('SIGTERM');
    throw error;
  }

  async function listPageTargets() {
    const targetsRes = await conn.send('Target.getTargets', {}, null, 8000);
    return rankPageTargets(targetsRes?.targetInfos);
  }

  async function readCookiesFromTarget(pageTarget, { allowPageStorageFallback = true } = {}) {
    const attached = await conn.send(
      'Target.attachToTarget',
      { targetId: pageTarget.targetId, flatten: true },
      null,
      8000,
    );
    const sessionId = attached?.sessionId;
    if (!sessionId) {
      throw new Error(`CDP Target.attachToTarget no devolvió sessionId para ${pageTarget.targetId}.`);
    }
    try {
      const targetUrl = String(pageTarget.url || '');
      const urls = /^https?:\/\//i.test(targetUrl)
        ? [...new Set([...AUTH_COOKIE_URLS, targetUrl])]
        : AUTH_COOKIE_URLS;
      const errors = [];
      let bestRes = null;
      const considerCookies = (cookieList) => {
        if (!Array.isArray(cookieList)) return null;
        const evaluated = {
          cookies: cookieList,
          ...evaluateCookiesAuthStatus(cookieList),
        };
        if (
          !bestRes ||
          (evaluated.authenticated && !bestRes.authenticated) ||
          evaluated.cookies.length > bestRes.cookies.length
        ) {
          bestRes = evaluated;
        }
        return evaluated;
      };

      try {
        const netRes = await conn.send('Network.getCookies', { urls }, sessionId, 8000);
        const parsed = considerCookies(netRes?.cookies);
        if (parsed?.authenticated) {
          return parsed;
        }
      } catch (netErr) {
        errors.push(netErr);
      }

      try {
        const allRes = await conn.send('Network.getAllCookies', {}, sessionId, 8000);
        const parsed = considerCookies(allRes?.cookies);
        if (parsed?.authenticated) {
          return parsed;
        }
      } catch (allErr) {
        errors.push(allErr);
      }

      if (allowPageStorageFallback) {
        try {
          const stRes = await conn.send('Storage.getCookies', {}, sessionId, 8000);
          const parsed = considerCookies(stRes?.cookies);
          if (parsed?.authenticated) {
            return parsed;
          }
        } catch (stErr) {
          errors.push(stErr);
        }

        if (pageTarget.browserContextId) {
          try {
            const ctxRes = await conn.send(
              'Storage.getCookies',
              { browserContextId: pageTarget.browserContextId },
              null,
              8000,
            );
            const parsed = considerCookies(ctxRes?.cookies);
            if (parsed?.authenticated) {
              return parsed;
            }
          } catch (ctxErr) {
            errors.push(ctxErr);
          }
        }
      }

      if (bestRes) {
        return bestRes;
      }
      if (errors.length > 0) {
        throw errors[0];
      }
      return null;
    } finally {
      if (!conn.closed) {
        await conn.send('Target.detachFromTarget', { sessionId }, null, 5000).catch(() => {});
      }
    }
  }

  async function readAuthCookies() {
    let rootResult = null;
    let rootError = null;
    try {
      const res = await conn.send('Storage.getCookies', {}, null, 8000);
      const cookies = Array.isArray(res?.cookies) ? res.cookies : [];
      rootResult = {
        cookies,
        ...evaluateCookiesAuthStatus(cookies),
      };
      if (rootResult.authenticated) {
        return rootResult;
      }
    } catch (err) {
      if (conn.closed) throw err;
      rootError = err;
    }

    let candidates = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const ranked = await listPageTargets();
      const nonInternal = ranked.filter((t) => !String(t.url || '').toLowerCase().startsWith('chrome://'));
      candidates = nonInternal.length > 0 ? nonInternal : ranked;
      if (candidates.length > 0 || !rootError) break;
      await sleep(100);
    }

    let ephemeralTargetId = null;
    if (candidates.length === 0 && rootError && headless) {
      const created = await conn.send('Target.createTarget', { url: 'about:blank' }, null, 8000);
      if (created?.targetId) {
        ephemeralTargetId = created.targetId;
        candidates = [{ targetId: created.targetId, type: 'page', url: 'about:blank' }];
      }
    }

    let bestPageResult = null;
    let lastPageError = null;
    try {
      for (const pageTarget of candidates) {
        try {
          const res = await readCookiesFromTarget(pageTarget, {
            allowPageStorageFallback: Boolean(rootError),
          });
          if (!res) continue;
          if (res.authenticated) {
            return res;
          }
          if (!bestPageResult || res.cookies.length > bestPageResult.cookies.length) {
            bestPageResult = res;
          }
        } catch (targetErr) {
          if (conn.closed) throw targetErr;
          lastPageError = targetErr;
        }
      }
    } finally {
      if (ephemeralTargetId && !conn.closed) {
        await conn.send('Target.closeTarget', { targetId: ephemeralTargetId }, null, 5000).catch(() => {});
      }
    }

    if (bestPageResult) {
      return bestPageResult;
    }
    if (rootResult) {
      return rootResult;
    }
    throw lastPageError || rootError || new Error('No fue posible leer las cookies de sesión en Chrome vía CDP.');
  }

  async function attachPage({ createIfMissing = true, forceNew = false, url = 'about:blank', targetId = null } = {}) {
    let pageTarget = null;
    if (forceNew) {
      const created = await conn.send('Target.createTarget', { url });
      pageTarget = { targetId: created.targetId, type: 'page', url };
    } else {
      const ranked = await listPageTargets();
      if (targetId) {
        pageTarget = ranked.find((t) => t.targetId === targetId) || null;
      }
      if (!pageTarget) {
        const nonInternal = ranked.filter((t) => !String(t.url || '').toLowerCase().startsWith('chrome://'));
        pageTarget = nonInternal[0] || ranked[0] || null;
      }
      if (!pageTarget && createIfMissing) {
        const created = await conn.send('Target.createTarget', { url });
        pageTarget = { targetId: created.targetId, type: 'page', url };
      }
    }
    if (!pageTarget) {
      throw new Error('No se encontró ninguna pestaña disponible en la sesión CDP de Chrome.');
    }
    const attached = await conn.send('Target.attachToTarget', {
      targetId: pageTarget.targetId,
      flatten: true,
    });
    const page = new CdpPage(conn, attached.sessionId, pageTarget.targetId, pageTarget.browserContextId || null);
    await page.init();
    return page;
  }

  async function close() {
    try {
      if (!conn.closed) {
        await conn.send('Browser.close', {}, null, 2500).catch(() => {});
      }
    } finally {
      await conn.close();
    }
    if (child && child.exitCode === null && !child.signalCode && !child.killed) {
      // Browser.close acknowledges the request before Chrome flushes its profile.
      // Escalate only if our own child does not finish shutting down.
      await new Promise((resolve) => {
        let killTimer;
        const terminateTimer = setTimeout(() => {
          try { child.kill('SIGTERM'); } catch {}
          killTimer = setTimeout(() => {
            try { child.kill('SIGKILL'); } catch {}
            resolve();
          }, 2500);
          killTimer.unref();
        }, 3000);
        terminateTimer.unref();
        child.once('exit', () => {
          clearTimeout(terminateTimer);
          clearTimeout(killTimer);
          resolve();
        });
      });
    }
  }

  return {
    conn,
    port,
    wsUrl,
    child,
    listPageTargets,
    readAuthCookies,
    attachPage,
    close,
  };
}

module.exports = {
  sleep,
  allocateFreeLocalPort,
  rankPageTargets,
  evaluateCookiesAuthStatus,
  cleanStaleChromeProfileLocks,
  CdpConnection,
  CdpPage,
  launchFlowBrowser,
};
