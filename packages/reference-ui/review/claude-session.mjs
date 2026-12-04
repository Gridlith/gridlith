// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pilotCwd, readTurn, startClaude, uuid } from './claude-session-cli.mjs';
import { claudeConcordRelay } from './claude-session-concord.mjs';

const active = new Set();
const pendingReceipts = new Map();
const refusal = () =>
  Object.assign(Error('Review the enrolled Claude session and exact wording again.'), {
    code: 'DRAFT_NOT_SENT',
  });
const digest = (...fields) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
function privateJournalPath(home) {
  const dir = join(home, 'Library', 'Application Support', 'Gridlith', 'claude-delivery');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o077 || realpathSync(dir) !== dir)
    throw Error('Private delivery journal unavailable.');
  const path = join(dir, 'receipts.sqlite');
  const fd = openSync(
    path,
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.uid !== process.getuid() || file.mode & 0o077)
      throw Error('Private delivery journal unavailable.');
  } finally {
    closeSync(fd);
  }
  return path;
}
function withJournal(path, action) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS receipts (
      seq INTEGER PRIMARY KEY, session TEXT NOT NULL, nonce TEXT NOT NULL, fingerprint TEXT NOT NULL,
      status TEXT NOT NULL, owner INTEGER NOT NULL, child INTEGER, UNIQUE(session,nonce)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS session_sender ON receipts(session) WHERE status='sending';`);
    return action(db);
  } finally {
    db.close();
  }
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}
function latest(db, id) {
  const row = db.prepare('SELECT * FROM receipts WHERE session=? ORDER BY seq DESC LIMIT 1').get(id);
  if (row?.status === 'sending' && row.child && !alive(row.owner) && !alive(row.child)) {
    db.prepare("UPDATE receipts SET status='unknown' WHERE seq=? AND status='sending'").run(row.seq);
    row.status = 'unknown';
  }
  return row;
}
const key = (home, row) => JSON.stringify([home, row.session, row.nonce]);
function receipt(home, row) {
  if (!row) return undefined;
  const sending = row.status === 'sending';
  // A started request never goes back into the queue. A replacement host
  // cannot attest what the previous process delivered.
  const status = sending ? (active.has(key(home, row)) ? 'queued' : 'unknown') : row.status;
  return { requestId: row.nonce, status };
}

export function createClaudeSessionSource(
  { sessionId, title, cwd },
  {
    home = homedir(),
    platform = process.platform,
    journalPath = privateJournalPath,
    concordRoute,
    observe = readTurn,
    start = startClaude,
    onStatusChange = () => {},
  } = {},
) {
  if (
    typeof sessionId !== 'string' ||
    !uuid.test(sessionId) ||
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 256 ||
    /\p{Cc}/u.test(title) ||
    cwd !== pilotCwd(home)
  )
    throw refusal();
  const id = `claude-code:${sessionId}`,
    projectId = `claude-project:${sessionId}`;
  const url = `claude-code://sessions/${sessionId}`,
    destination = `${title} · Claude Code session ${sessionId}`;
  const scope = JSON.stringify([home, sessionId]);
  const journal = (action) =>
    withJournal(journalPath(home), (db) => {
      const terminal = pendingReceipts.get(scope);
      if (terminal) {
        db.prepare("UPDATE receipts SET status=? WHERE session=? AND nonce=? AND status='sending'").run(
          terminal.status,
          sessionId,
          terminal.requestId,
        );
        pendingReceipts.delete(scope);
      }
      return action(db);
    });
  const supported = platform === 'darwin';
  const revision = (turn) => digest(sessionId, title, turn?.id);
  const notify = () => {
    try {
      onStatusChange();
    } catch {}
  };
  const relay =
    concordRoute &&
    claudeConcordRelay({ route: concordRoute, home, sessionId, destination, revision, start, notify });
  return {
    async listSnapshot() {
      let turn;
      try {
        if (supported) turn = await observe(home, sessionId);
      } catch {}
      let deliveryReceipt,
        running = false,
        unavailable = false;
      if (supported && relay) {
        try {
          ({ deliveryReceipt, running } = await relay.snapshot(turn));
        } catch {
          unavailable = true;
        }
      } else if (supported) {
        const row = journal((db) => latest(db, sessionId));
        deliveryReceipt = receipt(home, row);
        running = deliveryReceipt?.status === 'queued';
        unavailable = row?.status === 'sending' && !running;
      }
      const pending =
        relay &&
        (['unknown', 'queued'].includes(deliveryReceipt?.status) ||
          (deliveryReceipt?.status === 'accepted' && !!deliveryReceipt.turnId));
      const status = running ? 'running' : unavailable || pending || !turn?.idle ? 'stale' : 'idle';
      const newerNativeTurn = Date.parse(turn?.timestamp) > Date.parse(deliveryReceipt?.repliedAt);
      const latestText = newerNativeTurn ? turn.text : deliveryReceipt?.replyText || turn?.text;
      const text = supported
        ? latestText || 'Enrolled Claude session. Latest message unavailable.'
        : 'The enrolled Claude session is available on its Mac.';
      return {
        projects: [{ id: projectId, name: title }],
        completedIds: [],
        items: [
          {
            id,
            taskId: id,
            threadId: sessionId,
            chatId: sessionId,
            sourceKind: 'claude-thread',
            projectId,
            projectName: title,
            title,
            ...(status === 'idle' && { draftUrl: url }),
            threadDestination: destination,
            agentDestination: destination,
            options: [],
            text,
            status,
            needsAttention: false,
            revision: revision(turn),
            ...(deliveryReceipt && { deliveryReceipt }),
          },
        ],
      };
    },
    async dispatchDraft({ mode, item, text, requestId }) {
      if (
        !supported ||
        mode !== 'thread' ||
        item?.sourceKind !== 'claude-thread' ||
        item?.id !== id ||
        item?.threadId !== sessionId ||
        item?.chatId !== sessionId ||
        item?.draftUrl !== url ||
        item?.threadDestination !== destination ||
        item?.agentDestination !== destination ||
        typeof requestId !== 'string' ||
        !uuid.test(requestId) ||
        typeof text !== 'string' ||
        !text.trim() ||
        Buffer.byteLength(text) > 12288 ||
        text.includes('\0')
      )
        throw refusal();
      const fingerprint = digest(destination, text);
      const turn = await observe(home, sessionId).catch(() => null);
      if (relay) return relay.send({ requestId, text, destination, revision: item.revision }, turn);
      const result = journal((db) => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const prior = db
            .prepare('SELECT * FROM receipts WHERE session=? AND nonce=?')
            .get(sessionId, requestId);
          if (prior) {
            if (prior.fingerprint !== fingerprint) throw refusal();
            db.exec('COMMIT');
            return { status: receipt(home, prior).status, receiptId: requestId };
          }
          if (!turn?.idle || revision(turn) !== item.revision) throw refusal();
          const sender = latest(db, sessionId);
          // An orphan with no recorded child PID cannot safely be retried.
          if (sender?.status === 'sending') throw refusal();
          db.prepare(
            "INSERT INTO receipts (session,nonce,fingerprint,status,owner) VALUES(?,?,?,'sending',?)",
          ).run(sessionId, requestId, fingerprint, process.pid);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      });
      if (result) return result;
      const runKey = key(home, { session: sessionId, nonce: requestId });
      const finish = (status) => {
        pendingReceipts.set(scope, { requestId, status });
        active.delete(runKey);
        try {
          journal(() => {});
        } finally {
          notify();
        }
      };
      try {
        const child = start(home, sessionId, text);
        // Attach the completion observer before doing any more fallible work.
        active.add(runKey);
        void child.result
          .then(
            () => finish('accepted'),
            () => finish('unknown'),
          )
          .catch(() => {});
        journal((db) =>
          db
            .prepare('UPDATE receipts SET child=? WHERE session=? AND nonce=?')
            .run(child.pid ?? null, sessionId, requestId),
        );
        notify();
        return { status: 'queued', receiptId: requestId };
      } catch {
        if (!active.has(runKey)) finish('unknown');
        throw Error('Claude delivery unverified.');
      }
    },
  };
}
