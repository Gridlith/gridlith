// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readPilotRollout } from '../review/codex-rollout.mjs';
import { createCodexThreadSource } from '../review/codex-thread.mjs';

test('only scoped, owner-controlled lifecycle evidence projects activity and visible assistant text', {
  skip: !process.getuid,
}, async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'gridlith-rollout-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'sessions'),
    dated = join(root, '2026', '01', '01');
  await mkdir(dated, { recursive: true, mode: 0o700 });
  const id = randomUUID(),
    turn = randomUUID(),
    second = randomUUID(),
    path = join(dated, `rollout-2026-01-01T10-00-00-${id}.jsonl`);
  let now = Date.now();
  const thread = { id, path, status: { type: 'notLoaded' }, ephemeral: false };
  const rows = [];
  const event = (type, payload) =>
    rows.push(JSON.stringify({ type, payload, timestamp: new Date(now).toISOString() }));
  const persist = (tail = '\n') => writeFile(path, rows.join('\n') + tail, { mode: 0o600 });
  const read = () => readPilotRollout(thread, id, { root, now: () => now });
  event('session_meta', { id });
  await persist('');
  assert.deepEqual(await read(), { activity: undefined, text: undefined });
  event('event_msg', { type: 'task_started', turn_id: turn });
  event('response_item', {
    type: 'message',
    role: 'assistant',
    phase: 'commentary',
    content: [{ type: 'output_text', text: 'Checking parts' }],
  });
  event('response_item', { type: 'function_call_output', output: 'private tool result' });
  event('response_item', {
    type: 'message',
    role: 'assistant',
    recipient: 'internal',
    phase: 'commentary',
    content: [{ type: 'output_text', text: 'hidden' }],
  });
  await persist();
  assert.deepEqual(await read(), {
    activity: 'working',
    text: 'Checking parts',
    textAtMs: now,
    textTurnId: turn,
  });
  now += 120001;
  assert.equal((await read()).activity, undefined);
  event('event_msg', { type: 'task_started', turn_id: second });
  event('event_msg', { type: 'task_complete', turn_id: turn, last_agent_message: 'Old turn' });
  await persist();
  assert.equal((await read()).activity, 'working');
  event('event_msg', { type: 'task_complete', turn_id: second, last_agent_message: 'Finished' });
  // A complete lifecycle event is visible before its trailing newline arrives.
  await persist('');
  assert.equal((await read())?.activity, 'idle');
  // A partial append must leave all earlier evidence available, then fail closed
  // if a newline establishes that the malformed record was actually complete.
  await persist('\n{"type":"event');
  assert.deepEqual(await read(), { activity: 'idle', text: 'Finished', textAtMs: now, textTurnId: second });
  await persist('\n{"type":"event\n');
  assert.equal(await read(), undefined);
  await persist();
  now += 500000;
  assert.deepEqual(await read(), {
    activity: 'idle',
    text: 'Finished',
    textAtMs: now - 500000,
    textTurnId: second,
  });
  await chmod(path, 0o666);
  assert.equal(await read(), undefined);
  await chmod(path, 0o600);
  rows[0] = JSON.stringify({ type: 'session_meta', payload: { id: randomUUID() } });
  await persist();
  assert.equal(await read(), undefined);
  await unlink(path);
  const target = join(dir, 'external');
  await writeFile(target, 'unrelated');
  await symlink(target, path);
  assert.equal(await read(), undefined);
});

test('owner fallback runs only for exact enrollment and never calls delivery or resume RPC', {
  skip: !process.getuid,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gridlith-rollout-adapter-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = randomUUID();
  let checks = 0;
  let state = 'notLoaded';
  const connect = async () => ({
    close() {},
    async rpc(method, p) {
      if (method === 'thread/read')
        return { thread: { id: p.threadId, status: { type: state, activeFlags: [] }, ephemeral: false } };
      assert.equal(method, 'thread/turns/list');
      return { data: [] };
    },
  });
  async function get(pilotThreadId) {
    const src = createCodexThreadSource(
      { threadId: id, title: 'Sample' },
      {
        root,
        connect,
        pilotThreadId,
        observeRollout: async () => {
          checks++;
          return { activity: 'working', text: 'Latest visible reply' };
        },
      },
    );
    return (await src.listSnapshot()).items[0];
  }
  assert.equal((await get(randomUUID())).status, 'stale');
  assert.equal(checks, 0);
  assert.equal((await get(id)).text, 'Latest visible reply');
  assert.equal(checks, 1);
  state = 'idle';
  assert.equal((await get(id)).status, 'idle');
  assert.equal(checks, 1);
});
