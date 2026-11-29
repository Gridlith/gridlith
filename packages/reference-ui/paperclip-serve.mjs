// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createPaperclipProvider } from '@gridlith/paperclip';
import { sendAsset } from './assets.mjs';

const secret = () => randomBytes(32).toString('base64url');
function reply(res, status, body) {
  res
    .writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    })
    .end(JSON.stringify(body));
}
export async function startPaperclipView(config, { port = 0, now = Date.now } = {}) {
  // Only this trusted host supplies the upstream origin, account, mappings and credential.
  createPaperclipProvider(config);
  const codes = new Map(),
    sessions = new Map();
  let host, origin;
  function prune() {
    for (const [code, expiry] of codes) if (expiry <= now()) codes.delete(code);
    for (const [token, s] of sessions) if (s.expires <= now()) sessions.delete(token);
  }
  const server = createServer(
    { requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 8192 },
    async (req, res) => {
      const site = req.headers['sec-fetch-site'];
      if (
        req.headers.host !== host ||
        (req.headers.origin !== undefined && req.headers.origin !== origin) ||
        (site !== undefined && site !== 'none' && site !== 'same-origin')
      )
        return reply(res, 403, { error: 'forbidden' });
      if (req.url !== '/session/pair' && req.url !== '/session/snapshot') return sendAsset(req, res, true);
      if (
        req.method !== 'POST' ||
        req.headers.origin !== origin ||
        site !== 'same-origin' ||
        req.headers['transfer-encoding'] ||
        Number(req.headers['content-length'] ?? 0) !== 0
      )
        return reply(res, 403, { error: 'forbidden' });
      prune();
      const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '');
      const credential = match?.[1];
      if (req.url === '/session/pair') {
        if (!credential || sessions.size >= 16 || !codes.has(credential))
          return reply(res, 401, { error: 'pairing-required' });
        const token = secret();
        sessions.set(token, {
          expires: now() + 15 * 60000,
          sequence: null,
          provider: createPaperclipProvider(config),
          busy: false,
        });
        codes.delete(credential);
        return reply(res, 200, { token });
      }
      const session = sessions.get(credential);
      if (!session) return reply(res, 401, { error: 'pairing-required' });
      if (session.busy) return reply(res, 429, { error: 'read-in-progress' });
      session.busy = true;
      const controller = new AbortController();
      res.on('close', () => controller.abort());
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
      try {
        await session.provider.discover(signal);
        const snapshot = await session.provider.snapshot({ signal, previousSequence: session.sequence });
        const validUntil = Math.min(session.expires, snapshot.observedAt + 15000);
        if (now() >= validUntil || !sessions.has(credential))
          return reply(res, 401, { error: 'pairing-required' });
        session.sequence = snapshot.sequence;
        return reply(res, 200, { snapshot, validUntil, sourceOrigin: config.origin });
      } catch (error) {
        return reply(res, error?.name === 'ProviderAccessDenied' ? 403 : 503, {
          error: 'source-unavailable',
        });
      } finally {
        session.busy = false;
      }
    },
  );
  server.maxConnections = 48;
  server.maxHeadersCount = 32;
  server.keepAliveTimeout = 3000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  host = `127.0.0.1:${server.address().port}`;
  origin = `http://${host}`;
  return {
    origin,
    issuePairingUrl() {
      prune();
      if (codes.size >= 16) throw new Error('Too many pending browser pairings.');
      const code = secret();
      codes.set(code, now() + 60000);
      return `${origin}/paperclip#${code}`;
    },
    async close() {
      codes.clear();
      sessions.clear();
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await closed;
    },
  };
}

async function main() {
  if (!process.argv[2]) throw new Error('Expected a config path.');
  const file = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const { origin, companyId, companyPrefix, companyName, workspaceId, projects } = file;
  const config = {
    origin,
    allowedOrigins: [origin],
    companyId,
    companyPrefix,
    companyName,
    workspaceId,
    projects,
  };
  if (file.anonymousLoopback !== true || !['127.0.0.1', '[::1]'].includes(new URL(origin).hostname))
    config.token = () => process.env.PAPERCLIP_READ_TOKEN;
  const tty = await open('/dev/tty', 'w');
  const view = await startPaperclipView(config);
  const show = () => tty.write(`Open this one-use link within 60 seconds:\n${view.issuePairingUrl()}\n`);
  await show();
  process.on('SIGUSR1', () => {
    void show().catch(() => {});
  });
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    await view.close();
    await tty.close();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error('Cannot open the Paperclip view. Check the local config and controlling terminal.');
    process.exitCode = 1;
  });
}
