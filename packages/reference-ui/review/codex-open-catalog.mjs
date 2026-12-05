// SPDX-License-Identifier: Apache-2.0
import { codexActivityState, openOwner } from './codex-thread.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const pageSize = 32;

async function* pages(owner, method, params) {
  const cursors = new Set();
  let cursor;
  for (let index = 0; index < 128; index++) {
    const page = await owner.rpc(method, { ...params, limit: pageSize, ...(cursor && { cursor }) });
    if (!Array.isArray(page?.data) || page.data.length > pageSize) throw Error('Invalid catalog page');
    yield page.data;
    cursor = page.nextCursor;
    if (cursor == null) return;
    if (typeof cursor !== 'string' || !cursor.length || cursor.length > 4096 || cursors.has(cursor))
      throw Error('Invalid catalog cursor');
    cursors.add(cursor);
  }
  throw Error('Incomplete catalog');
}

// Loaded IDs are owner-wide. Only return metadata also visible in the current
// account's nonarchived list on this same connection. Never derive a title from a preview.
export function createCodexOpenCatalog({ connect = openOwner, now = Date.now } = {}) {
  let pending;
  async function sample() {
    const owner = await connect();
    try {
      const loaded = new Set();
      for await (const page of pages(owner, 'thread/loaded/list', {})) {
        for (const id of page) {
          if (typeof id !== 'string' || !uuid.test(id)) throw Error('Invalid loaded chat');
          loaded.add(id);
        }
      }
      const chats = [];
      if (loaded.size) {
        const params = {
          currentAccountOnly: true,
          archived: false,
          useStateDbOnly: true,
          sortKey: 'updated_at',
          sortDirection: 'desc',
        };
        for await (const page of pages(owner, 'thread/list', params)) {
          for (const row of page) {
            if (!loaded.delete(row?.id) || row.ephemeral !== false || row.parentThreadId) continue;
            const state = codexActivityState(row.status);
            if (row.status?.type === 'notLoaded') continue;
            if (!Number.isFinite(row.updatedAt)) throw Error('Invalid chat timestamp');
            const title =
              typeof row.name === 'string'
                ? row.name
                    .replace(/\p{Cc}/gu, ' ')
                    .trim()
                    .slice(0, 480)
                : '';
            chats.push({
              id: row.id,
              source: 'codex',
              title: title || 'Untitled Codex chat',
              updatedAt: new Date(row.updatedAt * 1000).toISOString(),
              state: state || 'stale',
              open: true,
            });
          }
          if (!loaded.size) break;
        }
      }
      return { observedAt: new Date(now()).toISOString(), chats };
    } finally {
      owner.close();
    }
  }
  return () => {
    if (!pending)
      pending = sample()
        .catch(() => null)
        .finally(() => {
          pending = undefined;
        });
    return pending;
  };
}
