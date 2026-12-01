// SPDX-License-Identifier: Apache-2.0
import { codexActivityState, openOwner } from './codex-thread.mjs';

const pageSize = 32;
const minimumInterval = 5000;
const freshness = 24000;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// Called by the portfolio's normal refresh. One connection and at most two
// metadata pages per poll, regardless of how many rows the operator registered.
export function createCodexActivityObserver({ connect = openOwner, now = Date.now } = {}) {
  const observations = new Map();
  let allowed = new Set(),
    continuation,
    inFlight,
    nextPoll = 0;

  async function sample(targets) {
    let owner;
    try {
      owner = await connect();
      const seen = new Set();
      async function readPage(cursor) {
        const page = await owner.rpc('thread/list', {
          currentAccountOnly: true,
          archived: false,
          useStateDbOnly: true,
          sortKey: 'updated_at',
          sortDirection: 'desc',
          limit: pageSize,
          ...(cursor && { cursor }),
        });
        if (
          !Array.isArray(page?.data) ||
          page.data.length > pageSize ||
          (page.nextCursor != null && (typeof page.nextCursor !== 'string' || page.nextCursor.length > 4096))
        )
          throw Error('Invalid activity page.');
        for (const row of page.data) {
          if (!targets.has(row?.id) || !allowed.has(row.id) || seen.has(row.id)) continue;
          seen.add(row.id);
          const state = row.ephemeral === false && !row.parentThreadId && codexActivityState(row.status);
          if (state) observations.set(row.id, { state, observedAt: now() });
          else observations.delete(row.id);
        }
        return page.nextCursor || undefined;
      }
      // Keep hot threads fresh on every poll. The second page rotates so
      // eligible older threads are not permanently hidden behind the first page.
      const first = await readPage();
      let complete = !first;
      if (!first || seen.size === targets.size) {
        continuation = undefined;
      } else {
        const cursor = continuation || first;
        const next = await readPage(cursor);
        continuation = next === cursor ? undefined : next;
        complete = cursor === first && !next;
      }
      if (complete) for (const id of targets) if (!seen.has(id)) observations.delete(id);
    } catch {
      observations.clear();
      continuation = undefined;
      nextPoll = now() + 30000;
    } finally {
      owner?.close();
    }
  }

  return async function observe(threadIds) {
    const targets = new Set();
    for (const id of threadIds)
      if (typeof id === 'string' && id.length === 36 && idPattern.test(id)) targets.add(id);
    allowed = targets;
    for (const [id, value] of observations) {
      if (!allowed.has(id) || now() - value.observedAt >= freshness) observations.delete(id);
    }
    if (!targets.size) {
      continuation = undefined;
      return new Map();
    }
    if (!inFlight && now() >= nextPoll) {
      nextPoll = now() + minimumInterval;
      inFlight = sample(targets).finally(() => {
        inFlight = undefined;
      });
    }
    await inFlight;
    return new Map(
      [...observations].filter(
        ([id, value]) => targets.has(id) && allowed.has(id) && now() - value.observedAt < freshness,
      ),
    );
  };
}
