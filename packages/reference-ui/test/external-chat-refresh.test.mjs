// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../../scripts/chat-sources/refresh.py', import.meta.url));

test('poll updates only enrolled sources and verified sessions, preserving evidence on failure', {
  skip: process.platform === 'win32' && 'macOS collector uses private POSIX files',
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gridlith-refresh-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scope = { origin: 'https://example.invalid', companyId: 'co', projectId: 'p', userId: 'tester' };
  const run = (requested = scope) =>
    execFileSync('python3', [script, '--directory', dir, '--scope-json', JSON.stringify(requested)], {
      env: { ...process.env, HOME: dir, PYTHONDONTWRITEBYTECODE: '1' },
    });
  const put = (name, data) => writeFile(join(dir, name), JSON.stringify(data), { mode: 0o600 });
  const file = join(dir, 'external-chats.json');
  const read = async () => JSON.parse(await readFile(file, 'utf8'));
  const id = '10000000-0000-4000-a000-000000000001';
  const otherId = '10000000-0000-4000-a000-000000000002';
  const before = new Date(Date.now() - 86400000).toISOString();
  const desktop = {
    source: 'claude-desktop',
    id,
    title: 'Desktop example',
    state: 'stale',
    updatedAt: before,
  };
  const known = {
    source: 'claude-code',
    id,
    title: 'Code example',
    state: 'working',
    open: true,
    updatedAt: before,
  };
  const bot = { source: 'grok-bot', id: 'fixture-bot', title: 'Bot', state: 'stale', updatedAt: before };
  const initial = { version: 1, scope, observedAt: before, chats: [desktop, known, bot], bindings: [] };
  await put('portfolio.json', scope);
  run();
  await assert.rejects(read(), { code: 'ENOENT' });
  await put('external-chats.json', initial);
  await mkdir(join(dir, '.claude', 'sessions'), { recursive: true });
  const registry = '.claude/sessions/live.json';
  const start = execFileSync('/bin/ps', ['-p', String(process.pid), '-o', 'lstart='], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
  }).trim();
  await put(registry, {
    sessionId: otherId,
    pid: process.pid,
    procStart: start,
    kind: 'interactive',
    status: 'idle',
    updatedAt: Date.now(),
  });
  run({ ...scope, userId: 'other' });
  assert.deepEqual(await read(), initial);
  run();
  const refreshed = await read();
  const newlyOpen = refreshed.chats.find((c) => c.id === otherId);
  assert.equal(newlyOpen.open, true);
  assert.equal(newlyOpen.state, 'idle');
  assert.equal(newlyOpen.title, 'Claude session 10000000');
  assert.equal(refreshed.chats.find((c) => c.source === 'claude-code' && c.id === id).open, undefined);
  assert.deepEqual(
    refreshed.chats.find((c) => c.source === 'claude-desktop'),
    desktop,
  );
  assert.deepEqual(
    refreshed.chats.find((c) => c.source === 'grok-bot'),
    bot,
  );
  assert.equal(refreshed.sourceObservedAt['claude-desktop'], before);
  assert.equal(refreshed.sourceObservedAt['grok-bot'], before);
  assert.ok(refreshed.sourceObservedAt['claude-code'] > before);
  await writeFile(join(dir, registry), '{');
  run();
  assert.deepEqual(await read(), refreshed);
});
