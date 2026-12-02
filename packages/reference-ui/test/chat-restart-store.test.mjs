// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openBoardPreferences } from '../review/board-preferences.mjs';

test('reopening a board restores only scoped display metadata and preserves independent open observations', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'gridlith-restart-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cfg = {
    origin: 'https://example.invalid',
    companyId: 'co',
    projectId: 'a',
    userId: 'u',
    scope: 'project',
  };
  const row = {
    chatId: 'sample',
    id: 'codex:sample',
    inventorySource: 'codex',
    sourceKind: 'chat-inventory',
    projectId: 'proj',
    projectName: 'Project',
    title: 'Example',
    updatedAt: '2026-01-01T00:00:00Z',
    observedAt: '2026-01-02T00:00:00Z',
    evidence: 'desktop',
  };
  const db = openBoardPreferences(cfg, home);
  assert.deepEqual(db.restartStore.read(), { activeChatsOnly: true, items: [] });
  db.restartStore.setView(false);
  db.restartStore.setItems([
    { ...row, text: 'private', url: 'file:///private', options: [1] },
    { ...row, evidence: 'codex-loaded' },
  ]);
  db.close();
  const reopened = openBoardPreferences(cfg, home);
  const saved = reopened.restartStore.read();
  assert.equal(saved.activeChatsOnly, false);
  assert.deepEqual(saved.items, [row, { ...row, evidence: 'codex-loaded' }]);
  const parallel = openBoardPreferences(cfg, home);
  parallel.restartStore.read();
  parallel.restartStore.setItems([{ ...row, observedAt: '2026-02-02T00:00:00Z' }]);
  reopened.restartStore.setItems([]);
  assert.equal(reopened.restartStore.read().items.length, 1);
  parallel.restartStore.setView(true);
  // Both hosts first see an empty slot. The later observation must win even
  // when it is the second insert, and the older host must not delete it.
  const other = { ...row, chatId: 'other', id: 'codex:other' };
  reopened.restartStore.setItems([other]);
  parallel.restartStore.setItems([{ ...other, observedAt: '2026-03-01T00:00:00Z' }]);
  reopened.restartStore.setItems([]);
  assert.equal(reopened.restartStore.read().items[0].observedAt, '2026-03-01T00:00:00Z');
  parallel.close();
  reopened.close();
  const separate = openBoardPreferences({ ...cfg, userId: 'different' }, home);
  assert.deepEqual(separate.restartStore.read(), { activeChatsOnly: true, items: [] });
  separate.close();
});
