// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCodexActivityObserver } from '../review/codex-activity.mjs';
import { codexActivityState } from '../review/codex-thread.mjs';

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
function row(n, type = 'idle', flags = []) {
  return {
    id: id(n),
    ephemeral: false,
    parentThreadId: null,
    preview: 'private synthetic text',
    status: { type, activeFlags: flags },
  };
}
function harness(list) {
  let time = 10000,
    opened = 0,
    closed = 0;
  const calls = [];
  const observe = createCodexActivityObserver({
    now: () => time,
    connect: async () => {
      opened++;
      return {
        rpc: (method, params) => {
          assert.equal(method, 'thread/list');
          assert.equal(params.currentAccountOnly, true);
          assert.equal(params.useStateDbOnly, true);
          assert.equal(params.archived, false);
          assert.equal(params.sortKey, 'updated_at');
          assert.equal(params.sortDirection, 'desc');
          assert.equal(params.limit, 32);
          calls.push(params.cursor);
          return list(params.cursor);
        },
        close: () => {
          closed++;
        },
      };
    },
  });
  return {
    observe,
    calls,
    advance: (ms) => {
      time += ms;
    },
    connections: () => [opened, closed],
  };
}
test('activity mapping accepts explicit live status and waits, and defers to the desktop for a different owner', () => {
  assert.equal(codexActivityState({ type: 'active', activeFlags: [] }), 'working');
  for (const flag of ['waitingOnApproval', 'waitingOnUserInput'])
    assert.equal(codexActivityState({ type: 'active', activeFlags: [flag] }), 'attention');
  for (const value of [
    undefined,
    { type: 'notLoaded' },
    { type: 'systemError' },
    { type: 'active' },
    { type: 'active', activeFlags: ['unknown'] },
  ])
    assert.equal(codexActivityState(value), undefined);
  assert.equal(codexActivityState({ type: 'idle' }), 'idle');
});
test('observes only authorized top-level Codex IDs and immediately retracts an unloaded status', async () => {
  let page = [row(1, 'active'), row(2), { ...row(3), ephemeral: true }, { ...row(4), parentThreadId: id(1) }];
  const h = harness(() => ({ data: page }));
  const wanted = [id(1), id(3), id(4)];
  assert.deepEqual([...(await h.observe([]))], []);
  assert.deepEqual(h.connections(), [0, 0]);
  assert.deepEqual([...(await h.observe(wanted))], [[id(1), { state: 'working', observedAt: 10000 }]]);
  page = [row(1, 'notLoaded')];
  h.advance(6000);
  assert.deepEqual([...(await h.observe(wanted))], []);
  assert.deepEqual(h.connections(), [2, 2]);
});
test('samples the recent page and rotates a bounded second page; missing refreshes expire', async () => {
  const h = harness((cursor) => {
    if (!cursor) return { data: [row(0)], nextCursor: 'older' };
    if (cursor === 'older') return { data: [row(1)], nextCursor: 'oldest' };
    return { data: [row(99)], nextCursor: null };
  });
  const wanted = [id(0), id(1), id(99)];
  assert.deepEqual(
    [...(await h.observe(wanted))].map(([k]) => k),
    [id(0), id(1)],
  );
  h.advance(6000);
  assert((await h.observe(wanted)).has(id(99)));
  assert.deepEqual(h.calls, [undefined, 'older', undefined, 'oldest']);
  h.advance(25000);
  assert(!(await h.observe(wanted)).has(id(99)));
});
test('overlapping polls share one connection and removing a registration hides an in-flight result', async () => {
  const gate = Promise.withResolvers(),
    h = harness(() => gate.promise);
  const one = h.observe([id(1), id(2)]),
    two = h.observe([id(2)]);
  gate.resolve({ data: [row(1), row(2)] });
  assert.deepEqual(
    [...(await one)].map(([k]) => k),
    [id(2)],
  );
  assert.deepEqual(
    [...(await two)].map(([k]) => k),
    [id(2)],
  );
  await h.observe([id(2)]);
  assert.deepEqual(h.connections(), [1, 1]);
});
test('owner failure clears observations, closes the socket and backs off before reconnecting', async () => {
  let broken = false;
  const h = harness(() => {
    if (broken) throw Error('offline');
    return { data: [row(1)] };
  });
  await h.observe([id(1)]);
  h.advance(6000);
  broken = true;
  assert.deepEqual([...(await h.observe([id(1)]))], []);
  h.advance(15000);
  broken = false;
  assert.deepEqual([...(await h.observe([id(1)]))], []);
  h.advance(15000);
  assert.equal((await h.observe([id(1)])).get(id(1)).state, 'idle');
  assert.deepEqual(h.connections(), [3, 3]);
});
