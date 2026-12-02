// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { openBoardPreferences } from '../review/board-preferences.mjs';
import { externalInventorySnapshot, inventorySnapshot } from '../review/chat-inventory.mjs';
import { reconcileRestartChats } from '../review/restart-chats.mjs';
import { createSession } from '../review/session.mjs';

const id = '12345678-1234-5678-9abc-123456789abc',
  now = Date.now(),
  time = (n) => new Date(now + n).toISOString();
const inventory = (chats, n = 0) => ({ observedAt: time(n), bindings: [], chats });
const chat = {
  id,
  source: 'codex',
  title: 'Example',
  state: 'working',
  updatedAt: time(-1000),
  nativeProject: { id: 'p', name: 'Project' },
};
function memory() {
  let value = { activeChatsOnly: true, items: [] };
  return {
    read: () => structuredClone(value),
    setView: (activeChatsOnly) => {
      value = { ...value, activeChatsOnly };
    },
    setItems: (items) => {
      value = { ...value, items: structuredClone(items) };
    },
  };
}
test('restart restores one stale non-actionable pad and view, preserves partial observations, and retires on authoritative closure', async () => {
  const store = memory();
  let snap = inventorySnapshot(inventory([chat]), [], [], now);
  const source = {
    listSnapshot: async () => {
      if (!snap) throw Error('offline');
      return snap;
    },
  };
  let session = createSession(source, { restartStore: store, macControl() {} });
  await session.refresh();
  assert.equal(session.frame().cells[0].status, 'running');
  await session.act({ type: 'toggleChatView', frameKey: session.frame().frameKey });
  assert.equal(store.read().activeChatsOnly, false);
  assert.deepEqual(
    Object.keys(store.read().items[0]).sort(),
    [
      'id',
      'chatId',
      'inventorySource',
      'title',
      'projectId',
      'projectName',
      'updatedAt',
      'observedAt',
      'evidence',
      'sourceKind',
    ].sort(),
  );
  session = createSession(source, { restartStore: store, macControl() {} });
  const frame = session.frame();
  assert.equal(frame.activeChatsOnly, false);
  assert.equal(frame.cells[0].status, 'stale');
  assert.equal(frame.items[0].canFocus, false);
  assert.equal(frame.items[0].canDraft, false);
  assert.equal(frame.items[0].canCloseTab, false);
  assert.equal(frame.activeChatCount, 0);
  assert.equal(frame.rows[0].name, 'Project');
  snap = null;
  await session.refresh();
  assert.equal(session.frame().cells.length, 1);
  await session.act({ type: 'toggleChatView', frameKey: session.frame().frameKey }, true);
  assert.equal(store.read().activeChatsOnly, true);
  snap = externalInventorySnapshot(inventory([], 100), [], now + 100);
  await session.refresh();
  assert.equal(session.frame().cells[0].status, 'stale');
  snap = inventorySnapshot(inventory([], -500), [], [], now);
  await session.refresh();
  assert.equal(store.read().items.length, 1);
  snap = inventorySnapshot(inventory([], 1000), [], [], now + 1000);
  await session.refresh();
  assert.equal(session.frame().cells.length, 0);
  assert.equal(store.read().items.length, 0);
});

test('loaded Codex observations and desktop activity have independent closure authority', () => {
  const desktop = inventorySnapshot(inventory([chat]), [], [], now);
  const item = desktop.items[0];
  item.chatEvidence['codex-loaded'] = { open: true, observedAt: time(1) };
  let { stored } = reconcileRestartChats(desktop, []);
  assert.equal(stored.length, 2);
  const emptyLoaded = { items: [], completeChatSources: { codex: { 'codex-loaded': time(2) } } };
  const partial = reconcileRestartChats(emptyLoaded, stored);
  assert.deepEqual(
    partial.stored.map((x) => x.evidence),
    ['desktop'],
  );
  assert.equal(partial.items.length, 1);
  assert.equal(partial.items[0].status, 'stale');
  stored = reconcileRestartChats(
    inventorySnapshot(inventory([{ ...chat, state: 'stale' }], 3), [], [], now + 3),
    partial.stored,
  ).stored;
  assert.equal(stored.length, 1);
  const closed = reconcileRestartChats(
    inventorySnapshot(inventory([{ ...chat, state: 'stale', open: false }], 4), [], [], now + 4),
    stored,
  );
  assert.equal(closed.stored.length, 0);
});

test('a fresh unrelated source cannot retire the last open record of an unobserved source', () => {
  const row = { ...chat, source: 'claude-code' };
  const initial = externalInventorySnapshot(inventory([row]), [], now);
  const { stored } = reconcileRestartChats(initial, []);
  const partial = externalInventorySnapshot(
    { ...inventory([], 1000), sourceObservedAt: { 'grok-bot': time(1000) } },
    [],
    now + 1000,
  );
  assert.equal(reconcileRestartChats(partial, stored).stored.length, 1);
});

test('prelaunch replay and older history cannot promote a restored row or move it to another project', async () => {
  const store = memory();
  let snap = inventorySnapshot(inventory([chat], -2000), [], [], now);
  const src = { listSnapshot: async () => snap };
  const preferences = openBoardPreferences();
  const original = createSession(src, { restartStore: store, preferences });
  await original.refresh();
  await original.act({
    type: 'setColor',
    target: 'item',
    id: original.frame().cells[0].id,
    color: 12,
    frameKey: original.frame().frameKey,
  });
  assert.equal(original.frame().cells[0].color, 12);
  const session = createSession(src, { restartStore: store, preferences, macControl() {} });
  for (const [state, stamp] of [
    ['working', -2000],
    ['attention', -2000],
    ['idle', -3000],
    ['stale', -3000],
  ]) {
    snap = inventorySnapshot(
      inventory([{ ...chat, state, nativeProject: { id: 'elsewhere', name: 'Another project' } }], stamp),
      [],
      [],
      now,
    );
    snap.projects.unshift({ id: 'prs', name: 'Pull requests' }, { id: 'pinned', name: 'Pinned' });
    await session.refresh();
    const frame = session.frame();
    assert.deepEqual(
      frame.rows.slice(0, 2).map((row) => row.id),
      ['prs', 'pinned'],
    );
    assert.equal(frame.cells[0].status, 'stale');
    assert.equal(frame.cells[0].color, undefined);
    assert.equal(frame.rows.find((row) => row.row === frame.cells[0].row).name, 'Project');
    assert.equal(frame.items[0].canFocus, false);
    assert.equal(frame.items[0].canCloseTab, false);
    assert.equal(frame.activeChatCount, 0);
  }
  const current = Date.now() + 100;
  snap = inventorySnapshot(
    { ...inventory([{ ...chat, state: 'attention' }]), observedAt: new Date(current).toISOString() },
    [],
    [],
    current,
  );
  await session.refresh();
  assert.equal(session.frame().cells[0].status, 'blocked');
  assert.equal(session.frame().cells[0].color, 12);
  assert.equal(session.frame().items[0].canFocus, true);
  assert.equal(session.frame().activeChatCount, 1);
});

test('a live chat keeps its verified destination when activity goes stale within the same session', async () => {
  const store = memory();
  let snap = inventorySnapshot(inventory([chat]), [], [], now);
  const source = { listSnapshot: async () => snap };
  const options = { restartStore: store, macControl() {} };
  let session = createSession(source, options);
  for (const restarted of [false, true]) {
    if (restarted) {
      session = createSession(source, options);
      assert.equal(session.frame().items[0].canFocus, false);
      snap = inventorySnapshot(inventory([chat], 1000), [], [], now + 1000);
    }
    await session.refresh();
    snap = inventorySnapshot(inventory([{ ...chat, state: 'stale' }], 2000), [], [], now + 2000);
    await session.refresh();
    assert.equal(session.frame().cells[0].status, 'stale');
    assert.equal(session.frame().items[0].canFocus, true);
    assert.equal(session.frame().items[0].canCloseTab, true);
    snap = { items: [] };
    await session.refresh();
    assert.equal(session.frame().items[0].canFocus, false);
    assert.equal(session.frame().items[0].canCloseTab, false);
  }
});

test('offline empty board persists a view toggle and retries its source on navigation', async () => {
  const store = memory();
  let reads = 0;
  let online = false;
  const session = createSession(
    {
      async listSnapshot() {
        reads++;
        if (!online) throw Error('offline');
        return inventorySnapshot(inventory([chat]), [], [], now);
      },
    },
    { restartStore: store },
  );
  await session.act({ type: 'toggleChatView', frameKey: session.frame().frameKey });
  assert.equal(store.read().activeChatsOnly, false);
  assert.equal(reads, 1);
  online = true;
  await session.act({ type: 'pad', row: 0, column: 0, frameKey: session.frame().frameKey }, true);
  assert.equal(reads, 2);
  assert.equal(session.frame().cells[0].status, 'running');
});

test('first live refresh preserves explicit restored selection and deliberate bank navigation', async () => {
  const store = memory();
  const chats = Array.from({ length: 10 }, (_, index) => ({
    ...chat,
    id: id.slice(0, -2) + String(index).padStart(2, '0'),
    title: `Chat ${index}`,
  }));
  const source = { listSnapshot: async () => inventorySnapshot(inventory(chats), [], [], now) };
  await createSession(source, { restartStore: store }).refresh();
  for (const scenario of ['selected', 'paged away', 'no selection']) {
    const session = createSession(source, { restartStore: store });
    async function act(event) {
      await session.act({ ...event, frameKey: session.frame().frameKey }, true);
    }
    await act({ type: 'bank', delta: 1 });
    const target = session.frame().cells[1];
    if (scenario !== 'no selection') await act({ type: 'pad', row: target.row, column: target.column });
    if (scenario === 'paged away') await act({ type: 'bank', delta: -1 });
    await session.refresh();
    const frame = session.frame();
    assert.equal(frame.bank, scenario === 'paged away' ? 0 : 1);
    if (scenario === 'no selection') assert.ok(frame.cells.some((cell) => cell.id === frame.selectedId));
    else assert.equal(frame.selectedId, target.id);
  }
});
