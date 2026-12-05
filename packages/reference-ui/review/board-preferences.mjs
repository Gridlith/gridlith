// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { chatRestartStore } from './chat-restart-store.mjs';

export function openBoardPreferences(config, home = homedir()) {
  let path = ':memory:';
  if (config) {
    const dir = join(home, 'Library', 'Application Support', 'Gridlith', 'preferences');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const info = lstatSync(dir);
    if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077)))
      throw Error('Board preference directory must be private.');
    const scope = [
      config.origin,
      config.companyId,
      config.projectId,
      config.userId,
      config.scope,
      config.scope === 'issue' ? config.issueId : null,
    ];
    const fingerprint = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
    path = join(dir, `${fingerprint}.sqlite`);
    const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW || 0), 0o600);
    try {
      const file = fstatSync(fd);
      if (!file.isFile() || (process.getuid && (file.uid !== process.getuid() || file.mode & 0o077)))
        throw Error('Board preference file must be private.');
    } finally {
      closeSync(fd);
    }
  }
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout=1500;
    CREATE TABLE IF NOT EXISTS prefs(target TEXT, id TEXT, color INTEGER, label TEXT, row_id TEXT, PRIMARY KEY(target,id));
    CREATE TABLE IF NOT EXISTS undo(seq INTEGER PRIMARY KEY, target TEXT, id TEXT, color INTEGER, label TEXT, row_id TEXT);
    CREATE TABLE IF NOT EXISTS version(rev INTEGER NOT NULL);
    INSERT INTO version SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM version);
  `);
  const version = db.prepare('SELECT rev FROM version');
  const all = db.prepare('SELECT target,id,color,label,row_id FROM prefs ORDER BY rowid DESC');
  const latest = db.prepare('SELECT * FROM undo ORDER BY seq DESC LIMIT 1');
  const get = db.prepare('SELECT color,label,row_id FROM prefs WHERE target=? AND id=?');
  const put = db.prepare('INSERT OR REPLACE INTO prefs VALUES(?,?,?,?,?)');
  const remove = db.prepare('DELETE FROM prefs WHERE target=? AND id=?');
  const appendUndo = db.prepare('INSERT INTO undo(target,id,color,label,row_id) VALUES(?,?,?,?,?)');
  const popUndo = db.prepare('DELETE FROM undo WHERE seq=?');
  const bump = db.prepare('UPDATE version SET rev=rev+1');
  let cached;
  function read() {
    const { rev } = version.get();
    if (cached?.rev === rev) return cached;
    const item = new Map(),
      project = new Map(),
      dismissed = [],
      compactRows = new Set();
    for (const row of all.all()) {
      (row.target === 'item' ? item : project).set(row.id, row);
      if (row.label !== null && row.row_id) compactRows.add(row.row_id);
      if (row.label !== null) dismissed.push({ target: row.target, id: row.id, label: row.label });
    }
    cached = { rev, item, project, dismissed, compactRows, canUndo: !!latest.get() };
    return cached;
  }
  function apply(event, rev, label, parentRow) {
    db.exec('BEGIN IMMEDIATE');
    let committed = false;
    try {
      if (version.get().rev !== rev) return false;
      let { target, id } = event;
      let color, hidden, rowId;
      if (event.type === 'undo') {
        const prior = latest.get();
        if (!prior) return false;
        ({ target, id, color, label: hidden, row_id: rowId } = prior);
        popUndo.run(prior.seq);
      } else {
        if (!['item', 'project'].includes(target) || typeof id !== 'string') return false;
        const old = get.get(target, id);
        color = old?.color ?? null;
        hidden = old?.label ?? null;
        rowId = old?.row_id ?? null;
        switch (event.type) {
          case 'setColor':
            if (
              event.color !== null &&
              !(Number.isInteger(event.color) && event.color >= 0 && event.color < 28)
            )
              return false;
            if (color === event.color) return false;
            color = event.color;
            break;
          case 'dismiss':
            if (hidden !== null || typeof label !== 'string') return false;
            hidden = Array.from(label).slice(0, 256).join('');
            rowId = target === 'item' ? (parentRow ?? null) : null;
            break;
          case 'restore':
            if (hidden === null) return false;
            hidden = null;
            rowId = null;
            break;
          default:
            return false;
        }
        appendUndo.run(target, id, old?.color ?? null, old?.label ?? null, old?.row_id ?? null);
      }
      if (color === null && hidden === null) remove.run(target, id);
      else put.run(target, id, color, hidden, rowId);
      bump.run();
      db.exec('COMMIT');
      committed = true;
      return true;
    } finally {
      if (!committed) db.exec('ROLLBACK');
    }
  }
  return { read, apply, restartStore: chatRestartStore(db), close: () => db.close() };
}
