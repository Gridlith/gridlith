// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const collector = fileURLToPath(new URL('../../../scripts/chat-sources/claude-code.py', import.meta.url));

test('private Claude Code import filters sidechains, validates process identity and exports only metadata', {
  skip: process.platform === 'win32' && 'requires POSIX process and file permissions',
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gridlith-claude-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'projects', 'synthetic-project');
  const sessions = join(root, 'sessions');
  const output = join(root, 'out');
  for (const dir of [directory, sessions, output]) await mkdir(dir, { recursive: true });
  const scope = {
    origin: 'http://127.0.0.1:12345',
    companyId: 'company',
    projectId: 'project',
    userId: 'user',
  };
  await writeFile(join(root, 'scope.json'), JSON.stringify({ ...scope, unrelated: 'private fixture text' }));
  const uuid = (n) => `10000000-0000-4000-a000-${String(n).padStart(12, '0')}`;
  async function history(n, { side = false, old = false, folder = directory } = {}) {
    const lines = [
      { type: 'ai-title', sessionId: uuid(n), aiTitle: 'Derived label' },
      {
        type: 'user',
        sessionId: uuid(n),
        cwd: '/work/synthetic-project',
        isSidechain: side,
        message: { content: 'private fixture text', customTitle: 'private fixture text' },
      },
      { type: 'custom-title', sessionId: uuid(n), customTitle: 'Declared label' },
    ];
    const file = join(folder, `${uuid(n)}.jsonl`);
    await writeFile(file, lines.map((r) => JSON.stringify(r)).join('\n'));
    if (old) await utimes(file, 1, 1);
  }
  await history(1);
  await history(2, { side: true });
  await history(3, { old: true });
  const nested = join(directory, 'subagents');
  await mkdir(nested);
  await history(4, { folder: nested });
  const start = execFileSync('ps', ['-p', String(process.pid), '-o', 'lstart='], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
  }).trim();
  for (const [n, started, status] of [
    [3, start, 'idle'],
    [6, start, 'waiting'],
    [5, 'previous process', 'waiting'],
  ]) {
    const record = {
      pid: process.pid,
      procStart: started,
      kind: 'interactive',
      sessionId: uuid(n),
      cwd: '/work/synthetic-project',
      updatedAt: Date.now(),
      status,
      name: 'Live label',
    };
    await writeFile(join(sessions, `${n}.json`), JSON.stringify(record));
  }
  // An existing output cannot be replaced by a new import.
  await writeFile(join(output, 'existing'), 'untouched');
  await chmod(join(output, 'existing'), 0o400);
  execFileSync('python3', [
    collector,
    '--scope-file',
    join(root, 'scope.json'),
    '--claude-dir',
    root,
    '--output-dir',
    output,
  ]);
  const [name] = (await readdir(output)).filter((f) => f.endsWith('.json'));
  const path = join(output, name);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const raw = await readFile(path, 'utf8');
  assert.doesNotMatch(raw, /private fixture text|\/work\/|procStart/);
  const fragment = JSON.parse(raw);
  assert.deepEqual(fragment.scope, scope);
  assert.deepEqual(fragment.chats.map((c) => c.id).sort(), [uuid(1), uuid(3), uuid(6)]);
  const archived = fragment.chats.find((c) => c.id === uuid(1));
  assert.equal(archived.state, 'stale');
  assert.equal(archived.title, 'Declared label');
  const live = fragment.chats.find((c) => c.id === uuid(3));
  assert.equal(live.state, 'idle');
  assert.equal(fragment.chats.find((c) => c.id === uuid(6)).state, 'attention');
  assert.equal(live.title, 'Live label');
  assert.deepEqual(live.nativeProject, archived.nativeProject);
  assert.equal(live.nativeProject.name, 'synthetic-project');
  assert.ok(fragment.chats.every((c) => c.source === 'claude-code' && !('url' in c)));
});
