// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPortfolio, portfolioStore } from '../review/portfolio.mjs';
import { createSession } from '../review/session.mjs';

const codex = '11111111-2222-4333-8444-555555555555';
const claude = '11111111-2222-4333-8444-666666666666';
const other = '11111111-2222-4333-8444-777777777777';
const scope = {
  origin: 'http://127.0.0.1:3100',
  companyId: 'test-company',
  projectId: 'reviews',
  userId: 'viewer',
};
const pilot = {
  version: 1,
  projectId: 'shared',
  title: 'Shared project',
  codex: { threadId: codex },
  claude: { sessionId: claude, cwd: '/example/project', title: 'Claude session' },
};
test('pilot enrollment is private, project and viewer scoped, and validates the exact native identifiers', {
  skip: !process.getuid,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gridlith-pilot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = portfolioStore(scope, dir);
  const digest = createHash('sha256')
    .update(JSON.stringify(Object.values(scope)))
    .digest('hex');
  const path = join(dir, `shared-pilot-${digest}.json`);
  await writeFile(path, JSON.stringify(pilot), { mode: 0o600 });
  const enrollment = await store.loadPilot();
  assert.equal(enrollment.projectId, pilot.projectId);
  assert.deepEqual(enrollment.claude, pilot.claude);
  await assert.rejects(portfolioStore({ ...scope, userId: 'another' }, dir).loadPilot(), { code: 'ENOENT' });
  await chmod(path, 0o644);
  await assert.rejects(store.loadPilot(), /Invalid/);
  await chmod(path, 0o600);
  await writeFile(path, JSON.stringify({ ...pilot, claude: { ...pilot.claude, cwd: 'relative' } }));
  await assert.rejects(store.loadPilot(), /Invalid/);
  await unlink(path);
  const otherPath = join(dir, 'other');
  await writeFile(otherPath, JSON.stringify(pilot), { mode: 0o600 });
  await symlink(otherPath, path);
  await assert.rejects(store.loadPilot());
});

test('one project row preserves exact native routing and keeps lookalikes read-only', async () => {
  let enrollment = pilot,
    claudeState = 'stale',
    signal;
  const routes = [],
    signals = new Map();
  const deliveries = [],
    receipts = new Map(),
    padTexts = new Map();
  const stamp = new Date().toISOString();
  const chat = (source, id) => ({
    source,
    id,
    title: pilot.title,
    updatedAt: stamp,
    state: 'idle',
    open: true,
  });
  const inventory = (chats) => ({ observedAt: stamp, bindings: [], chats });
  function native(kind, uuid) {
    const isClaude = kind === 'claude';
    const nativeKind = isClaude ? 'claude-code' : 'codex';
    const id = `${nativeKind}:${uuid}`,
      projectId = `${kind}-project:${uuid}`;
    const url = isClaude ? `claude-code://sessions/${uuid}` : `codex://threads/${uuid}`;
    return {
      async listSnapshot() {
        return {
          projects: [{ id: projectId, name: kind }],
          items: [
            {
              id,
              projectId,
              threadId: uuid,
              chatId: uuid,
              sourceKind: `${kind}-thread`,
              sourceUrl: isClaude ? undefined : url,
              draftUrl: !isClaude || claudeState === 'idle' ? url : undefined,
              title: kind,
              text: padTexts.get(id) || 'Current question',
              options: [],
              status: isClaude ? claudeState : 'running',
              revision: 'one',
              threadDestination: `${kind} session ${uuid}`,
              deliveryReceipt: receipts.get(id),
            },
          ],
        };
      },
      async dispatchDraft({ item, text, requestId, mode }) {
        assert.equal(mode, 'thread');
        assert.equal(item.id, id);
        deliveries.push([id, text]);
        receipts.set(id, { requestId, status: isClaude ? 'queued' : 'accepted' });
        if (isClaude) {
          claudeState = 'running';
          await signal();
        }
        return { status: 'queued' };
      },
    };
  }
  const portfolio = createPortfolio(scope, {
    store: {
      load: async () => ({ threads: [{ threadId: codex, title: 'Codex session' }], projects: [] }),
      loadPilot: async () => enrollment,
      loadInventory: async () => inventory([chat('codex', codex)]),
      loadExternalInventory: async () => inventory([chat('claude-code', claude), chat('claude-code', other)]),
    },
    createProject: () => ({
      listSnapshot: async () => ({ projects: [{ id: scope.projectId, name: 'PR Reviews' }], items: [] }),
    }),
    authoredPrSource: {
      listSnapshot: async () => ({ projects: [{ id: 'github:authored', name: 'My PRs' }], items: [] }),
    },
    createConcordRoute(opts) {
      routes.push(opts);
      return opts;
    },
    createThread: ({ threadId }, { concordRoute, onStatusChange }) => {
      if (concordRoute) {
        assert.equal(concordRoute.sessionId, threadId);
        signals.set(threadId, onStatusChange);
      }
      return native('codex', threadId);
    },
    createClaudeSession: ({ sessionId }, { onStatusChange, concordRoute }) => {
      assert.equal(concordRoute.sessionId, sessionId);
      signals.set(sessionId, onStatusChange);
      signal = onStatusChange;
      return native('claude', sessionId);
    },
    onThreadChange: (item) => session.updateThread(item),
  });
  const commands = [];
  const session = createSession(portfolio, {
    dispatchDraft: portfolio.dispatchDraft,
    macControl: (cmd) => commands.push(cmd),
  });
  await session.refresh();
  const act = (type, properties = {}, physical = false) =>
    session.act({ type, ...properties, frameKey: session.frame().frameKey }, physical);
  const frame = session.frame();
  assert.deepEqual(
    frame.rows.map((r) => r.name),
    ['PR Reviews', 'My PRs', pilot.title, 'Other chats'],
  );
  assert.deepEqual(
    frame.cells.filter((c) => c.row === 2).map((c) => c.id),
    [`codex:${codex}`, `claude-code:${claude}`],
  );
  assert.equal(frame.items.find((i) => i.id === `claude-code:${claude}`).status, 'stale');
  assert.equal(frame.items.find((i) => i.id === `claude-code:${other}`).canDraft, false);
  assert.equal(frame.items.find((i) => i.id === `claude-code:${claude}`).canDraft, false);
  claudeState = 'idle';
  await signal();
  for (const [column, id] of [
    [0, `codex:${codex}`],
    [1, `claude-code:${claude}`],
  ]) {
    await act('pad', { row: 2, column });
    const selected = session.frame().items.find((i) => i.id === id);
    assert.equal(selected.canRecord, true);
    assert.equal(selected.canFocus, column === 0);
    if (column === 1) {
      await act('record', { pressed: true }, true);
      const cmd = commands.at(-1).record;
      assert.equal(cmd.url, `claude-code://sessions/${claude}`);
      session.updateDraft({ ...cmd, text: 'original' });
      await act('record', { pressed: false }, true);
    }
    await act('draftEdit', { text: ` exact ${column}\n` });
    const draft = session.frame().draft;
    assert.equal(draft.mode, 'thread');
    assert.equal(draft.destination, `${column ? 'claude' : 'codex'} session ${column ? claude : codex}`);
    assert.equal(deliveries.length, column);
    await act('draftConfirm', { nonce: draft.nonce });
    assert.equal(session.frame().draft.status, 'queued');
    if (column === 1) {
      const current = session.frame().items.find((i) => i.id === id);
      assert.equal(current.status, 'running');
      assert.equal(current.canRecord, false);
      assert.equal(current.deliveryStatus, 'Queued for thread');
      await session.refresh();
      assert.equal(session.frame().draft.status, 'queued');
      claudeState = 'idle';
      receipts.set(id, { requestId: draft.nonce, status: 'accepted' });
      await signal();
      assert.equal(session.frame().draft.status, 'sent');
    } else await session.refresh();
    assert.equal(session.frame().items.find((i) => i.id === id).deliveryStatus, 'Delivered to thread');
    const notify = signals.get(column ? claude : codex);
    receipts.set(id, { requestId: 'stale-receipt', status: 'replied', replyText: 'Earlier answer' });
    await notify();
    assert.ok(session.frame().draft);
    const displayed = column ? 'A verified later turn' : 'Exact new answer';
    padTexts.set(id, displayed);
    receipts.set(id, { requestId: draft.nonce, status: 'replied', replyText: 'Exact new answer' });
    await notify();
    assert.equal(session.frame().selectedId, id);
    assert.equal(session.frame().draft, undefined);
    const answered = session.frame().items.find((i) => i.id === id);
    assert.equal(answered.text, displayed);
    assert.equal(answered.deliveryStatus, 'Thread replied');
  }
  assert.deepEqual(
    routes.map(({ kind, sessionId, scope: key }) => [kind, sessionId, JSON.parse(key)]),
    [
      ['codex', codex, [...Object.values(scope), pilot.projectId]],
      ['claude', claude, [...Object.values(scope), pilot.projectId]],
    ],
  );
  assert.deepEqual(deliveries, [
    [`codex:${codex}`, ' exact 0\n'],
    [`claude-code:${claude}`, ' exact 1\n'],
  ]);
  await act('draftEdit', { text: 'cancelled by enrollment change' });
  const nonce = session.frame().draft.nonce;
  enrollment = { ...pilot, codex: { threadId: other } };
  await act('draftConfirm', { nonce });
  assert.equal(deliveries.length, 2);
  assert.ok(!session.frame().rows.some((r) => r.id === 'shared-project:shared'));
});

test('a slower session notification cannot restore text superseded by a refresh', async () => {
  let text = 'initial',
    delayed,
    started,
    notify;
  const gate = new Promise((resolve) => {
    started = resolve;
  });
  const id = `claude-code:${claude}`;
  function snapshot() {
    const projectId = `claude-project:${claude}`;
    return {
      projects: [{ id: projectId, name: 'Session' }],
      items: [{ id, projectId, sourceKind: 'claude-thread', threadId: claude, text }],
      completedIds: [],
    };
  }
  const updates = [];
  const portfolio = createPortfolio(scope, {
    store: {
      load: async () => ({ projects: [], threads: [{ threadId: codex, title: 'Codex' }] }),
      loadPilot: async () => pilot,
    },
    createProject: () => ({ listSnapshot: async () => ({ projects: [], items: [] }) }),
    createThread: () => ({ listSnapshot: async () => ({ projects: [], items: [] }) }),
    createClaudeSession: (_, options) => {
      notify = options.onStatusChange;
      return {
        async listSnapshot() {
          const value = snapshot();
          if (text === 'slow') {
            started();
            await new Promise((resolve) => {
              delayed = resolve;
            });
          }
          return value;
        },
      };
    },
    onThreadChange: (item) => updates.push(item.text),
  });
  await portfolio.listSnapshot();
  text = 'slow';
  const notification = notify();
  await gate;
  text = 'newest';
  assert.equal((await portfolio.listSnapshot()).items.find((item) => item.id === id).text, 'newest');
  delayed();
  await notification;
  assert.deepEqual(updates, ['newest']);
});

test('shared Codex pad uses catalog activity only when the latest native status is stale', async () => {
  const id = `codex:${codex}`,
    projectId = `codex-project:${codex}`;
  const timestamp = new Date().toISOString();
  let status = 'stale',
    text = 'Initial native turn',
    notify,
    duringRead;
  const empty = { projects: [], items: [] };
  const portfolio = createPortfolio(scope, {
    store: {
      load: async () => ({ projects: [], threads: [{ threadId: codex, title: 'Pilot' }] }),
      loadPilot: async () => pilot,
      loadInventory: async () => ({
        observedAt: timestamp,
        bindings: [],
        chats: [
          {
            source: 'codex',
            id: codex,
            title: 'Pilot',
            state: 'attention',
            priority: 'high',
            updatedAt: timestamp,
          },
        ],
      }),
      loadExternalInventory: async () => {
        await duringRead?.();
      },
    },
    createProject: () => ({ listSnapshot: async () => empty }),
    createClaudeSession: () => ({ listSnapshot: async () => empty }),
    createThread: (_, options) => {
      notify = options.onStatusChange;
      return {
        listSnapshot: async () => ({
          projects: [{ id: projectId, name: 'Codex' }],
          items: [
            {
              id,
              projectId,
              threadId: codex,
              sourceKind: 'codex-thread',
              text,
              status,
              priority: 'regular',
              needsAttention: false,
            },
          ],
        }),
      };
    },
  });
  async function selected() {
    return (await portfolio.listSnapshot()).items.find((item) => item.id === id);
  }
  const fallback = await selected();
  assert.equal(fallback.projectId, 'shared-project:shared');
  assert.equal(fallback.status, 'blocked');
  assert.equal(fallback.priority, 'high');
  assert.equal(fallback.needsAttention, true);
  duringRead = async () => {
    text = 'Updated native turn';
    status = 'running';
    await notify();
  };
  const current = await selected();
  assert.equal(current.text, 'Updated native turn');
  assert.equal(current.status, 'running');
  assert.equal(current.needsAttention, false);
});
