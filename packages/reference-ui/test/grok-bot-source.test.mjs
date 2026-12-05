// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../../scripts/chat-sources/grok-bot.py', import.meta.url));
function keyFile(key) {
  // Encode a synthetic store key as unpadded RFC 4648 Base32.
  const bits = [...Buffer.from(key)].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  return `${bits
    .match(/.{1,5}/g)
    .map((b) => 'abcdefghijklmnopqrstuvwxyz234567'[Number.parseInt(b.padEnd(5, '0'), 2)])
    .join('')}.blob`;
}
test('only active-account visible bot metadata is imported, each in its own project', {
  skip: process.platform === 'win32' && 'local macOS roster requires POSIX permissions',
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'synthetic-bot-roster-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scopeFile = join(root, 'portfolio.json');
  const scope = {
    origin: 'http://127.0.0.1:12345',
    companyId: 'fixture',
    projectId: 'reviews',
    userId: 'tester',
  };
  await writeFile(scopeFile, JSON.stringify({ scope }));
  const active = 'fixture|one';
  const slot = join(root, keyFile('sand.client.slice.client-meta.account-slot'));
  const roster = (id) =>
    join(root, keyFile(`sand.client.slice.account.${encodeURIComponent(id)}.roster.last-roster`));
  const row = (id) => ({
    id,
    name: id,
    lastActivityAt: Date.now(),
    isHiddenFromSidebar: false,
    isRemovedFromSidebar: false,
    lastEntry: { text: 'private transcript fixture' },
    hasUnread: true,
    path: 'https://example.invalid/private',
    viewerSessionId: 'private identifier',
  });
  const fixture = {
    schemaVersion: 4,
    value: {
      rows: [
        { ...row('first'), awaitingUserResponse: null },
        { ...row('second'), awaitingUserResponse: true },
        { ...row('hidden'), isHiddenFromSidebar: true },
        { ...row('removed'), isRemovedFromSidebar: true },
        { ...row('incomplete'), isHiddenFromSidebar: null },
      ],
    },
  };
  await writeFile(slot, JSON.stringify({ schemaVersion: 1, value: active }));
  await writeFile(roster(active), JSON.stringify(fixture));
  await writeFile(
    roster('other'),
    JSON.stringify({ schemaVersion: 4, value: { rows: [row('private bot')] } }),
  );
  const run = () =>
    spawnSync('python3', [script, '--store', root, '--scope-file', scopeFile, '--output-dir', root], {
      encoding: 'utf8',
    });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const fragments = async () => (await readdir(root)).filter((n) => n.startsWith('gridlith-grok-bot-'));
  const [name] = await fragments();
  assert.equal((await stat(join(root, name))).mode & 0o777, 0o600);
  const raw = await readFile(join(root, name), 'utf8');
  assert.doesNotMatch(raw, /private|transcript|viewerSessionId|awaitingUserResponse/);
  const imported = JSON.parse(raw);
  assert.deepEqual(imported.scope, scope);
  assert.deepEqual(
    imported.chats.map((c) => [c.id, c.state, c.nativeProject.name]),
    [
      ['first', 'stale', 'first'],
      ['second', 'attention', 'second'],
    ],
  );
  assert.ok(imported.chats.every((c) => !('url' in c) && c.source === 'grok-bot'));
  assert.notEqual(imported.chats[0].nativeProject.id, imported.chats[1].nativeProject.id);
  assert.equal(imported.chats[0].open, false);
  assert.equal(imported.chats[1].open, true);
  await writeFile(roster(active), JSON.stringify({ ...fixture, schemaVersion: 5 }));
  assert.notEqual(run().status, 0);
  assert.deepEqual(await fragments(), [name]);
});
