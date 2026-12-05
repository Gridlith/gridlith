// SPDX-License-Identifier: Apache-2.0

import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { createReviewSource } from '../../paperclip/review.mjs';
import { createDraftDispatcher, loadDraftWriter } from '../../paperclip/review-delivery.mjs';
import { createAuthoredPrSource } from './authored-prs.mjs';
import { openBoardPreferences } from './board-preferences.mjs';
import { inventoryChatUrl } from './chat-inventory.mjs';
import { createClaudeSessionSource } from './claude-session.mjs';
import { createCodexActivityObserver } from './codex-activity.mjs';
import { createCodexOpenCatalog } from './codex-open-catalog.mjs';
import { createCodexThreadSource, openOwner } from './codex-thread.mjs';
import { createConcordRoute } from './concord-route.mjs';
import { createDemo } from './demo.mjs';
import { desktopCatalog } from './desktop-catalog.mjs';
import { createPortfolio, portfolioStore } from './portfolio.mjs';
import { authoredPrTarget } from './queue.mjs';
import { createSession } from './session.mjs';
import { openViewedItems } from './viewed.mjs';

const secret = () => randomBytes(32).toString('hex');
const config = process.env.GRIDLITH_REVIEW_CONFIG
  ? JSON.parse(await readFile(process.env.GRIDLITH_REVIEW_CONFIG, 'utf8'))
  : null;
async function createProject(settings) {
  const src = createReviewSource({
    ...settings,
    writer: await loadDraftWriter(settings),
    token: () => process.env.PAPERCLIP_READ_TOKEN,
  });
  return Object.assign(src, { dispatchDraft: createDraftDispatcher(src, settings) });
}
const nativeControls = process.env.GRIDLITH_MAC_CONTROLS === '1';
const portfolio =
  config?.scope === 'project' && typeof process.getuid === 'function'
    ? createPortfolio(config, {
        store: portfolioStore(config, undefined, desktopCatalog(openOwner)),
        createProject,
        authoredPrSource: nativeControls ? createAuthoredPrSource() : undefined,
        createThread: createCodexThreadSource,
        createConcordRoute,
        createClaudeSession: createClaudeSessionSource,
        onThreadChange: (item) => session.updateThread(item),
        observeCodex: createCodexActivityObserver(),
        readOpenCodex: createCodexOpenCatalog(),
      })
    : null;
const source = portfolio || (config ? await createProject(config) : createDemo());
const devicePath = process.env.GRIDLITH_DEVICE_HELPER;
let device,
  released = false,
  closing = false,
  origin,
  ticket,
  ticketExpiry,
  credentials = new Map();
const clients = new Set();
const sendMac = (command) => console.log(JSON.stringify(command));
const preferences = openBoardPreferences(config || { scope: 'demo' });
const session = createSession(source, {
  preferences,
  restartStore: preferences.restartStore,
  ...(config?.scope === 'project' ? { dispatchDraft: source.dispatchDraft } : {}),
  macControl: nativeControls ? sendMac : undefined,
  ...(config ? openViewedItems(config) : {}),
  changed: broadcast,
  openLink: async (item, kind) => {
    const raw = kind === 'docs' ? item.docsUrl : item.primaryUrl || item.sourceUrl;
    if (!raw || !config) return;
    if (item.sourceKind === 'github-authored-pr') {
      const target = authoredPrTarget(item);
      if (nativeControls && raw === target && ['focus', 'closeTab'].includes(kind))
        sendMac(kind === 'focus' ? { focusUrl: target } : { closeFocusUrl: target });
      return;
    }
    const url = new URL(raw);
    if (url.username || url.password) return;
    if (item.sourceKind === 'chat-inventory' || item.sourceKind === 'codex-thread') {
      const target =
        item.sourceKind === 'chat-inventory' ? inventoryChatUrl(item) : `codex://threads/${item.threadId}`;
      if (!nativeControls || raw !== target || !['focus', 'closeTab'].includes(kind)) return;
      sendMac(kind === 'focus' ? { focusUrl: target } : { closeFocusUrl: target });
      return;
    }
    const registeredDoc = kind === 'docs' && (portfolio ? portfolio.docsUrl(item.projectId) : config.docsUrl);
    if (
      kind === 'docs'
        ? url.protocol !== 'https:' || !registeredDoc || url.href !== new URL(registeredDoc).href
        : item.primaryUrl
          ? url.origin !== 'https://github.com'
          : url.origin !== new URL(config.origin).origin || !['http:', 'https:'].includes(url.protocol)
    )
      return;
    if (kind === 'closeTab') {
      const targetPath = item.primaryUrl
        ? /^\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/
        : /^\/[a-z0-9][a-z0-9_-]{0,127}\/issues\/[a-z0-9][a-z0-9_-]{0,127}$/i;
      if (nativeControls && url.href === raw && !url.search && !url.hash && targetPath.test(url.pathname))
        sendMac({ closeFocusUrl: url.href });
      return;
    }
    if (nativeControls && kind === 'focus') return sendMac({ focusUrl: url.href });
    await new Promise((resolve, reject) =>
      execFile('/usr/bin/open', [url.href], { env: { PATH: '/usr/bin:/bin' } }, (error) =>
        error ? reject(error) : resolve(),
      ),
    );
  },
});
let controlStatus, statusTimer;
function currentFrame() {
  const frame = session.frame();
  frame.canManageRows = !!portfolio;
  if (controlStatus?.id === frame.selectedId && controlStatus) frame.handsfreeStatus = controlStatus.message;
  return frame;
}
if (nativeControls) {
  createInterface({ input: process.stdin }).on('line', (line) => {
    if (line.length > 98304) return;
    try {
      const input = JSON.parse(line);
      const message = input.handsfreeStatus?.message;
      if (typeof message === 'string' && message.length > 0 && message.length <= 512) {
        clearTimeout(statusTimer);
        controlStatus = { id: session.frame().selectedId, message };
        broadcast();
        statusTimer = setTimeout(() => {
          controlStatus = undefined;
          broadcast();
        }, 10000);
        statusTimer.unref();
      } else if (input.refreshActivity === true) void session.refresh({ force: true });
      else if (input.draft) session.updateDraft(input.draft);
    } catch {}
  });
}
function broadcast() {
  const frame = currentFrame();
  const data = JSON.stringify(frame);
  for (const client of clients) {
    if (client.writableLength > 262144) client.destroy();
    else client.write(`data: ${data}\n\n`);
  }
  if (device?.stdin.writable && !device.stdin.destroyed) {
    if (device.stdin.writableLength < 262144) device.stdin.write(`${data}\n`);
  }
}
const deviceHints = new Map([
  ['midi_ports', 'waiting for its MIDI User ports. Check power and USB.'],
  ['sleep', 'waiting for the Mac to wake.'],
  ['mode_changed', 'released after leaving User mode. Reconnect to resume.'],
  ['display_missing', 'USB display not found. Check power and USB, then retry.'],
  ['display_multiple', 'found multiple displays. Connect one Push 2 and retry.'],
  ['display_endpoint', 'could not find the display output. Reconnect the USB cable and retry.'],
  ['mode_ack', 'User mode did not respond. Check the User port and retry.'],
  ['display_busy', 'The display is in use. Release it in the other app and retry.'],
  ['display_open', 'The USB display could not be opened. Reconnect the USB cable and retry.'],
  ['display_write', 'The display transfer stopped. Reconnect the USB cable and retry.'],
  ['midi_write', 'The MIDI connection stopped. Reconnect the USB cable and retry.'],
]);
let restart, lastDeviceStatus, lastDeviceMessage;
function deviceStatus(status, reason) {
  const message =
    deviceHints.get(reason) ||
    (status === 'error' ? 'Connection failed. Retry the Push connection.' : status);
  if (status !== 'connected') session.cancelRecording();
  if (lastDeviceStatus === status && lastDeviceMessage === message) return;
  lastDeviceStatus = status;
  lastDeviceMessage = message;
  console.log(JSON.stringify({ deviceStatus: `Push 2 ${message}`, deviceState: status }));
}
function startDevice() {
  if (!devicePath || released || closing || device) return;
  const child = spawn(devicePath, [], { stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: '/usr/bin:/bin' } });
  device = child;
  child.stdin.on('error', () => {});
  child.on('error', () => deviceStatus('error'));
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (device !== child || child.stdin.writableEnded || released || closing || line.length > 4096) return;
    try {
      const event = JSON.parse(line);
      if (event.type === 'deviceStatus') {
        if (['connected', 'released', 'error', 'waiting'].includes(event.status))
          deviceStatus(event.status, event.reason);
        return;
      }
      void session.act(event, true).catch(() => {});
    } catch {}
  });
  child.on('close', () => {
    session.cancelRecording();
    device = null;
    if (!released && !closing) restart = setTimeout(startDevice, 1500);
  });
  broadcast();
}
process.on('SIGUSR2', () => {
  if (!released && (lastDeviceStatus === 'error' || lastDeviceStatus === 'released')) {
    clearTimeout(restart);
    deviceStatus('reconnecting');
    if (device) device.stdin.end();
    else startDevice();
    return;
  }
  released = !released;
  if (released) {
    clearTimeout(restart);
    deviceStatus('released');
    device?.stdin.end();
  } else {
    deviceStatus('reconnecting');
    startDevice();
  }
});
const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/favicon.ico', ['../brand/favicon.ico', 'image/x-icon']],
  ['/observation-labels.mjs', ['observation-labels.mjs', 'text/javascript']],
  ['/portfolio-client.mjs', ['portfolio-client.mjs', 'text/javascript']],
  ['/?manageRows=1', ['index.html', 'text/html']],
  ['/customization-client.mjs', ['customization-client.mjs', 'text/javascript']],
  ['/pad-palette.mjs', ['pad-palette.mjs', 'text/javascript']],
  ['/client.mjs', ['client.mjs', 'text/javascript']],
  ['/review.css', ['review.css', 'text/css']],
]);
async function body(req, allowDraft = false) {
  const chunks = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > (allowDraft ? 98304 : 4096)) throw Error('Invalid request');
    chunks.push(part);
  }
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  if (size > 4096 && value?.type !== 'draftEdit') throw Error('Invalid request');
  return value;
}
const cookieName = `gr_${secret().slice(0, 16)}`;
const server = createServer(async (req, res) => {
  const fail = (code) => {
    res.writeHead(code);
    res.end();
  };
  try {
    if (req.headers.host !== new URL(origin).host) return fail(403);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    if (req.method === 'GET' && files.has(req.url)) {
      const [path, type] = files.get(req.url);
      res.setHeader('Content-Type', `${type}; charset=utf-8`);
      res.end(await readFile(new URL(path, import.meta.url)));
      return;
    }
    if (
      req.method === 'POST' &&
      (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
    )
      return fail(403);
    if (req.url === '/pair' && req.method === 'POST') {
      const data = await body(req);
      if (!ticket || data.ticket !== ticket || Date.now() > ticketExpiry) return fail(403);
      ticket = null;
      const key = secret();
      credentials.set(key, Date.now() + 8 * 3600000);
      res.setHeader('Set-Cookie', `${cookieName}=${key}; HttpOnly; SameSite=Strict; Path=/`);
      return fail(204);
    }
    const key = (req.headers.cookie || '')
      .split(';')
      .map((x) => x.trim())
      .find((x) => x.startsWith(`${cookieName}=`))
      ?.split('=')[1];
    if (!(credentials.get(key) > Date.now())) return fail(403);
    if (portfolio && req.method === 'GET' && req.url === '/rows') {
      const choices = await portfolio.choices();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(choices));
      return;
    }
    if (portfolio && req.method === 'POST' && req.url === '/rows') {
      const row = await body(req);
      await portfolio.add(row.projectId, row.docsUrl);
      await session.refresh();
      return fail(204);
    }
    if (req.method === 'GET' && req.url === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      clients.add(res);
      res.write(`data: ${JSON.stringify(currentFrame())}\n\n`);
      const expiry = setTimeout(() => res.end(), credentials.get(key) - Date.now());
      res.on('close', () => {
        clearTimeout(expiry);
        clients.delete(res);
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/act') {
      await session.act(await body(req, true));
      return fail(204);
    }
    return fail(404);
  } catch {
    if (!res.headersSent) fail(400);
    else res.end();
  }
});
function pair() {
  for (const [key, end] of credentials) if (end < Date.now()) credentials.delete(key);
  ticket = secret();
  ticketExpiry = Date.now() + 60000;
  console.log(JSON.stringify({ url: `${origin}/#${ticket}` }));
}
server.listen(0, '127.0.0.1', () => {
  origin = `http://127.0.0.1:${server.address().port}`;
  pair();
  startDevice();
  void session.refresh();
});
const refresh = setInterval(() => void session.refresh(), 15000);
process.on('SIGCONT', () => void session.refresh({ force: true }));
process.on('SIGUSR1', pair);
function stop() {
  if (closing) return;
  closing = true;
  session.cancelRecording();
  clearInterval(refresh);
  clearTimeout(statusTimer);
  clearTimeout(restart);
  device?.stdin.end();
  for (const client of clients) client.end();
  server.close();
  server.closeAllConnections();
  setTimeout(() => {
    device?.kill();
    process.exit(0);
  }, 3000).unref();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
