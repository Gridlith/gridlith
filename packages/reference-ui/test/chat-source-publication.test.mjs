// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('publisher retains only supported source and nested binding metadata', {
  skip: process.platform === 'win32' && 'private POSIX inventory',
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gridlith-publish-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scope = { origin: 'https://example.invalid', companyId: 'co', projectId: 'p', userId: 'user' };
  const put = (file, data) => writeFile(join(dir, file), JSON.stringify(data), { mode: 0o600 });
  await put('portfolio.json', scope);
  const group = { id: 'g', name: 'Test group', preview: 'omit-me' };
  const when = new Date().toISOString(),
    id = 'cse_Example123';
  const url = `https://claude.ai/cowork/${id}`;
  const args = ['--directory', dir];
  for (const source of ['claude-desktop', 'grok-bot', 'claude-code']) {
    const chat = {
      source,
      id,
      title: 'Example',
      state: 'working',
      updatedAt: when,
      transcript: 'omit-me',
      nativeProject: group,
      nativeWorkstream: group,
      url: source === 'claude-desktop' ? url : 'file:///omit-me',
    };
    const binding = { source, id, project: group, workstream: group, privatePath: 'omit-me' };
    await put(source, { version: 1, scope, observedAt: when, chats: [chat], bindings: [binding] });
    args.push(`--${source}`, join(dir, source));
  }
  const script = fileURLToPath(new URL('../../../scripts/chat-sources/publish.py', import.meta.url));
  const result = spawnSync('python3', [script, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const raw = await readFile(join(dir, 'external-chats.json'), 'utf8');
  assert.equal(raw.includes('omit-me'), false);
  const snapshot = JSON.parse(raw);
  assert.deepEqual(
    snapshot.chats.filter((c) => c.url).map((c) => c.url),
    [url],
  );
  for (const binding of snapshot.bindings) assert.deepEqual(binding.project, { id: 'g', name: 'Test group' });
});
