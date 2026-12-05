// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isId = (x) => typeof x === 'string' && uuid.test(x);
const text = (x, max) =>
  typeof x === 'string' && !!x.trim() && !x.includes('\0') && Buffer.byteLength(x) <= max;
const refused = () =>
  Object.assign(Error('Recheck the enrolled destination and exact message.'), { code: 'DRAFT_NOT_SENT' });
const hash = (value) => createHash('sha256').update(value).digest('hex');
const operator = 'gridlith:operator';
let runtime;
async function loadRuntime() {
  runtime ??= Promise.all([
    import('@concord-ai/concord-mcp/dist/db/index.js'),
    import('@concord-ai/concord-mcp/dist/domain/identity.js'),
    import('@concord-ai/concord-mcp/dist/tools/register-agent.js'),
    import('@concord-ai/concord-mcp/dist/tools/agent-messages.js'),
  ]).then(([db, ids, agents, messages]) => ({ ...db, ...ids, ...agents, ...messages }));
  return runtime;
}

function databasePath(home, scope, filename = 'concord.db') {
  if (typeof process.getuid !== 'function') throw Error('Private Concord storage unavailable.');
  let dir = home;
  if (realpathSync(dir) !== dir) throw Error('Private Concord home unavailable.');
  for (const [i, component] of [
    'Library',
    'Application Support',
    'Gridlith',
    'concord',
    hash(scope),
    '.concord',
  ].entries()) {
    dir = join(dir, component);
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== process.getuid() || (i >= 2 && stat.mode & 0o077))
      throw Error('Private Concord store unavailable.');
  }
  const path = join(dir, filename);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077))
      throw Error('Private Concord database unavailable.');
  }
  const fd = openSync(
    path,
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid() || file.mode & 0o077)
      throw Error('Private Concord database unavailable.');
  } finally {
    closeSync(fd);
  }
  return path;
}
const byId = (repos, nonce) => repos.db.prepare('select * from gridlith_intents where nonce=?').get(nonce);
function verify(repos, row, sessionId, agent) {
  if (!row || row.session !== sessionId || row.agent !== agent) throw refused();
  const msg = repos.agentMessages.get(row.mid);
  if (
    !msg ||
    msg.senderAgentId !== operator ||
    msg.recipientAgentId !== agent ||
    msg.idempotencyKey !== row.nonce
  )
    throw refused();
  return msg;
}
const active = new Set();
const wakeLocks = new Map();
function state(repos, row, sessionId, agent) {
  const msg = verify(repos, row, sessionId, agent);
  let status = row.status;
  if (status === 'claimed') status = active.has(row.mid) ? 'queued' : 'unknown';
  if (
    row.status === 'queued' &&
    (msg.status === 'failed' || (msg.status === 'sent' && Date.parse(msg.expiresAt) <= Date.now()))
  ) {
    status = 'not-sent';
    repos.agentMessages.markFailed(row.mid, 'expired', 'The confirmed message expired before dispatch.');
    repos.db.prepare("update gridlith_intents set status='not-sent' where nonce=?").run(row.nonce);
  }
  const base = {
    requestId: row.nonce,
    status,
    wordingHash: hash(msg.content),
    submittedAt: msg.createdAt,
    ...(row.turn && { turnId: row.turn }),
  };
  if (status === 'replied') {
    const reply = repos.agentMessages.getByIdempotency(agent, `reply-${row.nonce}`);
    if (
      reply?.replyToMessageId !== row.mid ||
      reply.recipientAgentId !== operator ||
      reply.senderAgentId !== agent
    )
      throw Error('Unverified Concord reply.');
    base.replyText = reply.content;
    base.repliedAt = reply.createdAt;
  }
  return base;
}

// Native sessions receive only Gridlith's locally confirmed messages. Concord
// owns the envelope, idempotency key and conversation; this journal binds
// those envelopes to the exact enrollment and claims native dispatch once.
export function createConcordRoute(
  { kind, sessionId, scope },
  { home = homedir(), load = loadRuntime } = {},
) {
  if (kind === 'claude') kind = 'claude-code';
  if (!['codex', 'claude-code'].includes(kind) || !isId(sessionId) || !text(scope, 8192)) throw refused();
  async function run(action) {
    const api = await load();
    const repos = api.openRepositories(databasePath(home, scope));
    const agent = api.agentIdForSession(kind, sessionId);
    try {
      repos.db.exec(`CREATE TABLE IF NOT EXISTS gridlith_enrollments(agent TEXT PRIMARY KEY,session TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS gridlith_intents(seq INTEGER PRIMARY KEY,nonce TEXT UNIQUE NOT NULL,mid TEXT UNIQUE NOT NULL,agent TEXT NOT NULL,session TEXT NOT NULL,destination TEXT NOT NULL,revision TEXT NOT NULL,status TEXT NOT NULL,turn TEXT);
        CREATE INDEX IF NOT EXISTS gridlith_session_intents ON gridlith_intents(agent,seq);`);
      return repos.db
        .transaction(() => {
          repos.db.prepare('insert or ignore into gridlith_enrollments values(?,?)').run(agent, sessionId);
          if (
            repos.db.prepare('select session from gridlith_enrollments where agent=?').get(agent)?.session !==
            sessionId
          )
            throw refused();
          return action(repos, agent, api);
        })
        .immediate();
    } finally {
      repos.db.close();
    }
  }
  return {
    acquireWakeLock() {
      // Use a separate SQLite lock so native I/O never occupies the intent journal.
      // Closing the handle or exiting the receiver releases the OS lock immediately.
      const filename = `codex-wake-${sessionId.toLowerCase()}.db`;
      const key = JSON.stringify([home, scope, filename]);
      // A second local open/close of this file could release process-owned POSIX locks.
      if (wakeLocks.has(key)) return null;
      const lock = new DatabaseSync(databasePath(home, scope, filename));
      try {
        lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
        // Retain the SQLite handle itself until explicit release or process exit.
        wakeLocks.set(key, lock);
        return () => {
          lock.close();
          wakeLocks.delete(key);
        };
      } catch (error) {
        lock.close();
        if (error.errcode === 5) return null; // SQLITE_BUSY: another receiver is waking this session.
        throw error;
      }
    },
    async submit({ requestId, text: wording, destination, revision }) {
      if (!isId(requestId) || !text(wording, 12288) || !text(destination, 1024) || !text(revision, 1024))
        throw refused();
      return run((r, agent, api) => {
        const prior = byId(r, requestId);
        if (prior) {
          const msg = verify(r, prior, sessionId, agent);
          if (msg.content !== wording || prior.destination !== destination || prior.revision !== revision)
            throw refused();
          const { status } = state(r, prior, sessionId, agent);
          if (status === 'not-sent') throw refused();
          return { status: status === 'replied' ? 'accepted' : status, receiptId: requestId };
        }
        const pending = r.db
          .prepare(
            "select * from gridlith_intents where agent=? and status not in ('replied','not-sent') and not (? and status='accepted' and turn is null)",
          )
          // Claude returns a final CLI result. An accepted receipt without a turn ID
          // records a completed invocation which produced no displayable reply.
          .get(agent, Number(kind === 'claude-code'));
        if (pending && state(r, pending, sessionId, agent).status !== 'not-sent') throw refused();
        api.ensureAgentRegistered(r, { agentId: operator, kind: 'gridlith' });
        api.ensureAgentRegistered(r, { agentId: agent, kind });
        const { message } = api.handleSendAgentMessage(r, {
          operation: 'prompt',
          agentId: operator,
          toAgentId: agent,
          content: wording,
          idempotencyKey: requestId,
          expectsReply: true,
        });
        r.db
          .prepare(
            "insert into gridlith_intents(nonce,mid,agent,session,destination,revision,status) values(?,?,?,?,?,?,'queued')",
          )
          .run(requestId, message.messageId, agent, sessionId, destination, revision);
        return { status: 'queued', receiptId: requestId };
      });
    },
    async claim() {
      return run((r, agent) => {
        // Keep one recipient turn in flight. A receiver can independently
        // reconcile an uncertain claim by its native client/turn identity.
        if (
          r.db
            .prepare("select 1 from gridlith_intents where agent=? and status in ('claimed','unknown')")
            .get(agent)
        )
          return null;
        const row = r.db
          .prepare("select * from gridlith_intents where agent=? and status='queued' order by seq limit 1")
          .get(agent);
        if (!row) return null;
        const msg = verify(r, row, sessionId, agent);
        if (state(r, row, sessionId, agent).status === 'not-sent') return null;
        if (msg.status !== 'sent') {
          r.db.prepare("update gridlith_intents set status='unknown' where nonce=?").run(row.nonce);
          return null;
        }
        r.db.prepare("update gridlith_intents set status='claimed' where nonce=?").run(row.nonce);
        active.add(row.mid);
        return {
          requestId: row.nonce,
          messageId: row.mid,
          text: msg.content,
          destination: row.destination,
          revision: row.revision,
        };
      });
    },
    async settle({ requestId, status, turnId, replyText }) {
      if (
        !isId(requestId) ||
        !['unknown', 'accepted', 'replied', 'not-sent'].includes(status) ||
        (turnId != null && !isId(turnId)) ||
        (status === 'replied' && !text(replyText, 98304))
      )
        throw refused();
      return run((r, agent, api) => {
        const row = byId(r, requestId);
        verify(r, row, sessionId, agent);
        if (
          row.status === 'queued' ||
          (row.turn && row.turn !== turnId) ||
          (row.status === 'accepted' && status === 'not-sent') ||
          (row.status === 'not-sent' && status !== 'not-sent')
        )
          throw refused();
        if (row.status === 'replied') {
          const delivered = state(r, row, sessionId, agent);
          if (status === 'replied' && delivered.replyText !== replyText) throw refused();
          return delivered;
        }
        if (row.status === 'accepted' && status === 'unknown') return state(r, row, sessionId, agent);
        if (status === 'not-sent')
          r.agentMessages.markFailed(
            row.mid,
            'target_unreachable',
            'Delivery was declined before the native session accepted it.',
          );
        if (status === 'replied') {
          r.agentMessages.markDelivered(row.mid, kind, turnId || null, {
            session: sessionId,
            via: 'adapter',
          });
          r.agentMessages.markReadByEvidence(agent, [row.mid], {
            session: sessionId,
            via: 'adapter',
            evidence: 'transcript',
          });
          api.handleSendAgentMessage(r, {
            operation: 'reply',
            agentId: agent,
            replyToMessageId: row.mid,
            content: replyText,
            idempotencyKey: `reply-${requestId}`,
          });
        } else if (status === 'accepted') {
          r.agentMessages.markDelivered(row.mid, kind, turnId || null, {
            session: sessionId,
            via: 'adapter',
          });
        }
        r.db
          .prepare('update gridlith_intents set status=?,turn=coalesce(turn,?) where nonce=?')
          .run(status, turnId ?? null, requestId);
        active.delete(row.mid);
        return state(r, byId(r, requestId), sessionId, agent);
      });
    },
    read(requestId) {
      if (!isId(requestId)) throw refused();
      return run((r, agent) => {
        const row = byId(r, requestId);
        return row ? state(r, row, sessionId, agent) : null;
      });
    },
    latest() {
      return run((r, agent) => {
        const row = r.db
          .prepare('select * from gridlith_intents where agent=? order by seq desc limit 1')
          .get(agent);
        return row ? state(r, row, sessionId, agent) : null;
      });
    },
  };
}
