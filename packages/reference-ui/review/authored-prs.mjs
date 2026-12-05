// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { details, discover, effectiveReview, githubQuery, hasBugbotFinding } from './authored-prs-github.mjs';

const project = { id: 'github:authored', name: 'My PRs' };
const states = ['action', 'draft', 'request', 'merge', 'running', 'waiting', 'stale'];
const status = {
  action: 'blocked',
  draft: 'draft',
  request: 'review',
  merge: 'ready',
  running: 'running',
  waiting: 'waiting',
  stale: 'stale',
};
const owner = {
  action: 'My queue',
  draft: 'My queue',
  request: 'My queue',
  merge: 'My queue',
  running: 'Checks in progress',
  waiting: 'Other’s queue',
  stale: 'Source unavailable',
};
const titleText = (s) => typeof s === 'string' && s.length > 0 && s.length <= 2048 && !/\p{Cc}/u.test(s);
const snapshot = (items, completedIds = [], unavailable = false) => ({
  projects: [project],
  items: [...items].sort(
    (a, b) =>
      a.queueOrder - b.queueOrder || a.title.localeCompare(b.title, 'en') || a.id.localeCompare(b.id, 'en'),
  ),
  completedIds,
  unavailable,
});

function classify(pr, review, finding) {
  if (!Array.isArray(pr.commits?.nodes) || pr.commits.nodes.length !== 1 || !pr.commits.nodes[0]?.commit)
    throw Error('Missing commit evidence.');
  const checks = pr.commits.nodes[0].commit.statusCheckRollup?.state;
  if (finding) return ['action', 'Resolve Bugbot finding'];
  if (['FAILURE', 'ERROR'].includes(checks)) return ['action', 'Fix failing checks'];
  if (review === 'CHANGES_REQUESTED') return ['action', 'Address requested changes'];
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY')
    return ['action', 'Resolve merge conflicts'];
  if (pr.mergeStateStatus === 'BEHIND') return ['action', 'Update branch'];
  // GitHub reports UNSTABLE while checks are still running, not only after one fails.
  const checksRunning = ['EXPECTED', 'PENDING'].includes(checks);
  if (pr.mergeStateStatus === 'UNSTABLE' && !checksRunning) return ['action', 'Inspect check results'];
  if (pr.isDraft) return ['draft', 'Finish draft'];
  if (checksRunning) return ['running', 'Waiting for checks'];
  if (pr.mergeable === 'UNKNOWN' || pr.mergeStateStatus === 'UNKNOWN')
    return ['running', 'GitHub is checking mergeability'];
  if (checks && checks !== 'SUCCESS') return ['stale', 'Check status unverified'];
  if (!Number.isSafeInteger(pr.reviewRequests?.totalCount)) throw Error('Missing review requests.');
  if (pr.reviewRequests.totalCount && (review !== 'APPROVED' || pr.mergeStateStatus !== 'CLEAN'))
    return ['waiting', 'Waiting for requested review'];
  if (review !== 'APPROVED') return ['request', 'Request review'];
  if (pr.mergeable === 'MERGEABLE' && pr.mergeStateStatus === 'CLEAN') return ['merge', 'Ready to merge'];
  return ['action', 'Inspect merge requirements'];
}

function pad(pr, state, reason) {
  const repo = pr.repository?.nameWithOwner;
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
    !Number.isSafeInteger(pr.number) ||
    pr.number <= 0 ||
    pr.url !== `https://github.com/${repo}/pull/${pr.number}` ||
    !titleText(pr.title) ||
    !titleText(pr.baseRefName) ||
    !titleText(pr.headRefOid) ||
    typeof pr.isDraft !== 'boolean'
  )
    throw Error('Invalid pull request metadata.');
  const title = `${repo}#${pr.number} · ${pr.title}`;
  const text = `${owner[state]} · ${reason}\nTarget: ${pr.baseRefName}`;
  const revision = createHash('sha256')
    .update(JSON.stringify([pr.headRefOid, title, text]))
    .digest('hex');
  return {
    id: `github-pr:${pr.id}`,
    projectId: project.id,
    projectName: project.name,
    sourceKind: 'github-authored-pr',
    title,
    text,
    status: status[state],
    needsAttention: state === 'action',
    priority: state === 'action' ? 'high' : 'regular',
    options: [],
    primaryUrl: pr.url,
    sourceUrl: pr.url,
    prState: state,
    queueOrder: states.indexOf(state),
    revision,
  };
}
function stale(item) {
  if (item.prState === 'stale') return item;
  return {
    ...item,
    prState: 'stale',
    queueOrder: states.indexOf('stale'),
    status: 'stale',
    needsAttention: false,
    priority: 'regular',
    text: 'GitHub unavailable · Last observed open',
    revision: `stale:${item.revision}`,
  };
}

// Only a direct lookup of the same node can establish closure. Search can lag
// GitHub changes or lose visibility of an entire repository between calls.
export function createAuthoredPrSource({ graphql = githubQuery, now = Date.now, intervalMs = 60000 } = {}) {
  let viewer,
    pending,
    until = 0,
    backoffUntil = 0;
  let cache = new Map(),
    last = snapshot([]);
  async function refresh() {
    const completedIds = [];
    const refreshedIds = new Set();
    let unavailable = false;
    try {
      const result = await graphql('query Viewer { viewer { login } }');
      const login = result.viewer?.login;
      if (typeof login !== 'string' || !/^[\w-]+$/.test(login)) throw Error('Invalid GitHub identity.');
      if (viewer !== login) {
        cache = new Map();
        viewer = login;
      }
      const ids = await discover(graphql, login, now());
      const all = [...new Set([...ids, ...cache.keys()])];
      for (let i = 0; i < all.length; i += 20) {
        const batch = all.slice(i, i + 20);
        try {
          const { nodes } = await graphql(details, { ids: batch });
          if (!Array.isArray(nodes) || nodes.length !== batch.length)
            throw Error('Incomplete pull request lookup.');
          for (const [j, id] of batch.entries()) {
            try {
              const pr = nodes[j];
              if (!pr || pr.id !== id || pr.author?.login?.toLowerCase() !== login.toLowerCase())
                throw Error('Pull request inaccessible.');
              if (['MERGED', 'CLOSED'].includes(pr.state)) {
                if (cache.delete(id)) completedIds.push(`github-pr:${id}`);
                continue;
              }
              if (pr.state !== 'OPEN') throw Error('Unknown pull request state.');
              const finding = await hasBugbotFinding(graphql, pr);
              const review = await effectiveReview(graphql, pr);
              cache.set(id, pad(pr, ...classify(pr, review, finding)));
              refreshedIds.add(id);
            } catch (error) {
              if (error.limited) throw error;
              unavailable = true;
              if (cache.has(id)) cache.set(id, stale(cache.get(id)));
            }
          }
        } catch (error) {
          if (error.limited) throw error;
          unavailable = true;
          for (const id of batch) if (cache.has(id)) cache.set(id, stale(cache.get(id)));
        }
      }
    } catch (error) {
      unavailable = true;
      if (error.limited) backoffUntil = now() + 300000;
      for (const [id, item] of cache) {
        if (!refreshedIds.has(id)) cache.set(id, stale(item));
      }
    }
    until = now() + intervalMs;
    last = snapshot(cache.values(), completedIds, unavailable);
    return last;
  }
  return {
    listSnapshot({ force = false } = {}) {
      if (pending) return pending;
      if ((!force && now() < until) || now() < backoffUntil) return Promise.resolve(last);
      pending = refresh().finally(() => {
        pending = null;
      });
      return pending;
    },
  };
}
