// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createClaudeSessionSource } from '../review/claude-session.mjs';
import { pilotCwd, readTurn, startClaude } from '../review/claude-session-cli.mjs';

async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'gridlith-claude-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cwd = pilotCwd(home);
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const enrollment = { sessionId: randomUUID(), title: 'Pilot', cwd };
  const turn = { id: randomUUID(), idle: true, text: 'Initial reply' };
  const transcript = join(
    home,
    '.claude',
    'projects',
    cwd.replace(/[^a-zA-Z0-9]/g, '-'),
    `${enrollment.sessionId}.jsonl`,
  );
  await mkdir(dirname(transcript), { recursive: true, mode: 0o700 });
  const record = {
    uuid: turn.id,
    isSidechain: false,
    type: 'assistant',
    sessionId: enrollment.sessionId,
    cwd,
    message: { stop_reason: 'end_turn', content: [{ type: 'text', text: turn.text }] },
  };
  await writeFile(transcript, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  return { home, enrollment, record, transcript, turn };
}
const posixOnly = { skip: process.platform === 'win32' && 'requires POSIX ownership and file permissions' };
test('unsupported hosts render a stale read-only pad and refuse even a forged confirmed send', async (t) => {
  const { home, enrollment } = await fixture(t);
  const source = createClaudeSessionSource(enrollment, {
    home,
    platform: process.platform === 'darwin' ? 'win32' : process.platform,
    observe: () => assert.fail('observed unsupported session'),
    start: () => assert.fail('started unsupported session'),
  });
  const item = (await source.listSnapshot()).items[0];
  assert.equal(item.status, 'stale');
  assert.equal(item.draftUrl, undefined);
  await assert.rejects(
    source.dispatchDraft({
      mode: 'thread',
      item: { ...item, draftUrl: `claude-code://sessions/${enrollment.sessionId}` },
      text: 'Example',
      requestId: randomUUID(),
    }),
    { code: 'DRAFT_NOT_SENT' },
  );
  await assert.rejects(stat(join(home, 'Library', 'Application Support', 'Gridlith', 'claude-delivery')), {
    code: 'ENOENT',
  });
});
test(
  'enrollment requires the isolated cwd and exact top-level transcript before enabling a destination',
  posixOnly,
  async (t) => {
    const { home, enrollment, record, transcript } = await fixture(t);
    assert.throws(() => createClaudeSessionSource({ ...enrollment, cwd: home }, { home }));
    const source = createClaudeSessionSource(enrollment, { home, platform: 'darwin' });
    assert.equal((await source.listSnapshot()).items[0].status, 'idle');
    await writeFile(transcript, JSON.stringify({ ...record, cwd: dirname(enrollment.cwd) }));
    const pad = (await source.listSnapshot()).items[0];
    assert.equal(pad.status, 'stale');
    assert.equal(pad.draftUrl, undefined);
    await assert.rejects(readTurn(home, enrollment.sessionId));
  },
);
test('concurrent confirmations run once and bind exact wording, session, revision and destination; receipts survive reopen', async (t) => {
  const { home, enrollment } = await fixture(t);
  let resolve,
    count = 0;
  const events = [];
  const opts = {
    home,
    platform: 'darwin',
    observe: async () => ({ idle: true, id: 'fixture', text: 'Example' }),
    journalPath: () => join(home, 'receipts.sqlite'),
    onStatusChange() {
      events.push('changed');
    },
    start(_home, id, text) {
      assert.equal(id, enrollment.sessionId);
      assert.equal(text, '  Preserve this wording.\n');
      count++;
      return {
        pid: process.pid,
        result: new Promise((r) => {
          resolve = r;
        }),
      };
    },
  };
  const a = createClaudeSessionSource(enrollment, opts),
    b = createClaudeSessionSource(enrollment, opts);
  const item = { ...(await a.listSnapshot()).items[0], projectId: 'shared-pilot' };
  const intent = { mode: 'thread', item, requestId: randomUUID(), text: '  Preserve this wording.\n' };
  for (const key of ['threadId', 'threadDestination', 'draftUrl', 'revision']) {
    await assert.rejects(a.dispatchDraft({ ...intent, item: { ...item, [key]: 'wrong' } }), {
      code: 'DRAFT_NOT_SENT',
    });
  }
  const both = await Promise.all([a.dispatchDraft(intent), b.dispatchDraft(intent)]);
  assert.ok(both.every((result) => result.status === 'queued'));
  assert.equal(count, 1);
  assert.equal((await b.listSnapshot()).items[0].status, 'running');
  await assert.rejects(b.dispatchDraft({ ...intent, text: 'Different' }), { code: 'DRAFT_NOT_SENT' });
  await assert.rejects(b.dispatchDraft({ ...intent, requestId: randomUUID() }), { code: 'DRAFT_NOT_SENT' });
  resolve();
  await new Promise((r) => setImmediate(r));
  const reopened = createClaudeSessionSource(enrollment, opts);
  assert.deepEqual((await reopened.listSnapshot()).items[0].deliveryReceipt, {
    requestId: intent.requestId,
    status: 'accepted',
  });
  assert.equal((await reopened.dispatchDraft(intent)).status, 'accepted');
  assert.equal(count, 1);
  assert.equal(events.length, 2);
});
test('a replaced host reports an abandoned send as unknown and never replays it', async (t) => {
  const { home, enrollment } = await fixture(t);
  const src = createClaudeSessionSource(enrollment, {
    home,
    platform: 'darwin',
    observe: async () => ({ idle: true, id: 'fixture', text: 'Example' }),
    journalPath: () => join(home, 'receipts.sqlite'),
    start() {
      throw Error('must not launch');
    },
  });
  await src.listSnapshot();
  const db = new DatabaseSync(join(home, 'receipts.sqlite'));
  const nonce = randomUUID();
  db.prepare(
    "INSERT INTO receipts (session,nonce,fingerprint,status,owner,child) VALUES(?,?,?,'sending',?,NULL)",
  ).run(enrollment.sessionId, nonce, 'fingerprint', process.pid);
  db.close();
  const row = (await src.listSnapshot()).items[0];
  assert.equal(row.status, 'stale');
  assert.deepEqual(row.deliveryReceipt, { status: 'unknown', requestId: nonce });
  assert.equal(row.draftUrl, undefined);
});
test('CLI receives only the exact stdin message, enrolled UUID and restricted options, and requires a matching final result', {
  skip: process.platform === 'win32' && 'requires a POSIX shebang executable',
}, async (t) => {
  const { home, enrollment } = await fixture(t);
  const file = join(home, '.local', 'bin', 'claude');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(
    file,
    `#!${process.execPath}
const fs=require('node:fs');
const text=fs.readFileSync(0,'utf8');
fs.writeFileSync('observed.json',JSON.stringify({argv:process.argv.slice(2),text,cwd:process.cwd(),envKeys:Object.keys(process.env)}));
const session_id=text==='wrong session'?'unexpected':process.argv[process.argv.indexOf('--resume')+1];
console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,session_id}));
`,
    { mode: 0o700 },
  );
  const wording = '--permission-mode bypassPermissions\n /commands stay literal';
  await startClaude(home, enrollment.sessionId, wording).result;
  const obs = JSON.parse(await readFile(join(enrollment.cwd, 'observed.json'), 'utf8'));
  const val = (flag) => obs.argv[obs.argv.indexOf(flag) + 1];
  assert.equal(obs.text, wording);
  assert.ok(!obs.argv.includes(wording));
  assert.equal(obs.cwd, enrollment.cwd);
  assert.equal(val('--tools'), '');
  assert.equal(val('--mcp-config'), '{"mcpServers":{}}');
  assert.equal(val('--resume'), enrollment.sessionId);
  assert.ok(
    obs.argv.includes('--restricted') &&
      obs.argv.includes('--strict-mcp-config') &&
      obs.argv.includes('--disable-slash-commands'),
  );
  assert.ok(obs.envKeys.includes('USER'));
  assert.ok(!obs.envKeys.some((k) => k.includes('TOKEN') || k.includes('KEY')));
  await assert.rejects(startClaude(home, enrollment.sessionId, 'wrong session').result, /unverified/);
});

test('snapshot observes a send started during its pending transcript read and retries a failed terminal write', async (t) => {
  const { home, enrollment, turn } = await fixture(t);
  let hold,
    finish,
    broken = false;
  const opts = {
    home,
    platform: 'darwin',
    journalPath() {
      if (broken) throw Error('temporary');
      return join(home, 'ledger.sqlite');
    },
    start() {
      return {
        pid: process.pid,
        result: new Promise((resolve) => {
          finish = resolve;
        }),
      };
    },
    observe: async () => turn,
  };
  const source = createClaudeSessionSource(enrollment, opts);
  const slow = createClaudeSessionSource(enrollment, {
    ...opts,
    observe: () =>
      new Promise((resolve) => {
        hold = resolve;
      }),
  });
  const item = (await source.listSnapshot()).items[0];
  const pending = slow.listSnapshot();
  const intent = { mode: 'thread', item, requestId: randomUUID(), text: 'Example' };
  await source.dispatchDraft(intent);
  hold(turn);
  assert.equal((await pending).items[0].status, 'running');
  broken = true;
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  broken = false;
  const restored = (await source.listSnapshot()).items[0];
  assert.equal(restored.deliveryReceipt.status, 'accepted');
  assert.equal((await source.dispatchDraft({ ...intent, requestId: randomUUID() })).status, 'queued');
  finish();
  await new Promise((resolve) => setImmediate(resolve));
});
