// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { getEntities, initialState, reduce } from '@gridlith/core';
import { ProviderAccessDenied, validateDiscovery } from '@gridlith/provider-sdk';
import { createPaperclipProvider } from '../../paperclip/dist/index.js';
import { createParadevProvider } from '../dist/index.js';

const settings = Object.freeze({
  origin: 'http://127.0.0.1:4800',
  workspaceId: 'bench',
  principalId: 'operator-a',
  paradevWorkspaceId: '52323533-118e-4b81-9a4a-a4c80f24d2a3',
  projectId: 'ea165595-02a2-4cbe-9049-75f587603df7',
  token: () => 'example-local-key',
  now: () => 75,
});
const source = {
  id: settings.paradevWorkspaceId,
  projectId: settings.projectId,
  name: 'Orchid',
  worktreeExists: true,
};
const envelope = (workspace) => ({ result: { data: { json: workspace } } });
const signal = new AbortController().signal;

test('fresh exact reads disclose four fields; change, revocation and reconnect go through the registered host', async (t) => {
  let workspace = { ...source, taskId: 'unverified', worktreePath: '/var/example', arbitrary: 'hidden' };
  let currentKey = settings.token();
  let availableKey = currentKey;
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url, method: req.method });
    if (req.headers.authorization !== `Bearer ${currentKey}`) {
      res.writeHead(401).end('internal source detail');
      return;
    }
    res
      .writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      .end(JSON.stringify(envelope(workspace)));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const provider = createParadevProvider({
    ...settings,
    origin: `http://127.0.0.1:${server.address().port}`,
    token: () => availableKey,
  });
  const discovery = await provider.discover(signal);
  validateDiscovery(discovery, provider.scope, provider);
  assert.deepEqual(discovery.capabilities, { poll: false, subscribe: false, deepLink: false });
  assert.deepEqual(await provider.readWorkspace(signal), source);
  workspace = { ...workspace, name: 'Orchid reviewed', worktreeExists: false };
  assert.deepEqual(await provider.readWorkspace(signal), {
    ...source,
    name: 'Orchid reviewed',
    worktreeExists: false,
  });
  const snapshot = await provider.snapshot({ previousSequence: 2, signal });
  assert.deepEqual(snapshot, {
    type: 'snapshot',
    scope: provider.scope,
    schemaVersion: 1,
    complete: true,
    sequence: 3,
    observedAt: 75,
    entities: [],
  });
  currentKey = 'replacement-key';
  for (const action of [
    () => provider.discover(signal),
    () => provider.readWorkspace(signal),
    () => provider.snapshot({ previousSequence: null, signal }),
  ]) {
    await assert.rejects(action, ProviderAccessDenied);
  }
  availableKey = currentKey;
  assert.equal((await provider.readWorkspace(signal)).name, 'Orchid reviewed');
  assert.equal(requests.length, 8);
  for (const request of requests) {
    const url = new URL(request.url, settings.origin);
    assert.equal(request.method, 'GET');
    assert.equal(url.pathname, '/trpc/workspace.get');
    assert.deepEqual([...url.searchParams.keys()], ['input']);
    assert.deepEqual(JSON.parse(url.searchParams.get('input')), { json: { id: source.id } });
  }
});

test('an empty execution snapshot cannot replace another provider’s tasks', async () => {
  const paradev = createParadevProvider({ ...settings, fetch: async () => Response.json(envelope(source)) });
  const paperclip = createPaperclipProvider({
    origin: settings.origin,
    allowedOrigins: [settings.origin],
    workspaceId: settings.workspaceId,
    companyId: 'workshop',
    companyPrefix: 'WS',
    companyName: 'Workshop',
    projects: [
      {
        projectId: settings.projectId,
        workstreamId: 'build',
        workstreamName: 'Build',
        ownerId: 'operator-a',
        goal: 'Inspect the fixture',
      },
    ],
  });
  assert.equal(paperclip.scope.workspaceId, paradev.scope.workspaceId);
  assert.notEqual(paperclip.scope.providerInstanceId, paradev.scope.providerInstanceId);
  const snapshot = await paradev.snapshot({ signal, previousSequence: null });
  const task = {
    type: 'task',
    id: source.id,
    projectId: source.projectId,
    title: 'Review sample',
    status: 'running',
  };
  const state = reduce(
    reduce(initialState(), { ...snapshot, scope: paperclip.scope, entities: [task] }),
    snapshot,
  );
  assert.deepEqual(getEntities(state, paperclip.scope), [task]);
  assert.deepEqual(getEntities(state, paradev.scope), []);
  for (const change of [
    { principalId: 'operator-b' },
    { projectId: source.id },
    { paradevWorkspaceId: source.projectId },
    { origin: 'http://127.0.0.1:4801' },
  ]) {
    assert.notEqual(
      createParadevProvider({ ...settings, ...change }).scope.providerInstanceId,
      paradev.scope.providerInstanceId,
    );
  }
  assert.equal(
    createParadevProvider({ ...settings, token: () => 'replacement' }).scope.providerInstanceId,
    paradev.scope.providerInstanceId,
  );
});

test('foreign/missing workspace records and rejected keys never disclose the source', async () => {
  const values = [
    Response.json(envelope(null)),
    Response.json(envelope({ ...source, id: source.projectId })),
    Response.json(envelope({ ...source, projectId: source.id })),
    ...[401, 403, 404].map((status) => new Response('untrusted message', { status })),
  ];
  for (const result of values) {
    const provider = createParadevProvider({ ...settings, fetch: async () => result });
    await assert.rejects(() => provider.readWorkspace(signal), ProviderAccessDenied);
  }
  for (const token of [
    () => undefined,
    () => '',
    () => 'two words',
    () => 'x'.repeat(8193),
    () => {
      throw new Error('untrusted message');
    },
  ]) {
    let calls = 0;
    const provider = createParadevProvider({
      ...settings,
      token,
      fetch: async () => {
        calls++;
        return Response.json(envelope(source));
      },
    });
    await assert.rejects(() => provider.discover(signal), ProviderAccessDenied);
    assert.equal(calls, 0);
  }
});

test('rejects remote origins, ambiguous registrations, redirected or malformed responses and aborted reads', async () => {
  for (const origin of [
    'https://example.org',
    'http://localhost:4800',
    `${settings.origin}/`,
    'http://127.1:4800',
    `${settings.origin}?q=1`,
    `${settings.origin}#fragment`,
  ]) {
    assert.throws(() => createParadevProvider({ ...settings, origin }), /Invalid Paradev host origin/);
  }
  for (const change of [
    { workspaceId: null },
    { principalId: 'a/b' },
    { projectId: '123' },
    { paradevWorkspaceId: 'all' },
  ]) {
    assert.throws(() => createParadevProvider({ ...settings, ...change }), /Invalid Paradev registration/);
  }
  for (const bad of [
    new Response('', { status: 302, headers: { Location: 'https://example.org' } }),
    new Response('not JSON'),
    Response.json({}),
    Response.json(envelope({ ...source, name: 'bad\nlabel' })),
    Response.json(envelope({ ...source, name: 'x'.repeat(65536) })),
    Response.json(envelope({ ...source, worktreeExists: 'yes' })),
  ]) {
    const provider = createParadevProvider({
      ...settings,
      fetch: async (_url, init) => {
        assert.equal(init.redirect, 'manual');
        assert.equal(init.credentials, 'omit');
        return bad;
      },
    });
    await assert.rejects(() => provider.readWorkspace(signal), { message: 'Paradev workspace unavailable.' });
  }
  let calls = 0;
  const provider = createParadevProvider({
    ...settings,
    fetch: async () => {
      calls++;
      throw new Error('upstream secret');
    },
  });
  await assert.rejects(() => provider.readWorkspace(AbortSignal.abort()), {
    message: 'Paradev workspace unavailable.',
  });
  assert.equal(calls, 0);
  await assert.rejects(() => provider.readWorkspace(signal), { message: 'Paradev workspace unavailable.' });
  await assert.rejects(
    () => provider.snapshot({ signal, previousSequence: Number.MAX_SAFE_INTEGER }),
    /Invalid previous sequence/,
  );
});
