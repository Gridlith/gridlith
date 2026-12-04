// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  claimQueuedThreadMessage,
  createCodexThreadSource,
  listQueuedThreadMessages,
  recordThreadDelivery,
} from '../review/codex-thread.mjs';

async function fixture(t, type = 'active', activeFlags = []) {
  const root = await mkdtemp(join(tmpdir(), 'gridlith-thread-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const threadId = randomUUID(),
    turnId = randomUUID(),
    requestId = randomUUID();
  const writes = [];
  const registration = { threadId, title: 'Sample chat' };
  const connect = async () => ({
    close() {},
    async rpc(method, p) {
      if (method === 'thread/read') {
        assert.deepEqual(p, { threadId, includeTurns: false });
        return {
          thread: { id: threadId, status: { type, activeFlags }, parentThreadId: null, ephemeral: false },
        };
      }
      if (method === 'thread/loaded/list')
        return { data: type === 'unowned' ? [] : [threadId], nextCursor: null };
      if (method === 'thread/turns/list') {
        assert.equal(p.itemsView, 'notLoaded');
        return { data: [{ id: turnId, status: 'inProgress' }] };
      }
      if (method === 'thread/items/list') {
        assert.equal(p.turnId, turnId);
        return {
          data: [
            { turnId, item: { type: 'commandExecution', output: 'do not display' } },
            { turnId, item: { type: 'agentMessage', text: 'Which task should run next?' } },
          ],
        };
      }
      writes.push([method, p]);
      return method === 'turn/steer' ? { turnId } : { turn: { id: turnId } };
    },
  });
  const source = createCodexThreadSource(registration, { connect, root });
  const [item] = (await source.listSnapshot()).items;
  const intent = { mode: 'thread', item, text: '  Exact reply.\nSecond line.  ', requestId };
  return { threadId, turnId, source, intent, root, writes, registration, connect };
}

for (const type of ['active', 'idle'])
  test(`confirmed reply uses the already-loaded ${type} chat`, {
    skip: !process.getuid && 'native POSIX outbox',
  }, async (t) => {
    const { source, intent, threadId, turnId, writes, root } = await fixture(t, type);
    assert.equal(intent.item.text, 'Which task should run next?');
    assert.equal(intent.item.status, type === 'active' ? 'running' : 'idle');
    assert.equal(intent.item.projectId, `codex-project:${threadId}`);
    assert.equal(intent.item.primaryUrl, undefined);
    assert.deepEqual(await source.dispatchDraft(intent), { status: 'accepted', receiptId: intent.requestId });
    const entry = {
      threadId,
      clientUserMessageId: intent.requestId,
      input: [{ type: 'text', text: intent.text, text_elements: [] }],
    };
    assert.deepEqual(writes, [
      type === 'active' ? ['turn/steer', { ...entry, expectedTurnId: turnId }] : ['turn/start', entry],
    ]);
    assert.deepEqual(await listQueuedThreadMessages(threadId, root), []);
    assert.deepEqual((await source.listSnapshot()).items[0].deliveryReceipt, {
      requestId: intent.requestId,
      status: 'accepted',
    });
    await assert.rejects(source.dispatchDraft(intent));
    assert.equal(writes.length, 1);
  });

test('unowned chat queues privately, claims once, then records the verified result', {
  skip: !process.getuid && 'native POSIX outbox',
}, async (t) => {
  const { threadId, root, source, intent, writes } = await fixture(t, 'notLoaded');
  await assert.rejects(source.dispatchDraft({ ...intent, mode: 'agent' }), { code: 'DRAFT_NOT_SENT' });
  assert.equal((await source.dispatchDraft(intent)).status, 'queued');
  assert.equal(writes.length, 0);
  const { requestId, text } = intent;
  assert.deepEqual(await listQueuedThreadMessages(threadId, root), [requestId]);
  assert.equal((await stat(join(root, threadId, `${requestId}.json`))).mode & 0o777, 0o600);
  await assert.rejects(recordThreadDelivery(threadId, requestId, 'accepted', root));
  const claims = await Promise.allSettled([
    claimQueuedThreadMessage(threadId, requestId, root),
    claimQueuedThreadMessage(threadId, requestId, root),
  ]);
  assert.deepEqual(
    claims.filter((c) => c.status === 'fulfilled').map((c) => c.value),
    [{ threadId, requestId, text }],
  );
  assert.deepEqual(await listQueuedThreadMessages(threadId, root), []);
  await recordThreadDelivery(threadId, requestId, 'accepted', root);
  assert.deepEqual((await source.listSnapshot()).items[0].deliveryReceipt, { requestId, status: 'accepted' });
});

test('ambiguous direct writes never fall back to another send', {
  skip: !process.getuid && 'native POSIX outbox',
}, async (t) => {
  const { root, threadId, registration, intent, connect } = await fixture(t);
  let attempts = 0;
  const source = createCodexThreadSource(registration, {
    root,
    connect: async () => {
      const owner = await connect();
      return {
        ...owner,
        rpc: async (method, params) => {
          if (method === 'turn/steer') {
            attempts++;
            throw Error('connection lost');
          }
          return owner.rpc(method, params);
        },
      };
    },
  });
  await assert.rejects(source.dispatchDraft(intent));
  await assert.rejects(source.dispatchDraft(intent));
  assert.equal(attempts, 1);
  assert.deepEqual(await listQueuedThreadMessages(threadId, root), []);
  assert.equal((await source.listSnapshot()).items[0].deliveryReceipt.status, 'unknown');
});

if (!process.getuid)
  test('the Windows viewer refuses a POSIX-only chat outbox', async () =>
    assert.rejects(listQueuedThreadMessages(randomUUID()), /POSIX/));

test('explicit waiting flags mark the enrolled chat for attention', {
  skip: !process.getuid && 'native POSIX outbox',
}, async (t) => {
  const { intent } = await fixture(t, 'active', ['waitingOnApproval']);
  assert.equal(intent.item.status, 'blocked');
  assert.equal(intent.item.needsAttention, true);
});
test('a reopened pad retains its durable reply until a verified later native turn supplies visible text', {
  skip: !process.getuid,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gridlith-codex-pad-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const threadId = randomUUID(),
    answerTurn = '01900000-0002-7000-8000-000000000001',
    nextTurn = '01900000-0003-7000-8000-000000000002',
    priorTurn = '01900000-0001-7000-8000-000000000003';
  const reply = {
    status: 'replied',
    requestId: randomUUID(),
    turnId: answerTurn,
    replyText: 'Verified durable answer',
    repliedAt: '2026-01-03T12:00:00Z',
  };
  let connection = 'offline',
    turnId = priorTurn,
    nativeText = 'Previous native progress',
    time = Date.parse('2026-01-02T12:00:00Z');
  const snapshot = async () => {
    // Reconstruct from the persisted receipt each time. No selected draft or renderer state survives.
    const source = createCodexThreadSource(
      { threadId, title: 'Sample' },
      {
        root,
        pilotThreadId: threadId,
        concordRoute: { latest: async () => reply },
        readHandoff: async () => ({ threadId, text: 'Older handoff' }),
        observeRollout: async () => ({
          activity: 'idle',
          text: nativeText,
          textTurnId: turnId,
          textAtMs: time,
        }),
        connect: async () => {
          if (connection === 'offline') throw Error('offline');
          return {
            close() {},
            async rpc(m) {
              if (m === 'thread/read') return { thread: { id: threadId, status: { type: connection } } };
              if (m === 'thread/turns/list') return { data: [{ id: turnId }] };
              if (m === 'thread/items/list')
                return {
                  data: [{ turnId, completedAtMs: time, item: { type: 'agentMessage', text: nativeText } }],
                };
              throw Error('unexpected RPC');
            },
          };
        },
      },
    );
    return (await source.listSnapshot()).items[0];
  };
  assert.equal((await snapshot()).text, reply.replyText);
  for (const kind of ['idle', 'notLoaded']) {
    connection = kind;
    turnId = priorTurn;
    time = Date.parse('2026-01-02T12:00:00Z');
    assert.equal((await snapshot()).text, reply.replyText);
    turnId = answerTurn;
    nativeText = 'Earlier draft input';
    assert.equal((await snapshot()).text, reply.replyText);
    time = Date.parse('2026-01-04T12:00:00Z');
    nativeText = 'Later aside within the answered turn';
    assert.equal((await snapshot()).text, reply.replyText);
    turnId = nextTurn;
    nativeText = 'New independent follow-up';
    assert.equal((await snapshot()).text, nativeText);
    assert.equal((await snapshot()).deliveryReceipt.replyText, reply.replyText);
    turnId = randomUUID();
    time = Date.parse('2026-01-04T12:00:00Z');
    assert.equal((await snapshot()).text, nativeText);
  }
  connection = 'offline';
  assert.equal((await snapshot()).text, reply.replyText);
});
