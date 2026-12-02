// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const executables = process.platform === 'darwin' ? ['/opt/homebrew/bin/gh', '/usr/local/bin/gh'] : ['gh'];

// The desktop process also holds credentials for unrelated providers.
export async function githubQuery(query, variables = {}) {
  const env = Object.fromEntries(
    [
      'HOME',
      'USERPROFILE',
      'PATH',
      'SystemRoot',
      'APPDATA',
      'LOCALAPPDATA',
      'XDG_CONFIG_HOME',
      'GH_CONFIG_DIR',
      'GH_TOKEN',
      'GITHUB_TOKEN',
    ]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  );
  Object.assign(env, { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' });
  for (const executable of executables) {
    const args = ['api', '--hostname', 'github.com', 'graphql', '--input', '-'];
    try {
      const task = run(executable, args, {
        env,
        timeout: 18000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
      const child = task.child;
      child.stdin.on('error', () => {}); // A missing executable may close stdin immediately.
      child.stdin.end(JSON.stringify({ query, variables }));
      const { stdout } = await task;
      const result = JSON.parse(stdout);
      if (!result.data || result.errors?.length) throw Error('GitHub returned an incomplete response.');
      return result.data;
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      // A partial nodes lookup can contain null for a single inaccessible repository.
      try {
        const partial = JSON.parse(error.stdout);
        const records = partial.data?.search ?? partial.data;
        const prefix = partial.data?.search ? ['search', 'nodes'] : ['nodes'];
        if (
          Array.isArray(records?.nodes) &&
          partial.errors?.length &&
          partial.errors.every(
            (e) =>
              ['FORBIDDEN', 'NOT_FOUND'].includes(e.type) &&
              prefix.every((key, index) => e.path?.[index] === key) &&
              Number.isInteger(e.path[prefix.length]) &&
              e.path[prefix.length] >= 0 &&
              e.path[prefix.length] < records.nodes.length,
          )
        ) {
          for (const e of partial.errors) records.nodes[e.path[prefix.length]] = null;
          return partial.data;
        }
      } catch {
        /* No usable partial response. */
      }
      const limited = /rate limit|rate_limit/i.test(error.stderr || error.stdout || '');
      throw Object.assign(Error('GitHub read unavailable.'), { limited });
    }
  }
  throw Error('GitHub CLI unavailable.');
}

const pageInfo = 'pageInfo { hasNextPage endCursor }';
const search = `query Discover($term:String!, $after:String) {
  search(query:$term, type:ISSUE, first:100, after:$after) { issueCount nodes { ... on PullRequest { id } } ${pageInfo} }
}`;
const threadFields = `nodes { isResolved isOutdated comments(first:1) { nodes { author { __typename login } } } } ${pageInfo}`;
const fields = `id state url title number baseRefName headRefOid isDraft author { login }
  repository { nameWithOwner } mergeable mergeStateStatus reviewDecision
  reviewRequests(first:1) { totalCount }
  latestOpinionatedReviews(first:100,writersOnly:true) { nodes { state } ${pageInfo} }
  commits(last:1) { nodes { commit { statusCheckRollup { state } } } }
  reviewThreads(first:50) { ${threadFields} }`;
export const details = `query Details($ids:[ID!]!) { nodes(ids:$ids) { ... on PullRequest { ${fields} } } }`;
const threads = `query Threads($id:ID!, $after:String!) {node(id:$id) { ... on PullRequest {headRefOid reviewThreads(first:100,after:$after) { ${threadFields} } } } }`;

function nextPage(page, previous) {
  if (typeof page?.hasNextPage !== 'boolean') throw Error('Missing pagination evidence.');
  if (!page.hasNextPage) return null;
  if (!page.endCursor || previous.has(page.endCursor)) throw Error('Invalid pagination cursor.');
  previous.add(page.endCursor);
  return page.endCursor;
}

export async function discover(query, login, now) {
  const ids = new Set();
  const term = `is:pr is:open author:${login}`;
  const stamp = (seconds) => new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');
  async function range(lo, hi, bounded) {
    const cursors = new Set();
    let after = null;
    do {
      const { search: page } = await query(search, {
        term: bounded ? `${term} created:${stamp(lo)}..${stamp(hi)}` : term,
        after,
      });
      if (!Array.isArray(page?.nodes) || !Number.isInteger(page.issueCount)) throw Error('Invalid search.');
      // GitHub caps a search at 1000 results. Disjoint creation-time windows
      // allow large accounts to traverse their complete available inventory.
      if (page.issueCount > 1000) {
        if (lo >= hi) throw Error('GitHub search window exceeded.');
        const mid = Math.floor((lo + hi) / 2);
        await range(lo, mid, true);
        await range(mid + 1, hi, true);
        return;
      }
      for (const node of page.nodes) {
        // Search hits may disappear between pages. Recheck known IDs directly.
        if (typeof node?.id === 'string' && node.id) ids.add(node.id);
      }
      after = nextPage(page.pageInfo, cursors);
    } while (after);
  }
  await range(0, Math.floor(now / 1000) + 60, false);
  return ids;
}

export async function hasBugbotFinding(query, pr) {
  let page = pr.reviewThreads;
  const cursors = new Set();
  for (;;) {
    if (!Array.isArray(page?.nodes)) throw Error('Missing review threads.');
    for (const thread of page.nodes) {
      if (thread.isResolved !== false || thread.isOutdated !== false) continue;
      const actor = thread.comments?.nodes?.[0]?.author;
      if (actor?.__typename === 'Bot' && ['cursor', 'cursor[bot]'].includes(actor.login)) return true;
    }
    const after = nextPage(page.pageInfo, cursors);
    if (!after) return false;
    const { node } = await query(threads, { id: pr.id, after });
    if (node?.headRefOid !== pr.headRefOid) throw Error('Head changed during review.');
    page = node.reviewThreads;
  }
}

const opinions = `query Opinions($id:ID!, $after:String!) {node(id:$id) { ... on PullRequest {headRefOid latestOpinionatedReviews(first:100,after:$after,writersOnly:true) { nodes {state} ${pageInfo} } } } }`;
export async function effectiveReview(query, pr) {
  if (pr.reviewDecision) return pr.reviewDecision;
  let approved = false;
  let page = pr.latestOpinionatedReviews;
  const cursors = new Set();
  for (;;) {
    if (!Array.isArray(page?.nodes)) throw Error('Missing review evidence.');
    if (page.nodes.some((r) => r.state === 'CHANGES_REQUESTED')) return 'CHANGES_REQUESTED';
    approved ||= page.nodes.some((r) => r.state === 'APPROVED');
    const after = nextPage(page.pageInfo, cursors);
    if (!after) return approved ? 'APPROVED' : null;
    const { node } = await query(opinions, { id: pr.id, after });
    if (node?.headRefOid !== pr.headRefOid) throw Error('Head changed during review.');
    page = node.latestOpinionatedReviews;
  }
}
