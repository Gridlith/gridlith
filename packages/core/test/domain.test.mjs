// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  entityKey,
  evaluateClosure,
  getEntities,
  getFreshness,
  initialState,
  reduce,
  scopeKey,
  validateInput,
} from '../dist/index.js';

const scope = { workspaceId: 'studio', providerInstanceId: 'sim' };
const org = { type: 'organization', id: 'org', name: 'Lantern Studio' };
const group = { type: 'workstream', id: 'group', organizationId: org.id, name: 'Studio tools' };
const project = {
  type: 'project',
  id: 'p',
  workstreamId: group.id,
  name: 'Pilot',
  goal: 'Review a synthetic clip',
  acceptanceCriteria: ['Run reviewed'],
  ownerId: 'pilot',
  mode: 'finite',
  closurePolicy: 'owner-confirm',
  lifecycle: 'active',
  requiredTaskIds: ['t'],
  requiredArtifactIds: ['a'],
  requiredAttentionIds: ['review'],
};
const task = { type: 'task', id: 't', projectId: 'p', title: 'Run clip', status: 'done' };
const artifact = {
  type: 'artifact',
  id: 'a',
  projectId: 'p',
  taskId: 't',
  state: 'published',
  locator: 'fixture:result',
};
const review = {
  type: 'attention',
  id: 'review',
  projectId: 'p',
  taskId: 't',
  reason: 'review',
  blocking: true,
  resolved: true,
};
const items = [org, group, project, task, artifact, review];
const snap = (overrides = {}) => ({
  type: 'snapshot',
  schemaVersion: 1,
  scope,
  complete: true,
  sequence: 10,
  observedAt: 100,
  cursor: 'at-ten',
  entities: items,
  ...overrides,
});
const event = (sequence, payload, overrides = {}) => ({
  type: 'event',
  schemaVersion: 1,
  scope,
  eventId: `e${sequence}`,
  entityType: payload.type,
  entityId: payload.id,
  sequence,
  occurredAt: 99,
  receivedAt: 100 + sequence,
  kind: 'upsert',
  payload,
  ...overrides,
});
const connect = (connected, observedAt) => ({
  type: 'connection',
  schemaVersion: 1,
  scope,
  connected,
  observedAt,
});
const start = () => reduce(initialState(), snap());
const result = (state, now = 130) => evaluateClosure(state, scope, 'p', now, 100);

test('finite eligibility is explicit, owner-confirmed by default, and never closes the project', () => {
  const base = start();
  assert.deepEqual(result(base), { status: 'ready-to-close', reasons: [] });
  const automatic = reduce(base, event(11, { ...project, closurePolicy: 'automatic' }));
  assert.equal(result(automatic).status, 'eligible-automatic');
  const continuous = reduce(
    automatic,
    event(12, { ...project, mode: 'continuous', closurePolicy: 'automatic' }),
  );
  assert.equal(result(continuous).status, 'continuous');
  assert.equal(getEntities(base, scope).find((e) => e.type === 'project').lifecycle, 'active');
});
test('required tasks, artifacts, attention and ancestry fail closed; optional failures do not gate', () => {
  for (const status of ['failed', 'cancelled', 'unknown', 'blocked', 'review', 'running', 'queued']) {
    const failed = reduce(start(), event(11, { ...task, status }));
    assert.deepEqual(result(failed).reasons, ['required-task']);
    const waived = reduce(
      failed,
      event(12, { ...task, status, waiver: { by: 'pilot', reason: 'Explicit exception' } }),
    );
    assert.equal(result(waived).status, 'ready-to-close');
  }
  const optional = reduce(start(), event(11, { ...task, id: 'side', status: 'failed' }));
  assert.equal(result(optional).status, 'ready-to-close');
  for (const [absent, reason] of [
    [task, 'required-task'],
    [artifact, 'required-artifact'],
    [review, 'required-attention'],
    [org, 'missing-parent'],
  ]) {
    assert.ok(
      result(reduce(initialState(), snap({ entities: items.filter((x) => x !== absent) }))).reasons.includes(
        reason,
      ),
    );
  }
  assert.ok(
    result(reduce(start(), event(11, { ...artifact, projectId: 'other' }))).reasons.includes(
      'required-artifact',
    ),
  );
  const pending = reduce(start(), event(11, { ...review, resolved: false }));
  assert.deepEqual(result(pending).reasons, ['required-attention', 'blocking-attention']);
  assert.equal(result(reduce(pending, event(12, review))).status, 'ready-to-close');
});
test('authority confirms closure, reopen and archive; transitions preserve artifacts', () => {
  const events = ['closed', 'active', 'closed', 'archived'].map((lifecycle, i) =>
    event(11 + i, { ...project, lifecycle }),
  );
  const state = events.reduce(reduce, start());
  assert.equal(result(state).status, 'archived');
  assert.deepEqual(
    state.get(scopeKey(scope)).lifecycleChanges.map((x) => [x.from, x.to]),
    [
      ['active', 'closed'],
      ['closed', 'active'],
      ['active', 'closed'],
      ['closed', 'archived'],
    ],
  );
  assert.ok(getEntities(state, scope).some((e) => e.type === 'artifact'));
  assert.deepEqual(state, events.reduce(reduce, start()));
});
test('stable task identity across attempts and scoped collision-resistant keys', () => {
  const retry = [1, 2].reduce(
    (s, n) =>
      reduce(
        s,
        event(10 + n, { type: 'run', id: `attempt-${n}`, taskId: 't', status: n === 1 ? 'failed' : 'done' }),
      ),
    start(),
  );
  assert.equal(getEntities(retry, scope).filter((e) => e.type === 'run').length, 2);
  assert.equal(getEntities(retry, scope).filter((e) => e.type === 'task').length, 1);
  const other = { workspaceId: 'studio:sim', providerInstanceId: '__proto__' };
  assert.notEqual(
    entityKey(other, 'task', 't'),
    entityKey({ workspaceId: 'studio', providerInstanceId: 'sim:__proto__' }, 'task', 't'),
  );
  const joined = reduce(retry, snap({ scope: other, entities: [{ ...task, id: '__proto__' }] }));
  assert.equal(getEntities(joined, other).length, 1);
  assert.equal(getEntities(joined, scope).length, 8);
});
test('clock and connection are explicit; only full coverage repairs a disconnect or gap', () => {
  const base = start();
  assert.equal(getFreshness(base, scope, 199, 100), 'fresh');
  assert.equal(getFreshness(base, scope, 200, 100), 'stale');
  assert.equal(getFreshness(base, scope, 99, 100), 'stale');
  assert.equal(result(base, 200).status, 'blocked');
  let state = reduce(base, connect(false, 112));
  assert.equal(getFreshness(state, scope, 112, 100), 'disconnected');
  state = reduce(state, connect(true, 114));
  assert.equal(getFreshness(state, scope, 114, 100), 'resync-required');
  assert.strictEqual(reduce(state, snap({ observedAt: 111 })), state);
  const recovered = reduce(state, snap({ observedAt: 120 }));
  assert.equal(getFreshness(recovered, scope, 120, 10), 'fresh');
  const gap = reduce(recovered, event(13, task, { cursor: 'too-far' }));
  assert.equal(gap.get(scopeKey(scope)).cursor, 'at-ten');
  assert.equal(result(gap).status, 'blocked');
  assert.strictEqual(reduce(gap, snap({ sequence: 12, observedAt: 125 })), gap);
  const synced = reduce(gap, snap({ sequence: 13, observedAt: 126, cursor: 'opaque-resume' }));
  assert.equal(synced.get(scopeKey(scope)).cursor, 'opaque-resume');
  assert.equal(result(synced).status, 'ready-to-close');
});
test('replays ignore old snapshots and duplicate deliveries; deletion cannot be undone by delayed updates', () => {
  const first = event(11, { ...task, status: 'review' });
  const prior = reduce(start(), first);
  const { payload, ...rest } = event(12, task);
  const removed = reduce(prior, { ...rest, kind: 'delete' });
  assert.strictEqual(reduce(removed, { ...first, receivedAt: 807 }), removed);
  assert.strictEqual(reduce(removed, snap({ observedAt: 125 })), removed);
  assert.equal(
    getEntities(removed, scope).some((e) => e.id === 't'),
    false,
  );
  assert.deepEqual(result(removed).reasons, ['required-task']);
  const conflict = reduce(removed, snap({ sequence: 12, observedAt: 130 }));
  assert.equal(getFreshness(conflict, scope, 130, 50), 'resync-required');
  assert.equal(
    getEntities(conflict, scope).some((e) => e.id === 't'),
    false,
  );
  const duplicate = reduce(prior, { ...first, payload: { ...task, status: 'done' } });
  assert.equal(getFreshness(duplicate, scope, 130, 50), 'resync-required');
});
test('opaque revisions need no lexical order; unsequenced events cannot advance state', () => {
  const one = reduce(start(), event(11, task, { revision: 'z' }));
  const two = reduce(one, event(12, task, { revision: 'a' }));
  assert.equal(two.get(scopeKey(scope)).sequence, 12);
  const { sequence, ...unordered } = event(13, { ...task, status: 'failed' });
  const uncertain = reduce(two, unordered);
  assert.equal(getFreshness(uncertain, scope, 120, 100), 'resync-required');
  assert.equal(getEntities(uncertain, scope).find((e) => e.id === 't').status, 'done');
  assert.equal(reduce(start(), event(11, task)).get(scopeKey(scope)).sequence, 11);
});
test('external envelopes validate atomically and retained data is detached from input', () => {
  for (const bad of [
    snap({ schemaVersion: 2 }),
    snap({ complete: false }),
    snap({ entities: [task, task] }),
    snap({ scope: { ...scope, workspaceId: '' } }),
    snap({ entities: [{ ...task, status: 'approved' }] }),
    snap({ entities: [{ ...project, requiredTaskIds: new Array(2) }] }),
    event(11, task, { entityId: 'wrong' }),
    event(11, task, { sequence: -1 }),
    event(11, task, { kind: 'delete' }),
    event(11, task, { extra: 'unsafe field' }),
    connect('yes', 100),
  ])
    assert.throws(() => validateInput(bad), TypeError);
  const input = snap({ entities: structuredClone(items) });
  const state = reduce(initialState(), input);
  input.entities[2].requiredTaskIds.push('injected');
  input.entities[3].status = 'failed';
  assert.equal(result(state).status, 'ready-to-close');
  assert.throws(() => getFreshness(state, scope, NaN, 100), RangeError);
});

test('an old queued event does not refresh a scope, and revision follows the actual observation', () => {
  const stale = reduce(start(), event(11, task, { receivedAt: 1000, revision: 'opaque' }));
  assert.equal(getFreshness(stale, scope, 1000, 100), 'stale');
  assert.equal(getEntities(stale, scope).find((item) => item.type === 'task').revision, 'opaque');
  assert.throws(() => validateInput(event(12, { ...task, revision: 'a' }, { revision: 'b' })), TypeError);
  const next = reduce(stale, event(12, task, { receivedAt: 1001 }));
  assert.equal(getEntities(next, scope).find((item) => item.type === 'task').revision, undefined);
});

test('a head event ID identifies its original target, change and revision', () => {
  const upsert = event(11, task, { revision: 'r1', cursor: 'next' });
  const otherTask = { ...task, id: 'other', revision: 'r1' };
  const base = reduce(initialState(), snap({ entities: [...items, otherTask] }));
  const state = reduce(base, upsert);
  assert.strictEqual(reduce(state, { ...upsert, receivedAt: 200, cursor: 'again' }), state);
  const { payload, ...envelope } = upsert;
  const deletion = { ...envelope, kind: 'delete' };
  const removed = reduce(start(), deletion);
  assert.strictEqual(reduce(removed, { ...deletion, receivedAt: 200 }), removed);
  for (const [before, replay] of [
    [state, event(11, org)],
    [state, event(11, otherTask)],
    [state, { ...deletion, entityId: 'absent' }],
    [state, { ...upsert, payload: { ...task, title: 'Changed' } }],
    [removed, { ...deletion, entityId: 'absent' }],
    [removed, { ...deletion, revision: 'r2' }],
    [removed, event(11, org)],
  ]) {
    const after = reduce(before, replay);
    assert.equal(getFreshness(after, scope, 120, 100), 'resync-required');
    const prior = before.get(scopeKey(scope));
    const next = after.get(scopeKey(scope));
    assert.strictEqual(next.entities, prior.entities);
    assert.equal(next.cursor, prior.cursor);
    assert.equal(next.sequence, prior.sequence);
  }
});

test('legacy state reconciles an unverified head replay and resumes from a covering snapshot', () => {
  const first = event(11, task, { receivedAt: 100 });
  const state = reduce(start(), first);
  const { headEventIdentity, ...legacyScope } = state.get(scopeKey(scope));
  const legacy = new Map([[scopeKey(scope), legacyScope]]);
  const pending = reduce(legacy, first);
  assert.equal(getFreshness(pending, scope, 100, 100), 'resync-required');
  for (const before of [state, pending]) {
    const covered = reduce(before, snap({ sequence: 11 }));
    assert.equal(getFreshness(covered, scope, 100, 100), 'fresh');
    assert.strictEqual(reduce(covered, event(11, org)), covered);
    const next = event(12, task);
    const advanced = reduce(covered, next);
    assert.strictEqual(reduce(advanced, next), advanced);
  }
});
