// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from 'node:crypto';
import { open } from 'node:fs/promises';
import { createServer } from 'node:http';
import { RECONCILIATION_TIMEOUT_MS } from '@gridlith/paperclip/host';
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
export async function startPairedView(entry, openSession, { port = 0, now = Date.now } = {}) {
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
      if (!req.url.startsWith('/session/')) return sendAsset(req, res, entry);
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
        try {
          sessions.set(token, {
            expires: now() + 15 * 60000,
            ...openSession(),
            busy: new Set(),
          });
        } catch {
          return reply(res, 503, { error: 'source-unavailable' });
        }
        codes.delete(credential);
        return reply(res, 200, { token, sources: sessions.get(token).sources });
      }
      const session = sessions.get(credential);
      if (!session) return reply(res, 401, { error: 'pairing-required' });
      const read = session.readers.get(req.url);
      if (!read) return reply(res, 404, { error: 'unknown-source' });
      if (session.busy.has(req.url)) return reply(res, 429, { error: 'read-in-progress' });
      session.busy.add(req.url);
      const controller = new AbortController();
      res.on('close', () => controller.abort());
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(RECONCILIATION_TIMEOUT_MS)]);
      try {
        const { body, observedAt } = await read(signal);
        const validUntil = Math.min(session.expires, observedAt + 15000);
        if (now() >= session.expires || !sessions.has(credential))
          return reply(res, 401, { error: 'pairing-required' });
        if (!Number.isSafeInteger(observedAt) || now() >= validUntil)
          return reply(res, 503, { error: 'source-unavailable' });
        return reply(res, 200, { ...body, validUntil });
      } catch (error) {
        return reply(res, error?.name === 'ProviderAccessDenied' ? 403 : 503, {
          error: 'source-unavailable',
        });
      } finally {
        session.busy.delete(req.url);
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
      return `${origin}${entry}#${code}`;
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

export async function runView(start) {
  if (!process.argv[2]) throw new Error('Expected a config path.');
  const tty = await open('/dev/tty', 'w');
  const view = await start(process.argv[2]);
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
