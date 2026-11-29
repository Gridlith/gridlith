// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ExecutionState, Scope, TaskStatus } from '@gridlith/core';
import { type WebSocket, WebSocketServer } from 'ws';
import type { Replica } from './replica.js';

export interface ViewRequest {
  readonly bank: number;
  readonly page: number;
  readonly selectedId: string | null;
}
export interface ViewCell {
  readonly row: number;
  readonly column: number;
  readonly taskId: string;
  readonly projectId: string;
  readonly label: string;
  readonly status: TaskStatus;
  readonly attention: 'none' | 'human' | 'review' | 'collaboration' | 'provider';
}
export type ProjectViewport = (
  state: ExecutionState,
  scope: Scope,
  request: ViewRequest,
) => readonly ViewCell[];
interface Session {
  expires: number;
  sockets: Set<WebSocket>;
}
const statuses = new Set([
  'queued',
  'running',
  'blocked',
  'review',
  'done',
  'cancelled',
  'failed',
  'unknown',
]);
const attention = new Set(['none', 'human', 'review', 'collaboration', 'provider']);
function stringField(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}
function index(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < limit;
}
function object(value: unknown, keys: string[]): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  );
}
// Reconstruct each wire object. Projection extensions cannot accidentally serialize provider metadata.
function wireCells(cells: readonly ViewCell[]) {
  if (!Array.isArray(cells) || cells.length > 64) throw new Error('Invalid viewport.');
  const positions = new Set<number>();
  return cells.map((cell) => {
    const { row, column, taskId, projectId, label, status, attention: reason } = cell;
    if (
      !index(row, 8) ||
      !index(column, 8) ||
      positions.has(row * 8 + column) ||
      !stringField(taskId, 256) ||
      !stringField(projectId, 256) ||
      !stringField(label, 256) ||
      !statuses.has(status) ||
      !attention.has(reason)
    )
      throw new Error('Invalid viewport.');
    positions.add(row * 8 + column);
    return { row, column, taskId, projectId, label, status, attention: reason };
  });
}

export interface BridgeOptions {
  replica: Replica;
  project: ProjectViewport;
  port?: number;
  origins?: readonly string[];
  now?: () => number;
  pairTtlMs?: number;
  sessionTtlMs?: number;
}
export async function startBridge(options: BridgeOptions) {
  const now = options.now ?? Date.now;
  const pairTtl = options.pairTtlMs ?? 60000,
    sessionTtl = options.sessionTtlMs ?? 3600000;
  if (!index(pairTtl - 1, 300000) || !index(sessionTtl - 1, 86400000))
    throw new RangeError('Invalid pairing or session lifetime.');
  const origins = new Set(options.origins ?? []);
  for (const origin of origins) {
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin)
      throw new Error('Expected an exact browser origin.');
  }
  const codes = new Map<string, number>(),
    sessions = new Map<string, Session>();
  function revoke(token: string) {
    const session = sessions.get(token);
    sessions.delete(token);
    for (const ws of session?.sockets ?? []) ws.close(1008, 'Session ended');
  }
  function prune() {
    for (const [code, expires] of codes) if (expires <= now()) codes.delete(code);
    for (const [token, session] of sessions) if (session.expires <= now()) revoke(token);
  }
  const server = createServer(
    { requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 8192 },
    (_req, res) => {
      res.writeHead(404, { 'Cache-Control': 'no-store' });
      res.end();
    },
  );
  server.maxConnections = 64;
  server.maxHeadersCount = 32;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on('upgrade', (req, socket, head) => {
    if (
      req.headers.host !== host ||
      req.url !== '/v1' ||
      (req.headers.origin !== undefined && !origins.has(req.headers.origin)) ||
      wss.clients.size >= 32
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
  });
  wss.on('connection', (ws) => {
    let token: string | undefined;
    let idle = setTimeout(() => ws.terminate(), 5000);
    idle.unref();
    let windowStart = now(),
      requests = 0;
    function send(data: unknown) {
      if (ws.bufferedAmount > 131072) {
        ws.terminate();
        return;
      }
      ws.send(JSON.stringify(data));
    }
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearTimeout(idle);
      if (token) sessions.get(token)?.sockets.delete(ws);
    });
    ws.on('message', (raw, binary) => {
      try {
        if (binary) throw new Error();
        if (now() - windowStart >= 1000) {
          windowStart = now();
          requests = 0;
        }
        if (++requests > 32) throw new Error();
        const msg: unknown = JSON.parse(raw.toString());
        prune();
        if (!token) {
          if (
            object(msg, ['v', 'op', 'code']) &&
            msg.v === 1 &&
            msg.op === 'pair' &&
            typeof msg.code === 'string' &&
            sessions.size < 32 &&
            codes.has(msg.code)
          ) {
            token = randomBytes(32).toString('base64url');
            sessions.set(token, { expires: now() + sessionTtl, sockets: new Set([ws]) });
            codes.delete(msg.code);
            send({ v: 1, op: 'paired', token });
          } else if (
            object(msg, ['v', 'op', 'token']) &&
            msg.v === 1 &&
            msg.op === 'resume' &&
            typeof msg.token === 'string' &&
            sessions.has(msg.token)
          ) {
            token = msg.token;
            sessions.get(token)?.sockets.add(ws);
            send({ v: 1, op: 'resumed' });
          } else throw new Error();
        } else {
          if (
            !sessions.has(token) ||
            !object(msg, ['v', 'op', 'bank', 'page', 'selectedId']) ||
            msg.v !== 1 ||
            msg.op !== 'view' ||
            !index(msg.bank, 65536) ||
            !index(msg.page, 65536) ||
            !(msg.selectedId === null || stringField(msg.selectedId, 256))
          )
            throw new Error();
          const request = { bank: msg.bank, page: msg.page, selectedId: msg.selectedId };
          const cells = wireCells(options.project(options.replica.state, options.replica.scope, request));
          send({
            v: 1,
            op: 'viewport',
            freshness: options.replica.freshness,
            sequence: options.replica.sequence,
            ...request,
            cells,
          });
        }
        clearTimeout(idle);
        idle = setTimeout(() => ws.terminate(), 60000);
        idle.unref();
      } catch {
        ws.close(1008, 'Invalid or unauthorized request');
      }
    });
  });
  options.replica.start();
  let stopped = false;
  return {
    url: `ws://${host}/v1`,
    issuePairingCode() {
      prune();
      if (stopped || codes.size >= 16) throw new Error('Pairing unavailable.');
      const code = randomBytes(24).toString('base64url');
      codes.set(code, now() + pairTtl);
      return code;
    },
    revoke,
    async close() {
      if (stopped) return;
      stopped = true;
      codes.clear();
      sessions.clear();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await Promise.all([closed, options.replica.stop()]);
    },
  };
}
