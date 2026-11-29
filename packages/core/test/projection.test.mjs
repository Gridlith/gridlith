// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { scope, snapshot } from '../../reference-ui/fixture.mjs';
import { getViewport, initialState, projectMatrix, reduce, selectAt } from '../dist/index.js';

const options = { nowMs: 100, ttlMs: 20 };
const seed = snapshot();
const state = reduce(initialState(), seed);
const matrix = projectMatrix(state, scope, options);
const first = matrix.columns[0].cells[0].task;
test('all 100 independent clips are reachable with both banks and pages; selection is scoped identity', () => {
  assert.equal(matrix.columns.length, 10);
  const visited = new Set();
  for (let bank = 0; bank < 2; bank++)
    for (let page = 0; page < 2; page++) {
      const pads = getViewport(matrix, bank, page);
      const browser = getViewport(matrix, 0, 0, 10, 10);
      for (let x = 0; x < 8; x++)
        for (let y = 0; y < 8; y++) {
          const selected = selectAt(pads, x, y);
          assert.deepEqual(selected, selectAt(browser, bank * 8 + x, page * 8 + y));
          if (selected) {
            assert.deepEqual(selected.scope, scope);
            visited.add(selected.taskId);
          }
        }
    }
  assert.equal(visited.size, 100);
  assert.throws(() => getViewport(matrix, 0, 0, 0, 8), RangeError);
  assert.equal(getViewport(matrix, 100, 100).rowPage, 1);
  assert.deepEqual(
    projectMatrix(
      reduce(initialState(), { ...seed, entities: [...seed.entities].reverse() }),
      scope,
      options,
    ),
    matrix,
  );
});
test('new and removed tasks, extra attempts, status and title changes preserve existing slots', () => {
  const fresh = { ...first, id: 'a-new-id', title: 'New chore' };
  const others = seed.entities.filter((e) => !(e.type === 'task' && e.id === first.id));
  const next = {
    ...seed,
    sequence: 2,
    observedAt: 101,
    entities: [...others, fresh, { type: 'run', id: 'retry', taskId: first.id, status: 'running' }],
  };
  const changed = reduce(state, next);
  const second = projectMatrix(changed, scope, options, matrix.slots);
  assert.equal(second.columns[0].cells[0], null);
  assert.equal(second.columns[0].cells[10].task.id, fresh.id);
  const restored = projectMatrix(
    reduce(changed, {
      ...next,
      sequence: 3,
      observedAt: 102,
      entities: [...next.entities, { ...first, title: 'Edited task', status: 'done' }],
    }),
    scope,
    options,
    second.slots,
  );
  assert.equal(restored.columns[0].cells[0].task.status, 'done');
  assert.equal(restored.columns[0].cells.length, 11);
  assert.deepEqual(restored.columns[0].cells[0].selection, matrix.columns[0].cells[0].selection);
});
test('filter and collapse aggregate requests without changing slot ownership, preserve base lifecycle', () => {
  const items = [
    ...seed.entities,
    {
      type: 'attention',
      id: 'human',
      taskId: first.id,
      projectId: first.projectId,
      reason: 'human',
      blocking: true,
      resolved: false,
    },
  ];
  const newer = reduce(state, { ...seed, entities: items, sequence: 2, observedAt: 101 });
  const filtered = projectMatrix(newer, scope, { ...options, attentionOnly: true, nowMs: 101 }, matrix.slots);
  assert.equal(filtered.columns[0].cells[0].attention.reason, 'human');
  assert.equal(filtered.columns[0].cells[0].task.status, 'running');
  assert.equal(filtered.columns[0].cells[1], null);
  const folded = projectMatrix(newer, scope, { ...options, foldedWorkstreamIds: ['group-0'] }, matrix.slots);
  assert.equal(folded.columns.length, 6);
  assert.equal(folded.columns[0].kind, 'group');
  assert.equal(folded.columns[0].projects.length, 5);
  assert.ok(folded.columns[0].projects[0].attentionCount > 0);
  assert.equal(selectAt(getViewport(folded), 0, 0), null);
  const focused = projectMatrix(
    newer,
    scope,
    { ...options, foldedWorkstreamIds: ['group-0'], focusProjectId: first.projectId },
    folded.slots,
  );
  assert.equal(focused.columns.length, 1);
  assert.equal(focused.columns[0].id, first.projectId);
});
test('identical task IDs across scopes cannot carry previous selections or slots into the other scope', () => {
  const empty = { workspaceId: 'another', providerInstanceId: scope.providerInstanceId };
  const original = matrix.slots;
  const cleared = projectMatrix(state, empty, options, original);
  assert.equal(cleared.slots.tasksByProject.size, 0);
  assert.equal(cleared.columns.length, 0);
  const other = projectMatrix(reduce(state, { ...seed, scope: empty }), empty, options, original);
  assert.deepEqual(selectAt(getViewport(other), 0, 0), { scope: empty, taskId: first.id });
  const stale = projectMatrix(state, scope, { ...options, nowMs: 120 });
  assert.equal(stale.freshness, 'stale');
});
test('acknowledging a closed track removes it from the active view while the snapshot retains it', () => {
  const later = reduce(state, {
    ...seed,
    sequence: 2,
    observedAt: 101,
    entities: seed.entities.map((e) =>
      e.type === 'project' && e.id === first.projectId ? { ...e, lifecycle: 'closed' } : e,
    ),
  });
  assert.equal(projectMatrix(later, scope, options).columns.length, 10);
  assert.equal(
    projectMatrix(later, scope, { ...options, acknowledgedClosedIds: [first.projectId] }).columns.length,
    9,
  );
});

test('a project-only request remains inspectable without occupying a task slot', () => {
  const projectId = first.projectId;
  const request = {
    type: 'attention',
    id: 'project-review',
    projectId,
    reason: 'review',
    ownerId: 'studio-lead',
    blocking: true,
    resolved: false,
  };
  const baseline = projectMatrix(state, scope, options);
  const next = reduce(initialState(), {
    ...seed,
    entities: [...seed.entities.filter((e) => e.type !== 'attention'), request],
  });
  const filtered = projectMatrix(next, scope, { ...options, attentionOnly: true }, baseline.slots);
  assert.equal(filtered.columns.length, 1);
  assert.deepEqual(filtered.columns[0].projects[0].projectAttention, [request]);
  assert.equal(
    filtered.columns[0].cells.every((cell) => cell === null),
    true,
  );
  assert.deepEqual(filtered.slots, baseline.slots);
  const folded = projectMatrix(
    next,
    scope,
    { ...options, attentionOnly: true, foldedWorkstreamIds: ['group-0'] },
    filtered.slots,
  );
  assert.deepEqual(folded.columns[0].projects[0].projectAttention, [request]);
});

test('an empty project with an open project request remains visible without a selectable pad', () => {
  const request = {
    type: 'attention',
    id: 'empty-project-request',
    projectId: first.projectId,
    reason: 'human',
    blocking: true,
    resolved: false,
  };
  const entities = seed.entities.filter((item) => !['attention', 'task'].includes(item.type));
  const from = (request) => reduce(initialState(), { ...seed, entities: [...entities, request] });
  const filter = { ...options, attentionOnly: true };
  const filtered = projectMatrix(from(request), scope, filter);
  assert.equal(filtered.columns.length, 1);
  const [summary] = filtered.columns[0].projects;
  assert.equal(summary.taskCount, 0);
  assert.equal(summary.attentionCount, 1);
  assert.deepEqual(summary.projectAttention, [request]);
  assert.deepEqual(filtered.columns[0].cells, []);
  assert.equal(selectAt(getViewport(filtered), 0, 0), null);
  const resolved = projectMatrix(from({ ...request, resolved: true }), scope, filter, filtered.slots);
  assert.equal(resolved.columns.length, 0);
});
