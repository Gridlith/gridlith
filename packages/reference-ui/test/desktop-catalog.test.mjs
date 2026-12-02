// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { publish } from '../../../scripts/chat-inventory/import.mjs';
import { collectDesktopChats, desktopCatalog } from '../review/desktop-catalog.mjs';

const id = '12345678-abcd-1234-9876-123456789abc';
const scope = {
  origin: 'http://127.0.0.1:3100',
  companyId: 'company',
  projectId: 'project',
  userId: 'viewer',
};
async function listing(tool, args) {
  if (tool === 'list_projects') return { projects: [{ projectId: 'p', label: 'Planning' }] };
  assert.equal(tool, 'list_threads');
  assert.equal(args.archived, false);
  const item = {
    id,
    kind: args.source,
    status: 'active',
    projectId: 'p',
    title: 'A chat',
    summary: 'Excluded message',
    updatedAt: 1000,
  };
  if (args.source === 'codex' || args.cursor) return { threads: [], nextCursor: null };
  return { threads: [item], nextCursor: 'next' };
}
test('desktop catalog strips chat contents and fully pages each source', async () => {
  const result = await collectDesktopChats(listing);
  assert.equal(result.chats.length, 1);
  assert.deepEqual(result.chats[0], {
    id,
    source: 'chatgpt',
    state: 'working',
    title: 'A chat',
    nativeProject: { id: 'p', name: 'Planning' },
    updatedAt: new Date(1000000).toISOString(),
  });
  await assert.rejects(collectDesktopChats((name, args) => listing(name, { ...args, cursor: undefined })));
});
test('only an explicitly enrolled owner can refresh and an unavailable connector keeps cached chats', async () => {
  let count = 0;
  const store = desktopCatalog(async () => {
    count++;
    throw Error();
  });
  const snapshot = { syncThreadId: id, observedAt: new Date().toISOString(), chats: [] };
  assert.equal(store(snapshot, []), snapshot);
  assert.equal(count, 0);
  assert.equal(store(snapshot, [{ threadId: id }]), snapshot);
  assert.equal(count, 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store(snapshot, [{ threadId: id }]), snapshot);
  assert.equal(count, 1);
});
test('import preserves bindings, validates before replacement and rejects older observations', {
  skip: process.platform === 'win32',
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'grid-catalog-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = { ...scope, threads: [{ threadId: id }] },
    path = join(root, 'chat-inventory.json');
  await writeFile(join(root, 'portfolio.json'), JSON.stringify(config), { mode: 0o600 });
  const snapshot = { ...(await collectDesktopChats(listing)), scope, version: 1, syncThreadId: id };
  assert.equal(await publish(snapshot, root), 1);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const stored = JSON.parse(await readFile(path));
  assert.equal(stored.syncThreadId, id);
  stored.bindings = [{ source: 'chatgpt', id, project: { id: 'p', name: 'Planning' } }];
  await writeFile(path, JSON.stringify(stored));
  await publish(snapshot, root);
  assert.deepEqual(JSON.parse(await readFile(path)).bindings, stored.bindings);
  const before = await readFile(path);
  await assert.rejects(publish({ ...snapshot, chats: [{}] }, root));
  await assert.rejects(publish({ ...snapshot, scope: {} }, root));
  await assert.rejects(publish({ ...snapshot, observedAt: new Date(0).toISOString() }, root));
  assert.deepEqual(await readFile(path), before);
});

test('desktop polling retries after fifteen seconds and wake bypasses the interval', async () => {
  let clock = Date.parse('2026-02-01T00:00:00Z'),
    calls = 0,
    connected = true;
  const catalog = desktopCatalog(
    async () => {
      calls++;
      if (!connected) throw Error('unavailable');
      return {
        rpc: async (_method, { tool, arguments: args }) => ({ structuredContent: await listing(tool, args) }),
        close() {},
      };
    },
    () => clock,
  );
  const saved = {
    version: 1,
    scope,
    syncThreadId: id,
    observedAt: new Date(clock - 1000).toISOString(),
    bindings: [],
    chats: [],
  };
  const registrations = [{ threadId: id }];
  catalog(saved, registrations);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(catalog(saved, registrations).chats.length, 1);
  clock += 14999;
  catalog(saved, registrations);
  assert.equal(calls, 1);
  clock++;
  connected = false;
  catalog(saved, registrations);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.equal(catalog(saved, registrations).activityDisconnected, true);
  connected = true;
  catalog(saved, registrations, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 3);
  assert.equal(catalog(saved, registrations).activityDisconnected, false);
});
