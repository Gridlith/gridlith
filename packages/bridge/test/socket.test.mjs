// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getEntities } from '@gridlith/core';
import WebSocket from 'ws';
import { createReplica, startBridge } from '../dist/index.js';

test('loopback pairing, projection, reconnect and rejection boundaries', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-roundtrip-'));
  let now = 10;
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scope = { workspaceId: 'synthetic', providerInstanceId: 'fake' };
  const provider = {
    async discover() {
      return { protocolVersion: 1, scope, capabilities: { subscribe: false, poll: false, deepLink: false } };
    },
    async snapshot({ previousSequence }) {
      return {
        type: 'snapshot',
        schemaVersion: 1,
        scope,
        complete: true,
        sequence: (previousSequence ?? -1) + 1,
        observedAt: now,
        entities: [
          {
            type: 'task',
            id: 'task',
            projectId: 'track',
            title: 'Inspect sample',
            status: 'done',
            sourceUrl: 'https://example.invalid/internal',
          },
        ],
      };
    },
  };
  const replica = await createReplica({
    provider,
    scope,
    principal: 'reader',
    cacheDirectory: dir,
    now: () => now,
  });
  await replica.sync();
  const bridge = await startBridge({
    replica,
    now: () => now,
    pairTtlMs: 5,
    sessionTtlMs: 100,
    project(state, scope, req) {
      const [entity] = getEntities(state, scope);
      if (!entity || req.page || req.bank) return [];
      return [
        {
          row: 0,
          column: 0,
          taskId: entity.id,
          projectId: entity.projectId,
          label: entity.title,
          status: entity.status,
          attention: 'none',
          sourceUrl: entity.sourceUrl,
          unrequested: 'hidden',
        },
      ];
    },
  });
  t.after(() => bridge.close());
  const open = async (options = {}) => {
    const ws = new WebSocket(bridge.url, options);
    await once(ws, 'open');
    return ws;
  };
  const send = (ws, v) => ws.send(JSON.stringify(v));
  async function receive(ws, v) {
    const reply = once(ws, 'message', { signal: AbortSignal.timeout(5000) });
    send(ws, v);
    return JSON.parse((await reply)[0].toString());
  }
  async function denied(v) {
    const ws = await open();
    const result = once(ws, 'close');
    send(ws, v);
    assert.equal((await result)[0], 1008);
  }
  async function rejectUpgrade(options, url = bridge.url) {
    const ws = new WebSocket(url, options);
    ws.on('error', () => {});
    const [, res] = await once(ws, 'unexpected-response');
    assert.equal(res.statusCode, 403);
    res.resume();
    ws.terminate();
  }
  await rejectUpgrade({ origin: 'https://example.invalid' });
  await rejectUpgrade({ headers: { Host: 'example.invalid' } });
  await rejectUpgrade({}, `${bridge.url}?key=unexpected`);
  await denied({ v: 1, op: 'view', bank: 0, page: 0, selectedId: null });
  const expired = bridge.issuePairingCode();
  now = 15;
  await denied({ v: 1, op: 'pair', code: expired });
  const code = bridge.issuePairingCode(),
    ws = await open();
  const { token } = await receive(ws, { v: 1, op: 'pair', code });
  assert.ok(token.length >= 40);
  await denied({ v: 1, op: 'pair', code });
  const view = { v: 1, op: 'view', bank: 0, page: 0, selectedId: 'task' };
  const response = await receive(ws, view);
  assert.deepEqual(response.cells, [
    {
      row: 0,
      column: 0,
      taskId: 'task',
      projectId: 'track',
      label: 'Inspect sample',
      status: 'done',
      attention: 'none',
    },
  ]);
  assert.equal(response.selectedId, 'task');
  assert.equal(response.freshness, 'fresh');
  ws.close();
  await once(ws, 'close');
  const resumed = await open();
  assert.deepEqual(await receive(resumed, { v: 1, op: 'resume', token }), { v: 1, op: 'resumed' });
  assert.deepEqual((await receive(resumed, { ...view, page: 1 })).cells, []);
  const other = await open();
  const otherPair = await receive(other, { v: 1, op: 'pair', code: bridge.issuePairingCode() });
  assert.notEqual(otherPair.token, token);
  assert.equal((await receive(other, view)).page, 0);
  const closed = once(resumed, 'close');
  bridge.revoke(token);
  assert.equal((await closed)[0], 1008);
  await denied({ v: 1, op: 'resume', token });
  const bad = once(other, 'close');
  send(other, { v: 1, op: 'execute', id: 'task' });
  assert.equal((await bad)[0], 1008);
  const large = await open();
  const largeClose = once(large, 'close');
  large.send('x'.repeat(4097));
  assert.equal((await largeClose)[0], 1009);
  now = 200;
  await denied({ v: 1, op: 'resume', token: otherPair.token });

  await t.test('pairing codes can retry at capacity until their original expiry', async () => {
    const pair = (code) => ({ v: 1, op: 'pair', code });
    let firstToken;
    for (let i = 0; i < 32; i++) {
      const client = await open();
      const reply = await receive(client, pair(bridge.issuePairingCode()));
      firstToken ??= reply.token;
      client.close();
      await once(client, 'close');
    }

    const retry = pair(bridge.issuePairingCode());
    const expires = pair(bridge.issuePairingCode());
    now += 2;
    await denied(retry);
    await denied(expires);

    bridge.revoke(firstToken);
    const client = await open();
    const reply = await receive(client, retry);
    assert.equal(reply.op, 'paired');
    const closed = once(client, 'close');
    bridge.revoke(reply.token);
    await closed;
    await denied(retry);
    now += 3;
    await denied(expires);
  });
});
