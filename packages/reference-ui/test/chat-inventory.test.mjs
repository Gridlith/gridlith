// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  applyCodexActivity,
  externalInventorySnapshot,
  inventoryChatUrl,
  inventorySnapshot,
  loadChatInventory,
  loadExternalInventory,
} from '../review/chat-inventory.mjs';
import { createPortfolio } from '../review/portfolio.mjs';
import { createSession } from '../review/session.mjs';

const scope = {
  origin: 'http://127.0.0.1:3100',
  companyId: 'sample',
  projectId: 'board',
  userId: 'operator',
};
const time = '2026-01-10T03:00:00Z',
  now = Date.parse(time);
const uuid = (n) => `11223344-5566-7788-99aa-${n.toString(16).padStart(12, '0')}`;
const chat = (n, data = {}) => ({
  source: 'codex',
  id: uuid(n),
  title: `Conversation ${n}`,
  state: 'idle',
  updatedAt: time,
  ...data,
});
const inventory = (chats = [], bindings = []) => ({ version: 1, scope, observedAt: time, chats, bindings });

test('explicit bindings group providers; native projects and the catchall follow in source order', () => {
  const shared = { id: 'one', name: 'Acme' },
    team = { id: 'ops', name: 'Operations' };
  const chats = [
    chat(0),
    chat(1),
    chat(2, { source: 'chatgpt' }),
    chat(3, { nativeProject: shared }),
    chat(4, { nativeProject: shared, source: 'chatgpt' }),
    chat(5),
    chat(6, { source: 'chatgpt' }),
    chat(7),
  ];
  const bindings = [
    { ...chats[1], project: shared, workstream: team },
    { ...chats[2], project: shared, workstream: team },
    { ...chats[7], project: { id: 'board', name: 'Override' } },
  ];
  const result = inventorySnapshot(
    inventory(chats, bindings),
    [{ id: 'board', name: 'Board' }],
    [{ threadId: uuid(0) }],
    now,
  );
  assert.equal(result.items.length, 7);
  assert.equal(result.items[0].projectId, result.items[1].projectId);
  assert.equal(result.items[0].projectName, 'Acme · Operations');
  assert.equal(result.items[0].sourceUrl, `codex://threads/${uuid(1)}`);
  assert.equal(result.items[1].sourceUrl, `https://chatgpt.com/c/${uuid(2)}`);
  assert.equal(result.items[2].projectId, result.items[3].projectId);
  assert.equal(result.items[4].projectId, result.items[5].projectId);
  assert.equal(result.items[5].projectName, 'Other chats');
  assert.equal(result.items[6].projectName, 'Board');
  assert.equal(result.projects.length, 3);
  assert.throws(() => inventorySnapshot(inventory([chat(1), chat(1)]), [], [], now));
});

test('fresh status and attention use provider evidence; expired observation overrides working and attention', () => {
  const data = inventory([
    chat(1, { state: 'working' }),
    chat(2),
    chat(3, { state: 'attention', priority: 'high' }),
    chat(4, { state: 'stale' }),
  ]);
  const fresh = inventorySnapshot(data, [], [], now);
  assert.deepEqual(
    fresh.items.map((i) => i.status),
    ['running', 'idle', 'blocked', 'stale'],
  );
  assert.equal(fresh.items[2].needsAttention, true);
  assert.equal(fresh.items[2].priority, 'high');
  assert.equal(
    inventorySnapshot(data, [], [], now + 16 * 60000).items.every(
      (i) => i.status === 'stale' && !i.needsAttention,
    ),
    true,
  );
});

test('scope, ownership modes, regular files and atomic replacements determine import visibility', {
  skip: !process.getuid && 'POSIX registry',
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gridlith-inventory-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'chat-inventory.json'),
    next = join(dir, 'next');
  const publish = async (data) => {
    await writeFile(next, JSON.stringify(data), { mode: 0o600 });
    await rename(next, file);
  };
  assert.equal(await loadChatInventory(scope, dir), null);
  await publish(inventory([chat(1)]));
  assert.equal((await loadChatInventory(scope, dir)).chats.length, 1);
  await publish(inventory([chat(2), chat(3)]));
  assert.equal((await loadChatInventory(scope, dir)).chats.length, 2);
  await assert.rejects(loadChatInventory({ ...scope, userId: 'other' }, dir));
  await chmod(file, 0o644);
  await assert.rejects(loadChatInventory(scope, dir));
  await rename(file, next);
  await symlink(next, file);
  await assert.rejects(loadChatInventory(scope, dir));
});

test('all inventory banks are selectable, retain identity on regrouping and expose read-only controls', async () => {
  const thread = { threadId: uuid(0), title: 'Pinned' };
  const data = inventory(
    Array.from({ length: 83 }, (_, n) => chat(n, { source: n % 2 ? 'chatgpt' : 'codex' })),
  );
  data.observedAt = new Date().toISOString();
  const base = (id, name, items = []) => ({
    listSnapshot: async () => ({ projects: [{ id, name }], items }),
  });
  const boardItem = {
    id: 'pr',
    title: 'Review',
    text: '',
    revision: 'r1',
    options: [],
    projectId: scope.projectId,
  };
  const source = createPortfolio(scope, {
    store: { load: async () => ({ projects: [], threads: [thread] }), loadInventory: async () => data },
    createProject: () => base(scope.projectId, 'Pull requests', [boardItem]),
    createThread: () =>
      base(`codex-project:${uuid(0)}`, 'Pinned', [
        { ...boardItem, id: `codex:${uuid(0)}`, projectId: `codex-project:${uuid(0)}` },
      ]),
  });
  const opened = [];
  const session = createSession(source, {
    macControl() {},
    openLink: (item, kind) => opened.push([item.sourceUrl, kind]),
  });
  await session.refresh();
  const act = (type, detail = {}) => session.act({ type, ...detail, frameKey: session.frame().frameKey });
  await act('toggleChatView');
  assert.deepEqual(
    session.frame().rows.map((r) => r.name),
    ['Pull requests', 'Pinned', 'Other chats'],
  );
  assert.equal(session.frame().banks, 11);
  for (let n = 0; n < 10; n++) await act('bank', { delta: 1 });
  await act('pad', { row: 2, column: 0 });
  const selected = session.frame().selectedId;
  assert.equal(selected, `chatgpt:${uuid(81)}`);
  const current = session.frame().items.find((i) => i.id === selected);
  assert.equal(current.canCloseTab, true);
  assert.equal(current.canDraft, false);
  await act('draftEdit', { text: 'Unsafe implicit reply' });
  assert.equal(session.frame().draft, undefined);
  await act('focus');
  await act('closeTab');
  assert.deepEqual(opened, [
    [`https://chatgpt.com/c/${uuid(81)}`, 'focus'],
    [`https://chatgpt.com/c/${uuid(81)}`, 'closeTab'],
  ]);
  assert.throws(() => source.dispatchDraft({ item: { id: selected } }));
  data.bindings = [{ source: 'chatgpt', id: uuid(81), project: { id: 'ops', name: 'Operations' } }];
  await session.refresh();
  assert.equal(session.frame().selectedId, selected);
  assert.equal(session.frame().cells.find((c) => c.id === selected).column, 0);
  assert.equal(session.frame().rows.at(-1).name, 'Operations');
  data.chats = null;
  await session.refresh();
  assert.deepEqual(
    session.frame().rows.map((r) => r.name),
    ['Pull requests', 'Pinned'],
  );
});

test('vertical pages include every project and keep a selected chat when the collector reorders the inventory', async () => {
  const chats = Array.from({ length: 35 }, (_, n) =>
    chat(n, { nativeProject: { id: `p-${n}`, name: `Project ${n}` } }),
  );
  const data = inventory(chats);
  data.observedAt = new Date().toISOString();
  const session = createSession(
    {
      listSnapshot: async () => inventorySnapshot(data, [], []),
    },
    {},
  );
  await session.refresh();
  const act = (type, fields) => session.act({ type, ...fields, frameKey: session.frame().frameKey });
  await act('toggleChatView');
  assert.equal(session.frame().pages, 5);
  for (let i = 0; i < 4; i++) await act('page', { delta: 1 });
  await act('pad', { row: 2, column: 0 });
  const selectedId = session.frame().selectedId;
  assert.equal(selectedId, `codex:${uuid(34)}`);
  data.chats.reverse();
  await session.refresh();
  assert.equal(session.frame().page, 4);
  assert.equal(session.frame().selectedId, selectedId);
  assert.equal(session.frame().cells.find((cell) => cell.id === selectedId).row, 2);
});

test('thousands of catchall chats stay accessible while only the visible bank and selection cross the bridge', async () => {
  const chats = Array.from({ length: 2882 }, (_, n) => chat(n, { source: n < 2820 ? 'chatgpt' : 'codex' }));
  const data = inventory(chats);
  data.observedAt = new Date().toISOString();
  const session = createSession({ listSnapshot: async () => inventorySnapshot(data, [], []) }, {});
  await session.refresh();
  assert.equal(session.frame().selectedId, null);
  await session.act({ type: 'toggleChatView', frameKey: session.frame().frameKey });
  await session.act({ type: 'pad', row: 0, column: 0, frameKey: session.frame().frameKey });
  assert.equal(session.frame().banks, 361);
  for (let i = 0; i < 360; i++) {
    await session.act({ type: 'bank', delta: 1, frameKey: session.frame().frameKey });
  }
  const frame = session.frame();
  assert.equal(frame.bank, 360);
  assert.equal(frame.cells.length, 2);
  assert.equal(frame.items.length, 3); // Two visible pads plus the selection back in the first bank.
  assert.equal(frame.cells.at(-1).id, `codex:${uuid(2881)}`);
  assert.ok(JSON.stringify(frame).length < 8192);
});

test('only validated visible Codex inventory IDs enter the live activity check and uncertain signals preserve collected state', async () => {
  const input = inventory([chat(0), chat(1), chat(2), chat(3, { source: 'chatgpt' }), chat(4)]);
  const { items } = inventorySnapshot(input, [], [{ threadId: uuid(0) }], now);
  const live = await applyCodexActivity(
    items,
    async (ids) => {
      assert.deepEqual(ids, [uuid(1), uuid(2), uuid(4)]);
      return new Map([
        [uuid(1), { state: 'working', observedAt: now }],
        [uuid(2), { state: 'attention', observedAt: now - 3600000 }],
        [uuid(3), { state: 'working', observedAt: now }],
        [uuid(4), { state: 'attention', observedAt: now }],
      ]);
    },
    () => now,
  );
  assert.deepEqual(
    live.map((i) => i.status),
    ['running', 'idle', 'idle', 'blocked'],
  );
  assert.equal(live.at(-1).needsAttention, true);
  assert.deepEqual(
    await applyCodexActivity(
      items,
      async () => {
        throw Error('unavailable');
      },
      () => now,
    ),
    items,
  );
});

test('rank and recency move inventory within a mixed row without retargeting an old pad press', async () => {
  const pr = (id) => ({ id, projectId: 'board', revision: 'r', title: id, text: '', options: [] });
  const chats = [
    chat(1),
    chat(2, { state: 'working' }),
    chat(3, { state: 'attention' }),
    chat(4, { state: 'idle', updatedAt: '2026-01-09T00:00:00Z' }),
    chat(5, { state: 'stale' }),
  ];
  const data = inventory(
    chats,
    chats.map(({ id, source }) => ({ id, source, project: { id: 'board', name: 'Board' } })),
  );
  data.observedAt = new Date().toISOString();
  const board = { id: 'board', name: 'Board' };
  const session = createSession(
    {
      listSnapshot: async () => {
        const snapshot = inventorySnapshot(data, [board], []);
        return { projects: [board], items: [pr('second PR'), ...snapshot.items, pr('first PR')] };
      },
    },
    {},
  );
  await session.refresh();
  await session.act({ type: 'toggleChatView', frameKey: session.frame().frameKey });
  const ids = () => session.frame().cells.map((c) => c.id);
  const expected = [3, 2, 1, 4, 5].map((n) => `codex:${uuid(n)}`);
  assert.deepEqual(ids(), ['second PR', 'first PR', ...expected]);
  await session.act({ type: 'pad', row: 0, column: 3, frameKey: session.frame().frameKey });
  const selected = session.frame().selectedId;
  const stalePress = { type: 'pad', row: 0, column: 3, frameKey: session.frame().frameKey };
  chats[1].state = 'stale';
  await session.refresh();
  assert.equal(session.frame().selectedId, selected);
  assert.notEqual(ids()[3], selected);
  await session.act(stalePress);
  assert.equal(session.frame().selectedId, selected);
  assert.deepEqual(ids().slice(0, 2), ['second PR', 'first PR']);
});

test('fresh inventory fills a pinned chat activity gap without replacing its direct reply identity', async () => {
  const id = uuid(1),
    thread = { threadId: id, title: 'Pinned' },
    projectId = `codex-project:${id}`;
  let nativeStatus = 'stale';
  const data = inventory([chat(1, { state: 'working' })]);
  data.observedAt = new Date().toISOString();
  const source = createPortfolio(scope, {
    store: { load: async () => ({ projects: [], threads: [thread] }), loadInventory: async () => data },
    createProject: () => ({
      listSnapshot: async () => ({ projects: [{ id: 'board', name: 'Board' }], items: [] }),
    }),
    createThread: () => ({
      listSnapshot: async () => ({
        projects: [{ id: projectId, name: thread.title }],
        items: [
          {
            id: `codex:${id}`,
            threadId: id,
            sourceKind: 'codex-thread',
            projectId,
            title: thread.title,
            text: 'Registered',
            revision: 'direct-r1',
            sourceUrl: `codex://threads/${id}`,
            options: [],
            status: nativeStatus,
          },
        ],
      }),
    }),
  });
  const result = await source.listSnapshot();
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].sourceKind, 'codex-thread');
  assert.equal(result.items[0].revision, 'direct-r1');
  assert.equal(result.items[0].status, 'running');
  nativeStatus = 'idle';
  assert.equal((await source.listSnapshot()).items[0].status, 'idle');
  nativeStatus = 'stale';
  data.observedAt = time;
  assert.equal((await source.listSnapshot()).items[0].status, 'stale');
});

test('ChatGPT activity health distinguishes a fresh empty or idle feed from missing, stale and unobservable activity', () => {
  const report = (data, t = now) => inventorySnapshot(data, [], [], t).chatgptActivityUnavailable;
  assert.equal(report(null), true);
  assert.equal(report(inventory([])), false);
  assert.equal(report(inventory([chat(1, { source: 'chatgpt', state: 'idle' })])), false);
  assert.equal(report(inventory([chat(1, { source: 'chatgpt', state: 'stale' })])), true);
  assert.equal(
    report(
      inventory([
        chat(1, { source: 'chatgpt', state: 'stale' }),
        chat(2, { source: 'chatgpt', state: 'working' }),
      ]),
    ),
    false,
  );
  assert.equal(report(inventory([]), now + 16 * 60000), true);
});

test('Active keeps enrolled rows, counts real activity and retains a selected chat as it becomes idle', async () => {
  const data = inventory([
    chat(1, { state: 'working' }),
    chat(2, { source: 'chatgpt', state: 'stale', nativeProject: { id: 'quiet', name: 'Quiet' } }),
  ]);
  const pinned = [
    { id: 'prs', name: 'PR reviews' },
    { id: 'pinned', name: 'Pinned' },
  ];
  const thread = {
    id: 'direct',
    sourceKind: 'codex-thread',
    projectId: 'pinned',
    title: 'Pinned',
    text: '',
    revision: 'v1',
    status: 'running',
    options: [],
  };
  const session = createSession(
    {
      listSnapshot: async () => {
        const chats = inventorySnapshot(data, pinned, [], now);
        return { ...chats, projects: [...pinned, ...chats.projects], items: [thread, ...chats.items] };
      },
    },
    {},
  );
  const act = (type, fields = {}) => session.act({ type, ...fields, frameKey: session.frame().frameKey });
  await session.refresh();
  assert.equal(session.frame().activeChatsOnly, true);
  assert.equal(session.frame().activeChatCount, 2);
  assert.equal(session.frame().chatgptActivityUnavailable, true);
  assert.deepEqual(
    session.frame().rows.map((r) => r.name),
    ['PR reviews', 'Pinned', 'Other chats'],
  );
  await act('pad', { row: 2, column: 0 });
  const selected = session.frame().selectedId;
  data.chats[0].state = 'idle';
  await session.refresh();
  await session.refresh();
  assert.equal(session.frame().selectedId, selected);
  assert.ok(session.frame().cells.some((c) => c.id === selected));
  assert.equal(session.frame().activeChatCount, 1);
  await act('pad', { row: 1, column: 0 });
  assert.deepEqual(
    session.frame().rows.map((r) => r.name),
    ['PR reviews', 'Pinned'],
  );
  const previous = { type: 'toggleChatView', frameKey: session.frame().frameKey };
  await session.act(previous);
  assert.equal(session.frame().activeChatsOnly, false);
  await session.act(previous);
  assert.equal(session.frame().activeChatsOnly, false);
  await act('pad', { row: 2, column: 0 });
  assert.equal(session.frame().selectedId, selected);
  await act('toggleChatView');
  assert.equal(session.frame().selectedId, null);
  assert.equal(session.frame().activeChatsOnly, true);
  await act('project', { row: 0 });
  await session.act(previous);
  assert.equal(session.frame().activeChatsOnly, true);
});

for (const filter of ['toggleChatView', 'attention']) {
  test(`hiding an idle-only focused group with ${filter} returns to the project matrix`, async () => {
    const data = inventory([chat(1)]);
    const session = createSession(
      {
        listSnapshot: async () => {
          const snapshot = inventorySnapshot(data, [], [], now);
          return { ...snapshot, projects: [{ id: 'main', name: 'Pull requests' }, ...snapshot.projects] };
        },
      },
      {},
    );
    const act = (type, fields = {}) => session.act({ type, ...fields, frameKey: session.frame().frameKey });
    await session.refresh();
    assert.equal(session.frame().selectedId, null);
    await act('toggleChatView');
    await act('project', { row: 1 });
    assert.equal(session.frame().rows[0].name, 'Other chats');
    await act(filter);
    assert.equal(session.frame().focusedProjectId, null);
    assert.deepEqual(
      session.frame().rows.map((r) => r.name),
      ['Pull requests'],
    );
  });
}

test('a view toggle preserves an enrolled thread draft and the original physical Record release', async () => {
  const id = uuid(0);
  const item = {
    id: `codex:${id}`,
    threadId: id,
    projectId: 'p',
    sourceKind: 'codex-thread',
    sourceUrl: `codex://threads/${id}`,
    threadDestination: 'Enrolled',
    revision: '1',
    title: 'Chat',
    text: '',
    options: [],
    status: 'idle',
  };
  const commands = [];
  const session = createSession({ list: async () => [item] }, { macControl: (c) => commands.push(c) });
  await session.refresh();
  const frameKey = session.frame().frameKey;
  await session.act({ type: 'record', pressed: true, frameKey }, true);
  session.updateDraft({ ...commands[0].record, text: 'Keep this draft' });
  const nonce = session.frame().draft.nonce;
  await session.act({ type: 'toggleChatView', frameKey: session.frame().frameKey }, true);
  assert.equal(session.frame().draft.nonce, nonce);
  await session.act({ type: 'record', pressed: false, frameKey }, true);
  assert.deepEqual(commands[1].record, { ...commands[0].record, pressed: false });
});

test('external metadata keeps provider identity and enables only verified Claude destinations', async () => {
  const project = { id: 'native', name: 'Workshop' };
  const workstream = { id: 'tasks', name: 'Fixtures' };
  const url = `https://claude.ai/chat/${uuid(4)}`;
  const input = inventory([
    chat(4, {
      source: 'claude-desktop',
      url,
      nativeProject: project,
      nativeWorkstream: workstream,
      state: 'working',
    }),
    chat(4, { source: 'claude-code', url, nativeProject: project, state: 'attention' }),
    chat(4, { source: 'grok-bot', id: 'feed-47', url, nativeProject: project, state: 'stale' }),
    chat(5, { source: 'claude-desktop', url, state: 'idle' }),
    chat(6, { source: 'claude-desktop', url: `https://claude.ai/chat/${uuid(6)}?redirect=other` }),
  ]);
  input.observedAt = new Date().toISOString();
  const board = { id: scope.projectId, name: 'Board' };
  const store = {
    load: async () => ({ projects: [], threads: [] }),
    loadExternalInventory: async () => input,
  };
  const source = createPortfolio(scope, {
    store,
    createProject: () => ({ listSnapshot: async () => ({ projects: [board], items: [] }) }),
  });
  const snapshot = await source.listSnapshot();
  assert.equal(snapshot.chatgptActivityUnavailable, true);
  assert.equal(snapshot.items.length, 5);
  assert.deepEqual(
    snapshot.items.map((x) => x.sourceUrl),
    [url, undefined, undefined, undefined, undefined],
  );
  assert.deepEqual(
    snapshot.items.map((x) => x.status),
    ['running', 'blocked', 'stale', 'idle', 'idle'],
  );
  assert.equal(new Set(snapshot.items.map((x) => x.id)).size, 5);
  assert.equal(snapshot.items[0].projectName, 'Workshop · Fixtures');
  assert.equal(snapshot.items[1].projectId, snapshot.items[2].projectId);
  const session = createSession(source, { macControl() {} });
  await session.refresh();
  assert.equal(session.frame().activeChatCount, 2);
  for (const item of session.frame().items) {
    assert.equal(item.canFocus, item.id === snapshot.items[0].id);
    assert.equal(item.canCloseTab, item.canFocus);
    assert.equal(item.canDraft, false);
  }
  assert.throws(() => source.dispatchDraft({ item: snapshot.items[0] }));
  input.observedAt = time;
  await session.refresh();
  assert.equal(session.frame().activeChatCount, 0);
  input.chats = [chat(1)];
  assert.deepEqual((await source.listSnapshot()).projects, [board]);
});

test('external feed is independently scoped and private', {
  skip: !process.getuid && 'POSIX registry',
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gridlith-external-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'external-chats.json');
  await writeFile(file, JSON.stringify(inventory([])), { mode: 0o600 });
  assert.equal(await loadChatInventory(scope, dir), null);
  assert.equal((await loadExternalInventory(scope, dir)).version, 1);
  await assert.rejects(loadExternalInventory({ ...scope, userId: 'another' }, dir));
  await chmod(file, 0o644);
  await assert.rejects(loadExternalInventory(scope, dir));
});

test('Cowork focus requires its exact case-sensitive canonical source link', () => {
  const chatId = 'cse_AbC19';
  const sourceUrl = `https://claude.ai/cowork/${chatId}`;
  const item = { chatId, id: `claude-desktop:${chatId}`, inventorySource: 'claude-desktop', sourceUrl };
  assert.equal(inventoryChatUrl(item), sourceUrl);
  for (const invalid of [
    sourceUrl.toLowerCase(),
    `${sourceUrl}/`,
    `${sourceUrl}#other`,
    sourceUrl.replace('cowork', 'chat'),
    sourceUrl.replace('.ai', '.ai.example'),
  ])
    assert.equal(inventoryChatUrl({ ...item, sourceUrl: invalid }), undefined);
});

test('enrolled chat re-arms unread on a new attention episode with identical text', async () => {
  const viewed = new Set(),
    cleared = [];
  let status = 'blocked';
  const src = {
    list: async () => [
      {
        id: 'example',
        projectId: 'p',
        sourceKind: 'codex-thread',
        title: 'Chat',
        text: 'Same request',
        revision: 'same',
        status,
        needsAttention: status === 'blocked',
        options: [],
      },
    ],
  };
  const session = createSession(src, { viewed, onAttentionCleared: (key) => cleared.push(key) });
  await session.refresh();
  assert.equal(session.frame().cells[0].unread, true);
  await session.act({ type: 'pad', row: 0, column: 0, frameKey: session.frame().frameKey });
  assert.equal(session.frame().cells[0].unread, false);
  for (const state of ['stale', 'blocked']) {
    status = state;
    await session.refresh();
    assert.equal(session.frame().cells[0].unread, false);
  }
  status = 'running';
  await session.refresh();
  assert.equal(cleared.length, 1);
  status = 'blocked';
  await session.refresh();
  assert.equal(session.frame().cells[0].unread, true);
});

test('the idle-only Active view offers All chats immediately and reflects a filter toggle', async () => {
  const item = {
    id: 'idle',
    projectId: 'p',
    sourceKind: 'chat-inventory',
    title: 'Chat',
    text: '',
    revision: '1',
    status: 'idle',
    options: [],
  };
  const session = createSession({ list: async () => [item] }, {});
  await session.refresh();
  assert.equal(session.frame().cells.length, 0);
  assert.match(session.frame().notice, /Switch to All chats/);
  await session.act({ type: 'toggleChatView', frameKey: session.frame().frameKey });
  assert.equal(session.frame().cells.length, 1);
  assert.match(session.frame().notice, /Choose a pad/);
  await session.act({ type: 'attention', frameKey: session.frame().frameKey });
  assert.match(session.frame().notice, /No tasks match/);
});

test('a live imported chat re-arms after a confirmed idle observation on the same collector timestamp', async () => {
  const persisted = new Set();
  const data = inventory([chat(1, { state: 'idle' })]);
  const enrolled = inventorySnapshot(data, [], [], now).items;
  let state = 'attention';
  const observe = async () => new Map([[uuid(1), { state, observedAt: now }]]);
  const open = () =>
    createSession(
      { list: () => applyCodexActivity(enrolled, observe, () => now) },
      {
        viewed: new Set(persisted),
        onViewed: (key) => persisted.add(key),
        onAttentionCleared: (key) => persisted.delete(key),
      },
    );
  let session = open();
  await session.refresh();
  await session.act({ type: 'pad', row: 0, column: 0, frameKey: session.frame().frameKey });
  assert.equal(session.frame().cells[0].unread, false);
  session = open();
  await session.refresh();
  assert.equal(session.frame().cells[0].unread, false);
  state = 'idle';
  await session.refresh();
  assert.equal(persisted.size, 0);
  state = 'attention';
  await session.refresh();
  assert.equal(session.frame().cells[0].unread, true);
});

test('only a registered owner seeds loaded idle conversations and stale open work survives until a complete observation', async () => {
  const owner = uuid(0),
    id = uuid(51);
  let clock = now,
    calls = 0,
    registered = false,
    observed = [chat(51, { open: true, nativeProject: { id: 'native', name: 'Native' } })];
  const raw = {
    ...inventory([chat(1), chat(2, { state: 'working', source: 'chatgpt' })]),
    syncThreadId: owner,
  };
  const source = createPortfolio(scope, {
    store: {
      load: async () => ({
        projects: [],
        threads: registered ? [{ threadId: owner, title: 'Enrolled' }] : [],
      }),
      loadInventory: async () => raw,
    },
    createProject: () => ({
      listSnapshot: async () => ({ projects: [{ id: 'board', name: 'Board' }], items: [] }),
    }),
    createThread: () => ({
      listSnapshot: async () => ({
        projects: [{ id: `codex-project:${owner}`, name: 'Enrolled' }],
        items: [],
      }),
    }),
    readOpenCodex: async () => {
      calls++;
      return observed && { observedAt: new Date(clock).toISOString(), chats: observed };
    },
    now: () => clock,
  });
  const session = createSession(source, {});
  const loaded = () => session.frame().cells.find((c) => c.id === `codex:${id}`);
  await session.refresh();
  assert.equal(calls, 0);
  assert.equal(loaded(), undefined);
  registered = true;
  await session.refresh();
  assert.equal(calls, 1);
  assert.equal(loaded().status, 'idle');
  assert.equal(session.frame().sourceObservations.codex.status, 'available');
  await session.refresh();
  assert.equal(calls, 1);
  clock += 15000;
  observed = null;
  await session.refresh();
  assert.equal(loaded().status, 'stale');
  assert.equal(session.frame().sourceObservations.codex.status, 'stale');
  assert.ok(session.frame().lastRefreshAt);
  observed = [];
  await session.refresh({ force: true });
  assert.equal(loaded(), undefined);
  assert.equal(calls, 3);
  assert.ok(session.frame().cells.some((c) => c.id === `chatgpt:${uuid(2)}`));
});

test('old confirmed work is visible without live animation and per-source freshness survives republishing', async () => {
  const raw = inventory([
    chat(7, { source: 'claude-code', state: 'working' }),
    chat(8, { source: 'grok-bot', state: 'idle' }),
    chat(9, { source: 'claude-desktop', state: 'idle', open: true }),
  ]);
  raw.sourceObservedAt = { 'claude-code': new Date(now - 3600000).toISOString() };
  const snapshot = externalInventorySnapshot(raw, [], now);
  const session = createSession({ listSnapshot: async () => snapshot }, {});
  await session.refresh();
  assert.equal(session.frame().activeChatCount, 0);
  assert.deepEqual(
    session
      .frame()
      .cells.map((c) => c.status)
      .sort(),
    ['idle', 'stale'],
  );
  assert.equal(session.frame().sourceObservations['claude-code'].status, 'stale');
  assert.equal(session.frame().sourceObservations['grok-bot'].status, 'available');
});

test('freshness expiry preserves selected chat across wake until an explicit closure', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  let rows = [chat(1), chat(2)].map((c) => ({ ...c, source: 'claude-code', state: 'working', open: true }));
  const session = createSession(
    {
      listSnapshot: async () =>
        externalInventorySnapshot(
          { ...inventory(rows), observedAt: new Date(Date.now()).toISOString() },
          [],
          Date.now(),
        ),
    },
    {},
  );
  await session.refresh();
  const second = session.frame().cells[1];
  await session.act({
    type: 'pad',
    row: second.row,
    column: second.column,
    frameKey: session.frame().frameKey,
  });
  assert.equal(session.frame().selectedId, second.id);
  t.mock.timers.tick(30001);
  assert.equal(session.frame().selectedId, second.id);
  assert.equal(session.frame().cells.find((c) => c.id === second.id).status, 'stale');
  await session.refresh();
  assert.equal(session.frame().selectedId, second.id);
  rows = rows.map((c) => (c.id === rows[1].id ? { ...c, open: false, state: 'stale' } : c));
  await session.refresh();
  await session.refresh();
  assert.equal(session.frame().selectedId, null);
  assert.ok(!session.frame().cells.some((c) => c.id === second.id));
});
