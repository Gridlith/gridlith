// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { advanceCodexWake } from '../review/codex-wake.mjs';

function fixture() {
  const threadId = randomUUID(),
    requestId = randomUUID(),
    turnId = randomUUID(),
    nativeId = randomUUID(),
    text = ' exact wording\n',
    destination = 'Synthetic Codex chat';
  const state = {
    receipt: { requestId, status: 'queued' },
    external: 'idle',
    loaded: false,
    writerHeld: false,
    claims: 0,
    calls: [],
    queue: [],
    items: [],
  };
  const threadInfo = async () => ({
    id: threadId,
    path: '/example',
    status: { type: state.loaded ? 'idle' : 'notLoaded' },
    canAcceptDirectInput: state.loaded,
  });
  const ctx = {
    threadId,
    destination,
    threadInfo,
    ownedDelivery: async () =>
      state.loaded
        ? state.active
          ? { method: 'turn/steer', expectedTurnId: turnId }
          : { method: 'turn/start' }
        : null,
    observeRollout: async () => ({ activity: state.external }),
    writerClosed: async () => !state.writerHeld,
    concordRoute: {
      acquireWakeLock() {
        if (state.waking) return null;
        state.waking = true;
        return () => {
          state.waking = false;
        };
      },
      latest: async () => ({
        ...state.receipt,
        wordingHash: createHash('sha256').update(text).digest('hex'),
      }),
      claim: async () => {
        if (state.claims++) return null;
        state.receipt = { requestId, status: 'unknown' };
        return { requestId, text, destination, revision: 'one' };
      },
      settle: async (r) => {
        state.receipt = r;
      },
    },
    async rpc(method, p) {
      state.calls.push([method, p]);
      if (method === 'thread/turns/list')
        return { data: state.items.length ? [{ id: turnId, status: 'completed' }] : [] };
      if (method === 'thread/items/list')
        return {
          data: state.items.toReversed().map((item) => ({
            item: { ...(item.type === 'userMessage' && { content: [{ type: 'text', text }] }), ...item },
            turnId,
          })),
        };
      if (method === 'thread/queue/list') return { data: state.queue };
      if (method === 'thread/queue/add') {
        assert.deepEqual(p.input, [{ type: 'text', text, text_elements: [] }]);
        const s = { id: nativeId, input: p.input, clientUserMessageId: p.clientUserMessageId };
        state.queue = [s];
        return { queuedSubmission: s };
      }
      if (method === 'thread/resume') {
        assert.deepEqual(p, { threadId, excludeTurns: true });
        state.loaded = true;
        state.queue = [];
        return { thread: { id: threadId } };
      }
      if (method === 'turn/start' || method === 'turn/steer') {
        assert.equal(p.clientUserMessageId, requestId);
        return { turn: { id: turnId }, turnId };
      }
      throw Error('Unexpected method');
    },
  };
  const advance = () => advanceCodexWake(ctx);
  return { advance, state, requestId, turnId, ctx };
}
test('a different busy owner can pick up native input, while resume waits for verified quiescence', async () => {
  const { advance, state, requestId, turnId } = fixture();
  state.external = 'working';
  assert.equal((await advance()).status, 'queued');
  assert.equal(state.claims, 1);
  assert.equal(state.calls.filter(([m]) => m === 'thread/queue/add').length, 1);
  assert.equal(state.calls.filter(([m]) => m === 'thread/resume').length, 0);
  state.external = 'idle';
  state.writerHeld = true;
  await advance();
  assert.equal(state.calls.filter(([m]) => m === 'thread/resume').length, 0);
  state.writerHeld = false;
  state.queue.push({ id: randomUUID() });
  await advance();
  assert.equal(state.calls.filter(([m]) => m === 'thread/resume').length, 0);
  state.queue.pop();
  await advance();
  state.items = [
    { type: 'agentMessage', phase: 'final_answer', text: 'Expected answer' },
    { type: 'userMessage', clientId: requestId },
  ];
  assert.deepEqual(await advance(), { requestId, turnId, status: 'replied', replyText: 'Expected answer' });
  assert.equal(state.calls.filter(([m]) => m === 'thread/queue/add').length, 1);
  assert.equal(state.calls.filter(([m]) => m === 'thread/resume').length, 1);
});
for (const active of [false, true])
  test(`verified native ${active ? 'busy' : 'idle'} owner receives once; later user input cannot donate a reply`, async () => {
    const { advance, state, requestId } = fixture();
    state.loaded = true;
    state.active = active;
    assert.equal((await advance()).status, 'accepted');
    state.items = [
      { type: 'agentMessage', phase: 'final_answer', text: 'Unrelated' },
      { type: 'userMessage', clientId: randomUUID() },
      { type: 'userMessage', clientId: requestId },
    ];
    assert.equal((await advance()).status, 'accepted');
    assert.equal(state.receipt.replyText, undefined);
    assert.equal(state.calls.filter(([m]) => m === (active ? 'turn/steer' : 'turn/start')).length, 1);
  });
test('a lost send acknowledgement is recovered solely by exact client ID', async () => {
  const { advance, state, ctx, requestId } = fixture();
  state.loaded = true;
  const original = ctx.rpc;
  ctx.rpc = async (m, p) => {
    if (m === 'turn/start') throw Error('response lost');
    return original(m, p);
  };
  assert.equal((await advance()).status, 'unknown');
  state.items = [
    { type: 'agentMessage', phase: 'final_answer', text: 'Other answer' },
    { type: 'userMessage', clientId: randomUUID() },
  ];
  assert.equal((await advance()).status, 'unknown');
  state.items[1].clientId = requestId;
  assert.equal((await advance()).replyText, 'Other answer');
  assert.equal(state.claims, 1);
});
test('a known old turn advances through long histories and marks oversized UTF-8 previews', async () => {
  const { advance, ctx, state, requestId, turnId } = fixture();
  state.receipt = { requestId, turnId, status: 'accepted' };
  const rows = Array.from({ length: 380 }, () => ({ id: randomUUID(), type: 'commandExecution' }));
  rows[140] = {
    id: randomUUID(),
    type: 'userMessage',
    clientId: requestId,
    content: [{ type: 'text', text: ' exact wording\n' }],
  };
  rows.push({ id: randomUUID(), type: 'agentMessage', phase: 'final_answer', text: '🌳'.repeat(30000) });
  let pages = 0,
    maximum = 0;
  ctx.rpc = async (method, p) => {
    assert.equal(method, 'thread/items/list');
    assert.equal(p.turnId, turnId);
    let start = 0;
    if (typeof p.cursor === 'string') start = Number(p.cursor);
    else if (p.cursor) start = rows.findIndex((i) => i.id === p.cursor.itemId) + 1;
    assert.ok(start >= maximum);
    maximum = start;
    pages++;
    return {
      data: rows.slice(start, start + p.limit).map((item) => ({ turnId, item })),
      nextCursor: start + p.limit < rows.length ? String(start + p.limit) : null,
    };
  };
  let r;
  for (let i = 0; i < 8; i++) {
    r = await advance();
    if (r.status === 'replied') break;
  }
  assert.equal(r.status, 'replied');
  assert.equal(pages, 12);
  assert.ok(Buffer.byteLength(r.replyText) < 98304);
  assert.match(r.replyText, /Gridlith excerpt: first 90 KiB/);
  assert.ok(!r.replyText.includes('�'));
});
test('a later native edit under the original client ID cannot wake or answer for the confirmed wording', async () => {
  const { advance, state, requestId } = fixture();
  state.external = 'working';
  await advance();
  state.queue[0].input[0].text = 'Different wording';
  state.external = 'idle';
  assert.equal((await advance()).status, 'unknown');
  assert.equal(state.calls.filter(([m]) => m === 'thread/resume').length, 0);
  state.queue = [];
  state.items = [
    { type: 'agentMessage', phase: 'final_answer', text: 'Different answer' },
    { type: 'userMessage', clientId: requestId, content: [{ type: 'text', text: 'Different wording' }] },
  ];
  assert.equal((await advance()).status, 'unknown');
});

for (const method of ['thread/resume', 'thread/queue/start']) {
  test(`overlapping dispatch and refresh issue just one ${method} for a queued input`, async () => {
    const { advance, state, ctx, requestId } = fixture();
    let entered, finish;
    const atWake = new Promise((done) => {
      entered = done;
    });
    const allowWake = new Promise((done) => {
      finish = done;
    });
    const rpc = ctx.rpc;
    ctx.rpc = async (m, params) => {
      if (m === method) {
        state.calls.push([m, params]);
        entered();
        await allowWake;
        state.queue = [];
        return { thread: { id: ctx.threadId } };
      }
      const result = await rpc(m, params);
      if (m === 'thread/queue/add' && method === 'thread/queue/start') state.loaded = true;
      return result;
    };
    const dispatch = advance();
    await atWake;
    const refresh = await advanceCodexWake({ ...ctx, concordRoute: { ...ctx.concordRoute } });
    assert.equal(refresh.status, 'queued');
    finish();
    await dispatch;
    state.items = [
      { type: 'agentMessage', phase: 'final_answer', text: 'Recovered answer' },
      { type: 'userMessage', clientId: requestId },
    ];
    assert.equal((await advance()).replyText, 'Recovered answer');
    assert.equal(state.calls.filter(([m]) => m === method).length, 1);
    assert.equal(state.calls.filter(([m]) => m === 'thread/queue/add').length, 1);
  });
}
