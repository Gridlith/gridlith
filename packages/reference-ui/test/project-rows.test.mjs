// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPortfolio, portfolioStore } from '../review/portfolio.mjs';

const scope = {
  origin: 'http://127.0.0.1:3100',
  companyId: 'c',
  projectId: 'main',
  userId: 'viewer',
  docsUrl: 'https://DOCS.example.test:443/d/abc',
};
const chat = 'aaaa1111-1111-4111-8111-111111111111';
test('project registrations are isolated by viewer and preserve the local chat allowlist', {
  skip: !process.getuid && 'native POSIX registry',
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gridlith-rows-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = portfolioStore(scope, dir);
  await writeFile(
    join(dir, 'portfolio.json'),
    JSON.stringify({ ...scope, projects: [], threads: [{ threadId: chat, title: 'Project chat' }] }),
    { mode: 0o600 },
  );
  await Promise.all([store.add('research', 'https://docs.example.test/d/abc'), store.add('release')]);
  const result = await store.load();
  assert.deepEqual(result.projects.map((p) => p.projectId).sort(), ['release', 'research']);
  assert.deepEqual(
    result.threads.map((p) => p.threadId),
    [chat],
  );
  await assert.rejects(store.add('../elsewhere'));
  await assert.rejects(store.add('research', 'https://docs.example.test/d/unregistered'));
  const other = await portfolioStore({ ...scope, userId: 'other' }, dir).load();
  assert.equal(other.projects.length + other.threads.length, 0);
});
test('a separate source failure preserves the live PR and thread rows and dispatches to the selected owner', async () => {
  let unavailable = false;
  const deliveries = [];
  function source(id) {
    return {
      async listSnapshot() {
        if (id === 'other' && unavailable) throw Error();
        return {
          projects: [{ id, name: id }],
          items: [{ id: `task-${id}`, projectId: id }],
          completedIds: [],
        };
      },
      dispatchDraft(intent) {
        deliveries.push([id, intent.text]);
      },
      listProjects() {
        return [{ id: 'main', name: 'Main' }];
      },
    };
  }
  const portfolio = createPortfolio(scope, {
    store: {
      load: async () => ({
        projects: [{ projectId: 'other' }],
        threads: [{ threadId: chat, title: 'Chat' }],
      }),
    },
    createProject: (cfg) => source(cfg.projectId),
    createThread: (t) => source(`codex-project:${t.threadId}`),
  });
  const initial = await portfolio.listSnapshot();
  assert.equal(initial.items.length, 3);
  unavailable = true;
  const live = await portfolio.listSnapshot();
  assert.equal(live.items.length, 2);
  assert.match(live.projects[1].name, /unavailable/);
  await portfolio.dispatchDraft({ item: live.items[1], text: 'Confirmed' });
  assert.deepEqual(deliveries, [[`codex-project:${chat}`, 'Confirmed']]);
  await assert.rejects(portfolio.add('inaccessible'));
});

if (!process.getuid)
  test('the Windows viewer refuses a POSIX-only local registry', () =>
    assert.throws(() => portfolioStore(scope), /POSIX/));

test('an invalid registered thread cannot hide the authorized base project', async () => {
  const portfolio = createPortfolio(scope, {
    store: { load: async () => ({ projects: [], threads: [{ threadId: chat, title: 'invalid\ntitle' }] }) },
    createProject: () => ({
      listSnapshot: async () => ({
        projects: [{ id: 'main', name: 'Main' }],
        items: [{ id: 'one', projectId: 'main' }],
      }),
    }),
    createThread: () => {
      throw Error('Invalid title');
    },
  });
  const result = await portfolio.listSnapshot();
  assert.deepEqual(
    result.items.map((item) => item.id),
    ['one'],
  );
  assert.equal(result.projects[1].name, 'Chat · unavailable');
});
