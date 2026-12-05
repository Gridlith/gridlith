// SPDX-License-Identifier: Apache-2.0
const sources = new Set(['codex', 'chatgpt', 'claude-desktop', 'claude-code', 'grok-bot']);
const channels = new Set(['desktop', 'codex-loaded', 'external']);
const label = (value, max) =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !/\p{Cc}/u.test(value);
const stamp = (value) => label(value, 64) && Number.isFinite(Date.parse(value));

// Persist display metadata only. Reauthorization and actions belong to a live source.
function metadata(item) {
  if (
    !item ||
    !sources.has(item.inventorySource) ||
    !label(item.chatId, 160) ||
    item.id !== `${item.inventorySource}:${item.chatId}` ||
    !label(item.projectId, 4096) ||
    !label(item.projectName, 1024) ||
    !label(item.title, 1024) ||
    !stamp(item.updatedAt) ||
    !stamp(item.observedAt) ||
    !channels.has(item.evidence)
  )
    return null;
  const { id, chatId, inventorySource, projectId, projectName, title, updatedAt, observedAt, evidence } =
    item;
  return {
    id,
    chatId,
    inventorySource,
    sourceKind: 'chat-inventory',
    projectId,
    projectName,
    title,
    updatedAt,
    observedAt,
    evidence,
  };
}

const cacheKey = (item) => JSON.stringify([item.id, item.evidence]);

export function chatRestartStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_view(singleton INTEGER PRIMARY KEY CHECK(singleton=1), active INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS open_chat_cache(cache_key TEXT PRIMARY KEY, metadata TEXT NOT NULL);
  `);
  const view = db.prepare('SELECT active FROM chat_view WHERE singleton=1');
  const select = db.prepare('SELECT cache_key, metadata FROM open_chat_cache ORDER BY rowid');
  const saveView = db.prepare('INSERT OR REPLACE INTO chat_view VALUES(1,?)');
  const add = db.prepare(`INSERT INTO open_chat_cache VALUES(?,?) ON CONFLICT(cache_key)
    DO UPDATE SET metadata=excluded.metadata WHERE
      julianday(json_extract(excluded.metadata,'$.observedAt')) >
      julianday(json_extract(open_chat_cache.metadata,'$.observedAt'))`);
  const update = db.prepare(`UPDATE open_chat_cache SET metadata=? WHERE cache_key=? AND
    (metadata=? OR julianday(?) > julianday(json_extract(metadata,'$.observedAt')))`);
  const remove = db.prepare('DELETE FROM open_chat_cache WHERE cache_key=? AND metadata=?');
  let baseline;
  function read() {
    const rows = select.all();
    baseline = new Map(rows.map((row) => [row.cache_key, row.metadata]));
    const items = [];
    for (const row of rows) {
      try {
        const item = metadata(JSON.parse(row.metadata));
        if (item && cacheKey(item) === row.cache_key) items.push(item);
      } catch {
        /* Ignore an unreadable record without hiding its neighbors. */
      }
    }
    return { activeChatsOnly: view.get()?.active !== 0, items };
  }
  return {
    read,
    setView(activeChatsOnly) {
      if (typeof activeChatsOnly === 'boolean') saveView.run(Number(activeChatsOnly));
    },
    setItems(items) {
      if (!baseline) read();
      const next = new Map();
      for (const item of items) {
        const record = metadata(item);
        if (record) next.set(cacheKey(record), JSON.stringify(record));
      }
      if (next.size === baseline.size && [...next].every(([id, value]) => baseline.get(id) === value)) return;
      // Compare with this session's last observation, so a retiring host cannot
      // delete or overwrite a different observation saved by the replacement host.
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const [id, previous] of baseline) if (!next.has(id)) remove.run(id, previous);
        for (const [id, value] of next) {
          const previous = baseline.get(id);
          if (previous === undefined) add.run(id, value);
          else if (previous !== value) update.run(value, id, previous, JSON.parse(value).observedAt);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      baseline = next;
    },
  };
}
