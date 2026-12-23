import {mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import config from '../../core/config.cjs';
import {launchFlowBrowser as launchChrome} from '../../core/flow/cdp.cjs';

function local(url) {
  const {protocol, hostname} = new URL(url);
  return protocol === 'file:' || ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

// Keep local evidence self-contained. Interception is scoped to the temporary tab.
async function guardRequests(page, failures) {
  page.conn.on('Fetch.requestPaused', ({request, requestId}, sessionId) => {
    if (sessionId !== page.sessionId) return;
    const allowed = local(request.url);
    if (!allowed) failures.push(new Error('Remote asset in local evidence: ' + new URL(request.url).origin));
    const result = allowed
      ? page.send('Fetch.continueRequest', {requestId})
      : page.send('Fetch.failRequest', {requestId, errorReason: 'BlockedByClient'});
    result.catch(error => failures.push(error));
  });
  await page.send('Fetch.enable', {patterns: [{urlPattern: 'http://*'}, {urlPattern: 'https://*'}]});
}

// Use only the CDP launcher. Captures never access a Flow profile or the Remotion renderer.
export async function openCapturePage({url, width, height, deviceScaleFactor}, launch = launchChrome) {
  if (!['file:', 'http:', 'https:'].includes(new URL(url).protocol)) throw new Error('Unsupported capture URL');
  const profileDir = await mkdtemp(path.join(os.tmpdir(), 'fabrica-capture-'));
  const failures = [];
  let browser;
  async function close() {
    try {
      await browser?.close();
    } finally {
      await rm(profileDir, {recursive: true, force: true, maxRetries: 3});
    }
  }
  try {
    browser = await launch({profileDir, chromeExecutable: config.flowChromeExecutable, headless: true,
      windowWidth: 1920, windowHeight: 2160});
    const page = await browser.attachPage();
    if (local(url)) await guardRequests(page, failures);
    await page.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor, mobile: false});
    const navigation = await page.send('Page.navigate', {url}, 25000);
    if (navigation.errorText) throw new Error('Capture navigation failed: ' + navigation.errorText);
    await page.waitFor(() => location.href !== 'about:blank' && document.readyState === 'complete', null,
      {timeoutMs: 25000, label: 'carga de la página para captura'});

    async function screenshot(x, y) {
      const {bounds} = await browser.conn.send('Browser.getWindowForTarget', {targetId: page.targetId});
      if (bounds.width < width || bounds.height < height) throw new Error('Chrome window smaller than requested viewport');
      await page.send('Page.bringToFront');
      const {data} = await page.send('Page.captureScreenshot', {
        format: 'png', clip: {x, y, width, height, scale: 1},
        captureBeyondViewport: true, optimizeForSpeed: true, fromSurface: true,
      });
      if (failures.length) throw failures[0];
      const bytes = Buffer.from(data, 'base64');
      if (bytes.length < 24 || bytes.readBigUInt64BE() !== 0x0000000000000000n ||
          bytes.readUInt32BE(16) !== Math.round(width * deviceScaleFactor) ||
          bytes.readUInt32BE(20) !== Math.round(height * deviceScaleFactor)) {
        throw new Error('Chrome returned an invalid PNG or incorrect capture geometry');
      }
      return bytes;
    }
    return {page, screenshot, close};
  } catch (error) {
    await close();
    throw error;
  }
}
