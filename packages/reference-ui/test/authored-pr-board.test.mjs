// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { openBoardPreferences } from '../review/board-preferences.mjs';
import { createPortfolio } from '../review/portfolio.mjs';
import { authoredPrTarget, reconcileQueue } from '../review/queue.mjs';
import { createSession } from '../review/session.mjs';

const projectId = 'github:authored';
const threadId = 'abcdef01-1234-4000-8000-123456789abc';
function authored(number, prState) {
  return {
    id: `pr-${number}`,
    sourceKind: 'github-authored-pr',
    projectId,
    projectName: 'My PRs',
    title: `PR ${number}`,
    text: `Next step for ${number}`,
    revision: prState,
    prState,
    status: {
      action: 'blocked',
      draft: 'draft',
      request: 'review',
      merge: 'ready',
      running: 'running',
      waiting: 'waiting',
      stale: 'stale',
    }[prState],
    needsAttention: prState === 'action',
    priority: 'regular',
    options: [],
    primaryUrl: `https://github.com/example/project/pull/${number}`,
  };
}
function build(authoredPrSource) {
  return createPortfolio(
    { projectId: 'review' },
    {
      store: { load: async () => ({ projects: [], threads: [{ threadId, title: 'Mission Control' }] }) },
      createProject: () => ({
        listSnapshot: async () => ({ projects: [{ id: 'review', name: 'PR Reviews' }], items: [] }),
      }),
      createThread: () => ({
        listSnapshot: async () => ({
          projects: [{ id: `codex-project:${threadId}`, name: 'Mission Control' }],
          items: [],
        }),
      }),
      authoredPrSource,
    },
  );
}
test('authored PRs stay in row two and follow current triage order while focus stays on the selected PR', async () => {
  let items = [authored(1, 'draft'), authored(2, 'waiting')];
  let completedIds = [];
  const observed = [],
    links = [];
  const portfolio = build({
    listSnapshot: async ({ force }) => {
      observed.push(force);
      return { projects: [{ id: projectId, name: 'My PRs' }], items, completedIds };
    },
  });
  const store = openBoardPreferences();
  const session = createSession(portfolio, {
    preferences: store,
    restartStore: store.restartStore,
    macControl() {},
    openLink: (item, kind) => links.push([kind, item.primaryUrl]),
  });
  await session.refresh();
  const act = (event) => session.act({ ...event, frameKey: session.frame().frameKey });
  assert.deepEqual(
    session.frame().rows.map((row) => row.name),
    ['PR Reviews', 'My PRs', 'Mission Control'],
  );
  await act({ type: 'pad', row: 1, column: 1 });
  items = [authored(2, 'action'), authored(3, 'request'), authored(1, 'waiting')];
  await session.refresh({ force: true });
  let frame = session.frame();
  assert.deepEqual(observed, [false, true]);
  assert.equal(frame.selectedId, 'pr-2');
  assert.deepEqual(
    frame.cells.map((cell) => [cell.id, cell.prState, cell.attention]),
    [
      ['pr-2', 'action', 'human'],
      ['pr-3', 'request', 'none'],
      ['pr-1', 'waiting', 'none'],
    ],
  );
  const selected = frame.items.find((item) => item.id === frame.selectedId);
  assert.equal(selected.prState, 'action');
  assert.equal(selected.canFocus && selected.canCloseTab, true);
  assert.equal(selected.canRecord || selected.canDraft, false);
  await act({ type: 'focus' });
  await act({ type: 'closeTab' });
  assert.deepEqual(links, [
    ['focus', items[0].primaryUrl],
    ['closeTab', items[0].primaryUrl],
  ]);
  assert.throws(() => portfolio.dispatchDraft({ item: items[0] }), /registration/);
  items = [authored(3, 'running'), authored(1, 'waiting')];
  completedIds = ['pr-2'];
  await session.refresh();
  assert.equal(session.frame().cells[0].completing, true);
  completedIds = [];
  await session.refresh();
  frame = session.frame();
  assert.equal(frame.cells[0].completing, true);
  const reopened = createSession(portfolio, { restartStore: store.restartStore });
  await reopened.refresh();
  assert.deepEqual(
    reopened.frame().rows.map((row) => row.name),
    ['PR Reviews', 'My PRs', 'Mission Control'],
  );
  store.close();
});
test('source failures leave neighboring rows available, and only an observed closure gets a completion pulse', async () => {
  const source = build({
    listSnapshot: async () => {
      throw Error('offline');
    },
  });
  const result = await source.listSnapshot();
  assert.deepEqual(
    result.projects.map((row) => row.name),
    ['PR Reviews', 'My PRs · unavailable', 'Mission Control'],
  );
  assert.deepEqual(result.completedIds, []);
  const prior = [authored(1, 'waiting'), authored(2, 'running')];
  assert.deepEqual(
    reconcileQueue(prior, [prior[1]], new Set(), 100).map((item) => item.id),
    ['pr-2'],
  );
  const pulse = reconcileQueue(prior, [prior[1]], new Set(['pr-1']), 100);
  assert.equal(reconcileQueue(pulse, [prior[1]], new Set(), 999)[0].completing, true);
  assert.deepEqual(reconcileQueue(pulse, [prior[1]], new Set(), 1000), [prior[1]]);
});
test('an in-flight GitHub search leaves the PR review board responsive and reserves row two', async () => {
  let finish,
    calls = 0;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  const portfolio = build({
    listSnapshot() {
      calls++;
      return pending;
    },
  });
  const first = await portfolio.listSnapshot();
  assert.equal(first.projects[1].id, projectId);
  assert.equal(first.projects[2].name, 'Mission Control');
  await portfolio.listSnapshot();
  assert.equal(calls, 1);
  finish({ projects: [{ id: projectId, name: 'My PRs' }], items: [authored(1, 'action')], completedIds: [] });
  assert.equal((await portfolio.listSnapshot()).items[0].prState, 'action');
});

test('the native and web frame preserve every authored PR state and explicitly label an unavailable empty search', async () => {
  const states = ['action', 'draft', 'request', 'merge', 'running', 'waiting', 'stale'];
  let items = [],
    unavailable = true;
  const portfolio = build({
    listSnapshot: async () => ({ projects: [{ id: projectId, name: 'My PRs' }], items, unavailable }),
  });
  const session = createSession(portfolio, {});
  await session.refresh();
  assert.equal(session.frame().rows[1].name, 'My PRs · unavailable');
  unavailable = false;
  await session.refresh();
  assert.equal(session.frame().rows[1].name, 'My PRs');
  items = states.map((state, i) => authored(i + 1, state));
  await session.refresh();
  const frame = session.frame();
  assert.deepEqual(
    frame.cells.map((cell) => cell.prState),
    states,
  );
  assert.deepEqual(
    frame.items.map((item) => item.prState),
    states,
  );
  assert.deepEqual(
    frame.items.map((item) => item.status),
    items.map((item) => item.status),
  );
});
test('authored Focus and Close accept only a canonical GitHub pull request', () => {
  const valid = 'https://github.com/maintainer_org/project.name/pull/12';
  assert.equal(authoredPrTarget({ primaryUrl: valid }), valid);
  for (const url of [
    `${valid}?q=1`,
    `${valid}\n`,
    valid.replace('project.name', '..'),
    valid.replace('github.com', 'example.com'),
  ])
    assert.equal(authoredPrTarget({ primaryUrl: url }), undefined);
});
