// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { evaluateClosure, getEntities, getFreshness } from '@gridlith/core';
import { ProviderAccessDenied } from '@gridlith/provider-sdk';
import { createReplica } from '../dist/index.js';

const scope = { workspaceId: 'sample', providerInstanceId: 'source' };
const task = { type: 'task', id: 'task', projectId: 'project', title: 'Review sample', status: 'queued' };
function snap(sequence, time) {
  return {
    type: 'snapshot',
    schemaVersion: 1,
    scope,
    sequence,
    observedAt: time,
    complete: true,
    cursor: `c${sequence}`,
    entities: [task],
  };
}
function event(sequence) {
  return {
    type: 'event',
    schemaVersion: 1,
    scope,
    kind: 'upsert',
    entityType: 'task',
    entityId: 'task',
    eventId: `e${sequence}`,
    cursor: `c${sequence}`,
    sequence,
    occurredAt: sequence,
    receivedAt: sequence,
    payload: { ...task, status: 'running' },
  };
}
async function setup(t, subscription = false) {
  const dir = await mkdtemp(join(tmpdir(), 'replica-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let clock = 1,
    current = snap(1, 1),
    reply,
    denied = false,
    calls = 0;
  const provider = {
    async discover() {
      if (denied) throw new ProviderAccessDenied();
      return {
        protocolVersion: 1,
        scope,
        capabilities: { subscribe: subscription, poll: !subscription, deepLink: false },
      };
    },
    async snapshot() {
      calls++;
      return current;
    },
    async poll(req) {
      return reply(req);
    },
    async *subscribe(req) {
      yield await reply(req);
    },
  };
  const opts = {
    provider,
    scope,
    principal: 'sample-principal',
    cacheDirectory: dir,
    now: () => clock,
    fullIntervalMs: 100,
    ttlMs: 10,
    timeoutMs: 300,
  };
  const client = await createReplica(opts);
  t.after(() => client.stop());
  return {
    client,
    opts,
    dir,
    deny: () => {
      denied = true;
    },
    snapshot(s) {
      current = s;
    },
    clock(n) {
      clock = n;
    },
    reply(cb) {
      reply = cb;
    },
    calls: () => calls,
  };
}
for (const subscription of [false, true]) {
  test(`reconcile and resume using ${subscription ? 'subscription' : 'polling'}`, async (t) => {
    const f = await setup(t, subscription),
      { client } = f;
    await Promise.all([client.sync(), client.sync()]);
    assert.equal(f.calls(), 1);
    const batch =
      (...events) =>
      (req) => ({ kind: 'events', after: req.after, events });
    f.reply(batch(event(2), event(2)));
    await client.sync();
    assert.equal(client.sequence, 2);
    const file = join(f.dir, (await readdir(f.dir))[0]);
    const previous = await readFile(file, 'utf8');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal(JSON.parse(previous).journal.length, 2);
    f.reply(batch(event(3), event(5)));
    await assert.rejects(client.sync());
    assert.equal(client.sequence, 2);
    assert.equal(client.freshness, 'disconnected');
    assert.equal(await readFile(file, 'utf8'), previous);
    f.snapshot(snap(4, 6));
    await assert.rejects(client.sync());
    f.snapshot(snap(5, 6));
    f.clock(6);
    await client.sync();
    assert.equal(client.sequence, 5);
    f.clock(16);
    assert.equal(client.freshness, 'stale');
    f.clock(110);
    f.snapshot(snap(6, 110));
    await client.sync();
    assert.equal(client.sequence, 6);
    const restored = await createReplica(f.opts);
    t.after(() => restored.stop());
    assert.equal(restored.freshness, 'unseen');
    assert.equal(getEntities(restored.state, scope).length, 0);
    f.snapshot(snap(7, 111));
    f.clock(111);
    await restored.sync();
    assert.equal(restored.sequence, 7);
    f.deny();
    await assert.rejects(restored.sync(), ProviderAccessDenied);
    assert.equal(restored.sequence, null);
    assert.deepEqual(await readdir(f.dir), []);
  });
}
test('invalid batches, store failures and slow providers preserve the published checkpoint', async (t) => {
  const f = await setup(t),
    { client } = f;
  await client.sync();
  const file = join(f.dir, (await readdir(f.dir))[0]),
    text = await readFile(file, 'utf8');
  f.reply(() => ({ kind: 'events', after: 'wrong', events: [event(2)] }));
  await assert.rejects(client.sync());
  assert.equal(await readFile(file, 'utf8'), text);
  f.clock(2);
  f.snapshot(snap(2, 2));
  await rename(f.dir, `${f.dir}-held`);
  await writeFile(f.dir, 'busy');
  try {
    await assert.rejects(client.sync());
    assert.equal(client.sequence, 1);
  } finally {
    await rm(f.dir);
    await rename(`${f.dir}-held`, f.dir);
  }
  f.clock(3);
  f.snapshot(snap(2, 3));
  await client.sync();
  assert.equal(client.sequence, 2);
  f.reply(() => new Promise(() => {}));
  await assert.rejects(client.sync(), /interrupted/);
  f.snapshot(snap(3, 4));
  f.clock(4);
  await client.sync();
  assert.equal(client.sequence, 3);
  const different = await createReplica({
    ...f.opts,
    principal: 'different',
    provider: {
      ...f.opts.provider,
      async snapshot() {
        throw new Error('Offline');
      },
    },
  });
  t.after(() => different.stop());
  await assert.rejects(different.sync());
  assert.equal(different.state.size, 0);
  await chmod(f.dir, 0o755);
  await assert.rejects(createReplica(f.opts), /private cache directory/);
});

test('a failed unsequenced poll blocks core closure until a newer complete observation', async (t) => {
  const f = await setup(t),
    { client } = f;
  const original = {
    ...snap(1, 100),
    entities: [
      { type: 'organization', id: 'org', name: 'Studio' },
      { type: 'workstream', id: 'group', organizationId: 'org', name: 'Studio tools' },
      {
        type: 'project',
        id: 'project',
        workstreamId: 'group',
        name: 'Pilot',
        goal: 'Review the sample',
        acceptanceCriteria: ['Reviewed'],
        ownerId: 'lead',
        mode: 'finite',
        closurePolicy: 'owner-confirm',
        lifecycle: 'active',
        requiredTaskIds: [],
        requiredArtifactIds: [],
      },
      task,
    ],
  };
  f.clock(100);
  f.snapshot(original);
  await client.sync();
  assert.equal(evaluateClosure(client.state, scope, 'project', 100, 10).status, 'ready-to-close');
  const { sequence: _sequence, ...unordered } = event(2);
  f.clock(102);
  f.reply((req) => ({ kind: 'events', after: req.after, events: [{ ...unordered, receivedAt: 105 }] }));
  await assert.rejects(client.sync());
  assert.equal(client.sequence, 1);
  assert.equal(getFreshness(client.state, scope, 105, 10), 'disconnected');
  assert.equal(evaluateClosure(client.state, scope, 'project', 105, 10).status, 'blocked');
  f.clock(105);
  f.snapshot({ ...original, observedAt: 104 });
  await assert.rejects(client.sync());
  assert.equal(client.freshness, 'disconnected');
  f.clock(106);
  f.snapshot({ ...original, observedAt: 106 });
  await client.sync();
  assert.equal(evaluateClosure(client.state, scope, 'project', 106, 10).status, 'ready-to-close');
});

test('a healthy replica requests fresh full coverage before its TTL despite a longer full interval', async (t) => {
  const f = await setup(t);
  await f.client.sync();
  f.reply((req) => ({ kind: 'events', after: req.after, events: [] }));
  f.clock(4);
  await f.client.sync();
  assert.equal(f.calls(), 1);
  f.clock(6);
  f.snapshot(snap(1, 6));
  await f.client.sync();
  assert.equal(f.calls(), 2);
  f.clock(11);
  assert.equal(f.client.freshness, 'fresh');
});
