// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, realpath, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { readPilotRollout } from './codex-rollout.mjs';
import { advanceCodexWake } from './codex-wake.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const defaultBox = () => join(homedir(), 'Library', 'Application Support', 'Gridlith', 'thread-outbox');
const refused = () =>
  Object.assign(Error('Review the registered chat and exact message again.'), { code: 'DRAFT_NOT_SENT' });
function validId(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw refused();
  return value;
}
function validText(value) {
  return typeof value === 'string' && !!value.trim() && Buffer.byteLength(value) <= 12288;
}

async function privateDirectory(path) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('Private chat directory required.');
}
async function directory(root, threadId) {
  validId(threadId);
  if (typeof process.getuid !== 'function')
    throw Error('Private thread storage requires POSIX file ownership.');
  await mkdir(root, { recursive: true, mode: 0o700 });
  await privateDirectory(root);
  const dir = join(root, threadId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await privateDirectory(dir);
  return dir;
}
// Publish a complete, immutable record once. A process exit before linking cannot expose a partial message.
async function insert(path, record) {
  const temporary = join(dirname(path), `.${randomUUID()}`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(record));
    await handle.sync();
    await link(temporary, path);
    const dir = await open(dirname(path), 'r');
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  } finally {
    await handle.close();
    await unlink(temporary);
  }
}
async function read(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o077 || info.size > 98304)
      throw Error();
    return JSON.parse(await file.readFile('utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw Error('Private chat record unavailable.');
  } finally {
    await file?.close();
  }
}
async function records(dir, threadId) {
  const entries = await readdir(dir);
  const rows = [];
  for (const file of entries) {
    const id = file.slice(0, -5);
    if (!file.endsWith('.json') || !uuid.test(id)) continue;
    const row = await read(join(dir, file));
    if (row?.threadId !== threadId || row.requestId !== id || !validText(row.text))
      throw Error('Invalid chat record.');
    const receipt = await read(join(dir, `${id}.receipt`));
    const claimed = entries.includes(`${id}.claim`);
    const status = receipt?.status ?? (claimed || row.status === 'sending' ? 'unknown' : 'queued');
    rows.push({ requestId: id, status, createdAt: row.createdAt });
  }
  return rows.sort((a, b) => a.createdAt - b.createdAt || a.requestId.localeCompare(b.requestId));
}
export async function listQueuedThreadMessages(threadId, root = defaultBox()) {
  const dir = await directory(root, threadId);
  return (await records(dir, threadId)).filter((row) => row.status === 'queued').map((row) => row.requestId);
}
export async function claimQueuedThreadMessage(threadId, requestId, root = defaultBox()) {
  const dir = await directory(root, threadId);
  const base = join(dir, validId(requestId));
  const row = await read(`${base}.json`);
  if (
    row?.threadId !== threadId ||
    row.requestId !== requestId ||
    row.status !== 'queued' ||
    !validText(row.text)
  )
    throw Error('No matching queued confirmation.');
  await insert(`${base}.claim`, { requestId });
  return { threadId, requestId, text: row.text };
}
export async function recordThreadDelivery(threadId, requestId, status, root = defaultBox()) {
  const dir = await directory(root, threadId);
  const base = join(dir, validId(requestId));
  const row = await read(`${base}.json`);
  if (
    !['accepted', 'unknown'].includes(status) ||
    row?.threadId !== threadId ||
    row.requestId !== requestId ||
    (row.status !== 'sending' && !(await read(`${base}.claim`)))
  )
    throw Error('No claimed chat delivery.');
  await insert(`${base}.receipt`, { threadId, requestId, status });
}

// A local owner can report notLoaded for a thread that is active on another host.
export function codexActivityState(status) {
  if (status?.type === 'idle') return 'idle';
  if (status?.type !== 'active' || !Array.isArray(status.activeFlags)) return undefined;
  if (status.activeFlags.some((flag) => flag === 'waitingOnUserInput' || flag === 'waitingOnApproval'))
    return 'attention';
  return status.activeFlags.length === 0 ? 'working' : undefined;
}

export async function openOwner() {
  // This published control socket is the endpoint used by `codex app-server proxy`.
  const { default: WebSocket } = await import('ws');
  const path = join(homedir(), '.codex', 'app-server-control', 'app-server-control.sock');
  await privateDirectory(dirname(path));
  const target = await realpath(path);
  await privateDirectory(dirname(target));
  const stat = await lstat(target);
  if (!stat.isSocket() || stat.uid !== process.getuid()) throw Error('Codex socket unavailable.');
  const ws = new WebSocket(`ws+unix://${target}:/`, {
    handshakeTimeout: 1500,
    perMessageDeflate: false,
    maxPayload: 1024 * 1024,
  });
  const pending = new Map();
  let serial = 0;
  const closed = () => {
    for (const p of pending.values()) p.reject(Error('Codex disconnected.'));
  };
  ws.on('error', closed);
  ws.on('close', closed);
  ws.on('message', (raw) => {
    try {
      const reply = JSON.parse(raw);
      const wait = pending.get(reply.id);
      if (!wait || reply.method) return;
      if (reply.error) wait.reject(Error('Codex declined the request.'));
      else wait.resolve(reply.result);
    } catch {
      ws.terminate();
    }
  });
  async function rpc(method, params) {
    const id = ++serial;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        timer = setTimeout(() => reject(Error('Codex response timed out.')), 3000);
        ws.send(JSON.stringify({ id, method, params }), (err) => {
          if (err) reject(Error('Codex connection failed.'));
        });
      });
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }
  try {
    await once(ws, 'open');
    await rpc('initialize', {
      clientInfo: { name: 'gridlith', title: 'Gridlith', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    ws.send(JSON.stringify({ method: 'initialized' }));
    return { rpc, close: () => ws.terminate() };
  } catch (error) {
    ws.terminate();
    throw error;
  }
}

async function threadInfo(rpc, threadId) {
  const { thread } = await rpc('thread/read', { threadId, includeTurns: false });
  if (thread?.id !== threadId || thread.parentThreadId || thread.ephemeral)
    throw Error('Registered chat unavailable.');
  return thread;
}
async function lastTurn(rpc, threadId) {
  const page = await rpc('thread/turns/list', {
    threadId,
    limit: 1,
    sortDirection: 'desc',
    itemsView: 'notLoaded',
  });
  return page.data?.[0];
}
async function latestText(rpc, threadId) {
  const turn = await lastTurn(rpc, threadId);
  if (!uuid.test(turn?.id)) return;
  const page = await rpc('thread/items/list', {
    threadId,
    turnId: turn.id,
    limit: 12,
    sortDirection: 'desc',
    deferOutput: {},
  });
  for (const entry of page.data ?? []) {
    if (entry.turnId !== turn.id) continue;
    const item = entry.item;
    const observed = {
      textTurnId: turn.id,
      textAtMs:
        entry.completedAtMs ??
        entry.startedAtMs ??
        item?.completedAtMs ??
        item?.startedAtMs ??
        (typeof turn.startedAt === 'number' ? turn.startedAt * 1000 : undefined),
    };
    if (
      item?.type === 'agentMessage' &&
      !item.moderation?.moderated &&
      typeof item.text === 'string' &&
      item.text.trim()
    )
      return { ...observed, text: item.text.slice(0, 16000) };
    if (item?.type === 'userMessage' && Array.isArray(item.content)) {
      const text = item.content
        .filter((p) => p.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text)
        .join('\n')
        .trim();
      if (text) return { ...observed, text: text.slice(0, 16000) };
    }
  }
}
function turnTime(id) {
  // Native turn UUIDv7s encode their creation millisecond. Never sort arbitrary UUIDs.
  return uuid.test(id) && id[14] === '7' ? Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16) : NaN;
}
function padText(native, receipt) {
  if (receipt?.status !== 'replied' || !receipt.replyText) return native?.text;
  if (
    native?.text &&
    uuid.test(native.textTurnId) &&
    uuid.test(receipt.turnId) &&
    native.textTurnId !== receipt.turnId
  ) {
    const nativeTime = turnTime(native.textTurnId),
      answeredTime = turnTime(receipt.turnId);
    if (
      nativeTime > answeredTime ||
      (Number.isFinite(native.textAtMs) &&
        native.textAtMs > Date.parse(receipt.repliedAt) &&
        !(nativeTime < answeredTime))
    )
      return native.text;
  }
  return receipt.replyText;
}
async function ownedDelivery(rpc, threadId) {
  const thread = await threadInfo(rpc, threadId);
  if (thread.canAcceptDirectInput === false || !['active', 'idle'].includes(thread.status?.type)) return null;
  let cursor;
  const seen = new Set();
  do {
    const page = await rpc('thread/loaded/list', { limit: 100, ...(cursor && { cursor }) });
    if (page.data?.includes(threadId)) {
      if (thread.status.type === 'idle') return { method: 'turn/start' };
      const turn = await lastTurn(rpc, threadId);
      if (turn?.status === 'inProgress' && uuid.test(turn.id))
        return { method: 'turn/steer', expectedTurnId: turn.id };
      return null;
    }
    cursor = page.nextCursor;
    if (seen.has(cursor)) break;
    seen.add(cursor);
  } while (cursor && seen.size < 100);
  return null;
}
export function createCodexThreadSource(
  { threadId, title },
  {
    connect = openOwner,
    root = defaultBox(),
    readHandoff,
    pilotThreadId,
    observeRollout = readPilotRollout,
    concordRoute,
    writerClosed,
  } = {},
) {
  validId(threadId);
  if (typeof title !== 'string' || !title.trim() || title.length > 256 || /\p{Cc}/u.test(title))
    throw refused();
  const id = `codex:${threadId}`,
    projectId = `codex-project:${threadId}`,
    url = `codex://threads/${threadId}`;
  const destination = `${title} · Codex chat ${threadId}`;
  const pilotRoute = pilotThreadId === threadId ? concordRoute : undefined;
  const advance = (rpc) =>
    advanceCodexWake({
      rpc,
      threadId,
      destination,
      concordRoute: pilotRoute,
      threadInfo,
      ownedDelivery,
      observeRollout,
      writerClosed,
    });
  return {
    async listSnapshot() {
      let owner, native, activity, nativeReceipt;
      try {
        owner = await connect();
        const thread = await threadInfo(owner.rpc, threadId);
        if (pilotRoute) nativeReceipt = await advance(owner.rpc).catch(() => null);
        activity = codexActivityState(thread.status);
        if (pilotThreadId === threadId && thread.status?.type === 'notLoaded') {
          const persisted = await observeRollout(thread, threadId);
          activity = persisted?.activity;
          if (persisted?.text) native = persisted;
        }
        native ||= await latestText(owner.rpc, threadId).catch(() => null);
      } catch {
      } finally {
        owner?.close();
      }
      const dir = await directory(root, threadId);
      const latest =
        (pilotRoute && (nativeReceipt || (await pilotRoute.latest()))) ||
        (await records(dir, threadId)).at(-1);
      let text = padText(native, latest);
      if (!text && readHandoff) {
        const h = await readHandoff(threadId);
        if (h && (!h.threadId || h.threadId === threadId) && typeof h.text === 'string')
          text = h.text.slice(0, 16000);
      }
      text ||= 'Registered chat. Dictate a message to continue this conversation.';
      const item = {
        id,
        threadId,
        taskId: id,
        sourceKind: 'codex-thread',
        projectId,
        projectName: title,
        title,
        sourceUrl: url,
        draftUrl: url,
        ...(pilotRoute &&
          ['queued', 'unknown', 'accepted'].includes(latest?.status) && { awaitingReply: true }),
        threadDestination: destination,
        agentDestination: destination,
        options: [],
        text,
        status: { working: 'running', idle: 'idle', attention: 'blocked' }[activity] || 'stale',
        needsAttention: activity === 'attention',
        revision: createHash('sha256')
          .update(JSON.stringify([threadId, title, text]))
          .digest('hex'),
        ...(latest && {
          deliveryReceipt: {
            requestId: latest.requestId,
            status: latest.status,
            ...(latest.replyText && { replyText: latest.replyText }),
          },
        }),
      };
      return { projects: [{ id: projectId, name: title }], items: [item], completedIds: [] };
    },
    async dispatchDraft({ mode, item, text, requestId }) {
      if (
        mode !== 'thread' ||
        item?.id !== id ||
        item.threadId !== threadId ||
        item.draftUrl !== url ||
        item.threadDestination !== destination ||
        item.sourceKind !== 'codex-thread' ||
        !validText(text)
      )
        throw refused();
      validId(requestId);
      if (pilotRoute) {
        const submitted = await pilotRoute.submit({ requestId, text, destination, revision: item.revision });
        let owner;
        try {
          owner = await connect();
          const receipt = await advance(owner.rpc);
          if (receipt?.requestId === requestId && receipt.status === 'unknown')
            throw Error('Delivery unverified.');
          return {
            status:
              receipt?.requestId === requestId && ['accepted', 'replied'].includes(receipt.status)
                ? 'accepted'
                : 'queued',
            receiptId: requestId,
          };
        } catch (error) {
          if (!owner) return submitted;
          throw error;
        } finally {
          owner?.close();
        }
      }
      let owner, route;
      try {
        try {
          owner = await connect();
          route = await ownedDelivery(owner.rpc, threadId);
        } catch {}
        const dir = await directory(root, threadId);
        const status = route ? 'sending' : 'queued';
        await insert(join(dir, `${requestId}.json`), {
          threadId,
          requestId,
          text,
          status,
          createdAt: Date.now(),
        });
        if (!route) return { status: 'queued', receiptId: requestId };
        const params = {
          threadId,
          clientUserMessageId: requestId,
          input: [{ type: 'text', text, text_elements: [] }],
          ...(route.expectedTurnId && { expectedTurnId: route.expectedTurnId }),
        };
        const result = await owner.rpc(route.method, params);
        const valid = route.expectedTurnId
          ? result?.turnId === route.expectedTurnId
          : uuid.test(result?.turn?.id);
        if (!valid) throw Error('Chat delivery unverified.');
        await recordThreadDelivery(threadId, requestId, 'accepted', root);
        return { status: 'accepted', receiptId: requestId };
      } finally {
        owner?.close();
      }
    },
  };
}
