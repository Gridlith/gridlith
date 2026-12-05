// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuthoredPrSource } from '../review/authored-prs.mjs';
import { discover, hasBugbotFinding } from '../review/authored-prs-github.mjs';

const pageInfo = { hasNextPage: false, endCursor: null };
const connection = (nodes) => ({ nodes, pageInfo });
const checks = (state) => ({ nodes: [{ commit: { statusCheckRollup: state ? { state } : null } }] });
const pr = (number, overrides = {}) => ({
  number,
  id: `node-${number}`,
  state: 'OPEN',
  url: `https://github.com/example/repo/pull/${number}`,
  title: 'Example change',
  baseRefName: 'topic',
  headRefOid: '1111',
  isDraft: false,
  author: { login: 'sample' },
  repository: { nameWithOwner: 'example/repo' },
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  reviewDecision: null,
  reviewRequests: { totalCount: 0 },
  latestOpinionatedReviews: connection([]),
  commits: checks('SUCCESS'),
  reviewThreads: connection([]),
  ...overrides,
});
const bug = (login = 'cursor', typename = 'Bot', other = {}) => ({
  isResolved: false,
  isOutdated: false,
  comments: connection([{ author: { login, __typename: typename } }]),
  ...other,
});
function fixture(nodes) {
  const state = { nodes, ids: nodes.map((n) => n.id), login: 'sample', count: 0 };
  const src = createAuthoredPrSource({
    graphql: async (q, v) => {
      state.count++;
      if (q.includes('query Viewer')) return { viewer: { login: state.login } };
      if (state.failure) throw state.failure;
      if (q.includes('query Discover'))
        return { search: { ...connection(state.ids.map((id) => ({ id }))), issueCount: state.ids.length } };
      if (q.includes('query Details'))
        return { nodes: v.ids.map((id) => state.nodes.find((n) => n.id === id) || null) };
      throw Error('Unexpected fixture query');
    },
  });
  return { state, src };
}
test('authored discovery prioritizes my actions, ignores stale bot comments, and distinguishes waiting from merge eligibility', async () => {
  const { src } = fixture([
    pr(1, { reviewRequests: { totalCount: 1 } }),
    pr(2, { reviewDecision: 'APPROVED' }),
    pr(3, { isDraft: true }),
    pr(4, { reviewThreads: connection([bug()]) }),
    pr(5, { commits: checks('PENDING') }),
    pr(6, {
      reviewThreads: connection([
        bug('cursor', 'User'),
        bug('cursor', 'Bot', { isResolved: true }),
        bug('cursor', 'Bot', { isOutdated: true }),
      ]),
    }),
    pr(7, { isDraft: true, commits: checks('ERROR') }),
    pr(8, { reviewDecision: 'CHANGES_REQUESTED' }),
    pr(9, { mergeable: 'CONFLICTING' }),
    pr(10, { latestOpinionatedReviews: connection([{ state: 'APPROVED' }]), commits: checks(null) }),
    pr(11, { reviewDecision: 'APPROVED', mergeStateStatus: 'BLOCKED' }),
    pr(12, { mergeStateStatus: 'UNSTABLE', commits: checks('PENDING') }),
    pr(13, { mergeStateStatus: 'UNSTABLE', commits: checks('EXPECTED'), isDraft: true }),
    pr(14, { mergeStateStatus: 'UNSTABLE' }),
  ]);
  const snap = await src.listSnapshot();
  assert.equal(snap.unavailable, false);
  const item = (n) => snap.items.find((x) => x.id === `github-pr:node-${n}`);
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((n) => item(n).prState),
    [
      'waiting',
      'merge',
      'draft',
      'action',
      'running',
      'request',
      'action',
      'action',
      'action',
      'merge',
      'action',
      'running',
      'draft',
      'action',
    ],
  );
  assert.match(item(12).text, /Waiting for checks/);
  assert.match(item(14).text, /Inspect check results/);
  assert.deepEqual(
    snap.items.map((x) => x.queueOrder),
    snap.items.map((x) => x.queueOrder).sort((a, b) => a - b),
  );
  assert.match(item(2).text, /My queue · Ready to merge\nTarget: topic/);
  assert.equal(item(4).needsAttention, true);
  assert.equal(item(2).needsAttention, false);
});
test('search omissions, partial access and outages cannot manufacture a completion; direct close/merge does', async () => {
  const { src, state } = fixture([pr(1), pr(2)]);
  await src.listSnapshot();
  const before = state.count;
  await src.listSnapshot();
  assert.equal(state.count, before);
  state.ids = [];
  state.nodes = [pr(2, { reviewDecision: 'APPROVED' })];
  let snap = await src.listSnapshot({ force: true });
  assert.deepEqual(snap.completedIds, []);
  assert.equal(snap.unavailable, true);
  assert.equal(snap.items.find((x) => x.id === 'github-pr:node-1').prState, 'stale');
  assert.equal(snap.items.find((x) => x.id === 'github-pr:node-2').prState, 'merge');
  state.failure = Error('offline');
  snap = await src.listSnapshot({ force: true });
  assert.ok(snap.items.every((x) => x.prState === 'stale' && !x.needsAttention));
  state.failure = null;
  state.nodes = [pr(1, { state: 'CLOSED' }), pr(2, { state: 'MERGED' })];
  snap = await src.listSnapshot({ force: true });
  assert.deepEqual(new Set(snap.completedIds), new Set(['github-pr:node-1', 'github-pr:node-2']));
  assert.equal(snap.items.length, 0);
});
test('a mid-refresh rate limit preserves verified statuses and marks only unverified pads stale', async () => {
  const nodes = [pr(1), pr(2), pr(3)];
  let limited = false;
  let calls = 0;
  let clock = 0;
  const src = createAuthoredPrSource({
    now: () => clock,
    graphql: async (query) => {
      calls++;
      if (query.includes('query Viewer')) return { viewer: { login: 'sample' } };
      if (query.includes('query Discover'))
        return { search: { ...connection(nodes), issueCount: nodes.length } };
      if (query.includes('query Details')) return { nodes };
      if (limited && query.includes('query Threads'))
        throw Object.assign(Error('Rate limited'), { limited: true });
      throw Error('Unexpected fixture query');
    },
  });
  await src.listSnapshot();
  nodes[0].commits = checks('FAILURE');
  nodes[1].reviewThreads = { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'next' } };
  limited = true;
  const snap = await src.listSnapshot({ force: true });
  assert.equal(snap.unavailable, true);
  assert.deepEqual(
    snap.items.map((item) => item.prState),
    ['action', 'stale', 'stale'],
  );
  assert.equal(snap.items[0].id, 'github-pr:node-1');
  assert.equal(snap.items[0].needsAttention, true);
  const callsBeforeRetry = calls;
  assert.equal(await src.listSnapshot({ force: true }), snap);
  assert.equal(calls, callsBeforeRetry);
  clock += 300000;
  nodes[1].reviewThreads = connection([]);
  assert.equal((await src.listSnapshot()).unavailable, false);
});

test('a switched GitHub account never inherits prior account rows', async () => {
  const { src, state } = fixture([pr(1)]);
  await src.listSnapshot();
  state.login = 'second';
  state.ids = [];
  state.nodes = [];
  assert.deepEqual((await src.listSnapshot({ force: true })).items, []);
});
test('search splits at the 1000 cap and follows cursors, and threads beyond the first page are inspected', async () => {
  let n = 0;
  const ids = await discover(
    async (_q, v) => {
      n++;
      if (!v.term.includes('created:')) return { search: { nodes: [], issueCount: 1005, pageInfo } };
      if (n === 2)
        return {
          search: {
            nodes: [null, {}, { id: 'one' }],
            issueCount: 4,
            pageInfo: { hasNextPage: true, endCursor: 'a' },
          },
        };
      if (v.after === 'a') return { search: { nodes: [{ id: 'two' }], issueCount: 2, pageInfo } };
      return { search: { nodes: [{ id: 'three' }], issueCount: 1, pageInfo } };
    },
    'sample',
    Date.now(),
  );
  assert.deepEqual([...ids], ['one', 'two', 'three']);
  const initial = pr(1, { reviewThreads: { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'a' } } });
  assert.equal(
    await hasBugbotFinding(async (_q, v) => {
      assert.equal(v.after, 'a');
      return { node: { headRefOid: '1111', reviewThreads: connection([bug()]) } };
    }, initial),
    true,
  );
  await assert.rejects(
    hasBugbotFinding(async () => ({ node: { headRefOid: '2222' } }), initial),
    /Head changed/,
  );
});
