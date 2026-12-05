// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createClaudeSessionSource } from '../review/claude-session.mjs';
import { pilotCwd } from '../review/claude-session-cli.mjs';
import { createConcordRoute } from '../review/concord-route.mjs';

let runtime;
try {
  runtime = await import('@concord-ai/concord-mcp/dist/db/index.js');
} catch (error) {
  if (
    error.code !== 'ERR_MODULE_NOT_FOUND' ||
    !error.message.includes("Cannot find package '@concord-ai/concord-mcp'")
  )
    throw error;
}
const local = { skip: !runtime || !process.getuid ? 'requires the packaged POSIX Concord runtime' : false };
async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'gridlith-route-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = { kind: 'claude', sessionId: randomUUID(), scope: 'synthetic' };
  const route = () => createConcordRoute(config, { home });
  const intent = {
    requestId: randomUUID(),
    text: '  Exact wording.\n',
    destination: 'Pilot session',
    revision: 'synthetic revision',
  };
  const dir = join(
    home,
    'Library',
    'Application Support',
    'Gridlith',
    'concord',
    createHash('sha256').update(config.scope).digest('hex'),
    '.concord',
  );
  return { home, config, route, intent, dir };
}
test('requires a supported session enrollment and UUID before opening a store', () => {
  for (const [kind, id, scope] of [
    ['grok', randomUUID(), 'test'],
    ['codex', 'relative/path', 'test'],
    ['claude', randomUUID(), ''],
  ])
    assert.throws(() => createConcordRoute({ kind, sessionId: id, scope }), { code: 'DRAFT_NOT_SENT' });
});
test(
  'confirmed wording stays bound to its destination and revision; one claim and native reply survive reconnect',
  local,
  async (t) => {
    const { home, config, route, intent, dir } = await fixture(t);
    const a = route(),
      b = route();
    assert.equal((await a.submit(intent)).status, 'queued');
    assert.equal((await b.submit(intent)).receiptId, intent.requestId);
    for (const modification of [
      { text: 'different' },
      { destination: 'different' },
      { revision: 'different' },
      { requestId: randomUUID() },
    ])
      await assert.rejects(b.submit({ ...intent, ...modification }), { code: 'DRAFT_NOT_SENT' });
    const other = createConcordRoute({ ...config, sessionId: randomUUID() }, { home });
    assert.equal(await other.latest(), null);
    await assert.rejects(other.read(intent.requestId), { code: 'DRAFT_NOT_SENT' });
    assert.equal(await createConcordRoute({ ...config, scope: 'elsewhere' }, { home }).latest(), null);
    const claims = (await Promise.all([a.claim(), b.claim()])).filter(Boolean);
    assert.equal(claims.length, 1);
    assert.equal(claims[0].text, intent.text);
    await b.settle({ requestId: intent.requestId, status: 'unknown' });
    assert.equal(await a.claim(), null);
    const turnId = randomUUID();
    await a.settle({ requestId: intent.requestId, status: 'accepted', turnId });
    assert.equal((await b.latest()).turnId, turnId);
    await assert.rejects(
      a.settle({ requestId: intent.requestId, status: 'replied', replyText: 'forged', turnId: randomUUID() }),
    );
    await b.settle({ requestId: intent.requestId, status: 'replied', replyText: 'replied exactly', turnId });
    assert.equal((await route().read(intent.requestId)).replyText, 'replied exactly');
    assert.equal((await a.submit(intent)).status, 'accepted');
    const db = runtime.openRepositories(join(dir, 'concord.db'));
    try {
      const msg = db.agentMessages.get(claims[0].messageId);
      assert.equal(msg.status, 'replied');
      assert.equal(msg.deliveredSession, config.sessionId);
      assert.equal(db.db.prepare('select count(*) as n from agent_messages').get().n, 2);
    } finally {
      db.db.close();
    }
    assert.equal((await stat(join(dir, 'concord.db'))).mode & 0o077, 0);
  },
);
test(
  'definite pre-delivery failures allow a new confirmation while uncertain native sends cannot repeat',
  local,
  async (t) => {
    const { route, intent } = await fixture(t);
    const service = route();
    await service.submit(intent);
    await service.claim();
    await service.settle({ requestId: intent.requestId, status: 'not-sent' });
    await assert.rejects(service.submit(intent), { code: 'DRAFT_NOT_SENT' });
    const fresh = { ...intent, requestId: randomUUID() };
    assert.equal((await service.submit(fresh)).status, 'queued');
    await service.claim();
    await service.settle({ requestId: fresh.requestId, status: 'unknown' });
    assert.equal(await route().claim(), null);
    assert.equal((await route().submit(fresh)).status, 'unknown');
  },
);
test('refuses symlink components before creating a descendant or SQLite store', local, async (t) => {
  const { home, route } = await fixture(t);
  const other = join(home, 'other');
  await mkdir(other);
  await symlink(other, join(home, 'Library'));
  await assert.rejects(route().latest());
  await assert.rejects(stat(join(other, 'Application Support')), { code: 'ENOENT' });
});
test(
  'Claude recovery delivers an unclaimed confirmation, records exact reply and preserves later native turns',
  local,
  async (t) => {
    const { home, config, route } = await fixture(t);
    const reg = { sessionId: config.sessionId, title: 'Pilot', cwd: pilotCwd(home) };
    let turn = { id: randomUUID(), idle: true, text: 'original' },
      calls = 0;
    let resolve;
    const result = new Promise((done) => {
      resolve = done;
    });
    const options = {
      home,
      platform: 'darwin',
      concordRoute: route(),
      observe: async () => turn,
      start: (_home, id, msg) => {
        assert.equal(id, reg.sessionId);
        assert.equal(msg, 'Synthetic');
        calls++;
        return { result };
      },
    };
    const source = createClaudeSessionSource(reg, options);
    const item = (await source.listSnapshot()).items[0],
      requestId = randomUUID();
    await route().submit({
      requestId,
      text: 'Synthetic',
      revision: item.revision,
      destination: item.threadDestination,
    });
    assert.equal((await source.listSnapshot()).items[0].status, 'running');
    resolve('Exact answer');
    await new Promise((done) => setImmediate(done));
    const pad = (await source.listSnapshot()).items[0];
    assert.equal(pad.text, 'Exact answer');
    assert.equal(pad.deliveryReceipt.requestId, requestId);
    turn = {
      id: randomUUID(),
      idle: true,
      text: 'Later native reply',
      timestamp: new Date(Date.parse(pad.deliveryReceipt.repliedAt) + 1).toISOString(),
    };
    const newer = (await createClaudeSessionSource(reg, options).listSnapshot()).items[0];
    assert.equal(newer.text, turn.text);
    assert.equal(newer.deliveryReceipt.replyText, 'Exact answer');
    assert.equal(calls, 1);
  },
);

test('completed Claude runs without text release the pad and never repeat on reconnect', local, async (t) => {
  const { home, config, route } = await fixture(t);
  const reg = { sessionId: config.sessionId, title: 'Pilot', cwd: pilotCwd(home) };
  const turn = { id: randomUUID(), idle: true, text: 'Previous turn' };
  let result,
    starts = 0;
  const source = () =>
    createClaudeSessionSource(reg, {
      home,
      platform: 'darwin',
      concordRoute: route(),
      observe: async () => turn,
      start() {
        starts++;
        return { result: Promise.resolve(result) };
      },
    });
  let active = source();
  for (const empty of [undefined, '   ', null, {}]) {
    result = empty;
    const item = (await active.listSnapshot()).items[0];
    const intent = {
      requestId: randomUUID(),
      text: 'Another confirmed turn',
      revision: item.revision,
      destination: item.threadDestination,
    };
    await route().submit(intent);
    await active.listSnapshot();
    await new Promise((done) => setImmediate(done));
    active = source();
    const pad = (await active.listSnapshot()).items[0];
    assert.equal(pad.status, 'idle');
    assert.ok(pad.draftUrl);
    assert.equal(pad.deliveryReceipt.status, 'accepted');
    assert.equal(pad.deliveryReceipt.replyText, undefined);
    assert.equal((await route().submit(intent)).status, 'accepted');
    assert.equal(await route().claim(), null);
  }
  assert.equal(starts, 4);
});

test('a second receiver can take the session wake lock after process exit', {
  skip: !process.getuid,
  timeout: 10000,
}, async (t) => {
  const { home, config } = await fixture(t);
  const options = { ...config, kind: 'codex' };
  const route = createConcordRoute(options, { home });
  const moduleUrl = new URL('../review/concord-route.mjs', import.meta.url).href;
  const child = spawn(
    process.execPath,
    [
      '--expose-gc',
      '--input-type=module',
      '-e',
      `
      import { createConcordRoute } from ${JSON.stringify(moduleUrl)};
      const route = () => createConcordRoute(${JSON.stringify(options)}, {home: ${JSON.stringify(home)}});
      const acquired = typeof route().acquireWakeLock() === 'function' && route().acquireWakeLock() === null;
      for (let i = 0; i < 3; i++) { global.gc(); await new Promise(setImmediate); }
      process.send(acquired);
      process.on('message', () => process.exit(0));
    `,
    ],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  );
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });
  const exit = once(child, 'exit');
  const [acquired] = await Promise.race([once(child, 'message'), exit]);
  assert.equal(acquired, true);
  assert.equal(route.acquireWakeLock(), null);
  child.send('exit');
  await exit;
  const release = route.acquireWakeLock();
  assert.equal(typeof release, 'function');
  release();
});
