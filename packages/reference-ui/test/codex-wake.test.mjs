// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
      latest: async () => state.receipt,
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
      if (method === 'thread/items/list') return { data: state.items.map((item) => ({ item, turnId })) };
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
