// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay, setImmediate as nextTurn } from 'node:timers/promises';
import { createReplica, startBridge } from '@gridlith/bridge';
import { evaluateClosure, getEntities, getViewport, projectMatrix } from '@gridlith/core';
import { ProviderAccessDenied, sourceLink } from '@gridlith/provider-sdk';
import { createPaperclipProvider, REFERENCE_COMMIT } from '../dist/index.js';

import { readPaperclipConfig, startPaperclipController } from '../host.mjs';

const stamp = '2026-01-02T00:00:00.000Z',
  company = 'sample-team';
const mapping = {
  projectId: 'project-a',
  workstreamId: 'stream-a',
  workstreamName: 'Support',
  ownerId: 'manager-a',
  goal: 'Observe synthetic service work.',
};
function config(origin, extra = {}) {
  return {
    origin,
    allowedOrigins: [origin],
    companyId: company,
    companyPrefix: 'TST',
    companyName: 'Sample team',
    workspaceId: 'desk',
    projects: [mapping],
    issuePageSize: 2,
    attentionPageSize: 1,
    runLimit: 10,
    ...extra,
  };
}
function fixtureReply(url) {
  const path = url.pathname,
    q = url.searchParams;
  const p = {
    id: 'project-a',
    companyId: company,
    name: 'Sample work',
    status: 'completed',
    archivedAt: null,
    updatedAt: stamp,
    env: { unexpected: 'must-stay-out' },
  };
  const task = (n, status, projectId = 'project-a') => ({
    id: `task-${n}`,
    companyId: company,
    projectId,
    title: `Sample ${n}`,
    status,
    updatedAt: stamp,
    description: 'must-stay-out',
  });
  const run = (n, issueId, status) => ({
    id: `run-${n}`,
    companyId: company,
    scopeKind: 'issue',
    issueId,
    agentId: 'agent-a',
    status,
    updatedAt: stamp,
    resultJson: { text: 'must-stay-out' },
  });
  const card = {
    id: 'card-a',
    companyId: company,
    sourceKind: 'review',
    subject: { kind: 'issue', id: 'task-a', companyId: company },
    relatedIssue: { kind: 'issue', id: 'task-a', companyId: company },
    project: { id: 'project-a' },
    audience: { kind: 'user', userId: 'reader' },
    required: true,
    stale: { reason: 'superseded' },
    dedupKey: 'review:task-a',
    obligationKey: 'review:task-a',
    obligationLeadId: 'card-a',
    updatedAt: stamp,
    detail: { private: 'must-stay-out' },
  };
  if (path === '/api/health') return { status: 'ok', commit: REFERENCE_COMMIT, serverVersion: '0.3.1' };
  assert.ok(path.startsWith(`/api/companies/${company}/`));
  if (path.endsWith('/projects')) {
    assert.equal(q.get('includeArchived'), 'true');
    return [p, { ...p, id: 'other-project' }];
  }
  if (path.endsWith('/issues')) {
    assert.equal(q.get('projectId'), 'project-a');
    assert.equal(q.get('sortField'), 'id');
    assert.equal(q.get('sortDir'), 'asc');
    assert.equal(q.get('projection'), 'index');
    switch (q.get('afterId')) {
      case null:
        return [task('a', 'in_progress'), task('b', 'new_state')];
      case 'task-b':
        return [task('c', 'todo', null), task('d', 'done', 'other-project')];
      case 'task-d':
        return [];
      default:
        assert.fail('Unexpected issue cursor');
    }
  }
  if (path.endsWith('/heartbeat-runs')) {
    assert.equal(q.get('summary'), 'true');
    return [
      run('a', 'task-a', 'succeeded'),
      run('a', 'task-a', 'succeeded'),
      run('b', 'task-a', 'interrupted'),
      run('c', 'other', 'running'),
      { ...run('d', null, 'running'), scopeKind: 'company' },
      { redacted: true },
    ];
  }
  if (path.endsWith('/attention')) {
    assert.equal(q.get('view'), 'mine');
    const cards = [
      card,
      {
        ...card,
        id: 'card-b',
        required: false,
        stale: null,
        dedupKey: 'failed-run:b',
        sourceKind: 'failed_run',
      },
      {
        ...card,
        id: 'card-c',
        project: { id: 'other-project' },
        subject: { kind: 'issue', id: 'other', companyId: company },
        relatedIssue: null,
      },
    ];
    const page = Number(q.get('cursor') ?? 0);
    return {
      companyId: company,
      generatedAt: stamp,
      items: [cards[page]],
      nextCursor: page + 1 < cards.length ? String(page + 1) : null,
    };
  }
  assert.fail('Unexpected provider path');
}
async function synthetic(t) {
  const requests = [];
  let fail = 0;
  const server = createServer((req, res) => {
    requests.push({ path: req.url, method: req.method });
    assert.equal(req.headers.authorization, 'Bearer synthetic-reader');
    res.setHeader('content-type', 'application/json');
    if (fail) {
      res.writeHead(fail);
      res.end(JSON.stringify({ details: 'must-stay-out' }));
      return;
    }
    try {
      res.end(JSON.stringify(fixtureReply(new URL(req.url, 'http://127.0.0.1'))));
    } catch {
      res.writeHead(400);
      res.end('{}');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    requests,
    fail(value) {
      fail = value;
    },
  };
}
async function connect(url) {
  const socket = new WebSocket(url);
  await once(socket, 'open');
  return socket;
}
async function exchange(socket, frame) {
  const result = once(socket, 'message');
  socket.send(JSON.stringify(frame));
  return JSON.parse((await result)[0].data);
}
test('synthetic source drives scoped SDK, paired bridge and matrix over real sockets', async (t) => {
  const mock = await synthetic(t);
  let now = 10;
  const adapter = createPaperclipProvider(
    config(mock.origin, { token: () => 'synthetic-reader', now: () => now }),
  );
  const dir = await mkdtemp(join(tmpdir(), 'paperclip-fixture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const replica = await createReplica({
    scope: adapter.scope,
    provider: adapter,
    principal: 'test-reader',
    cacheDirectory: dir,
    now: () => now,
    pollMs: 60000,
  });
  await replica.sync();
  assert.deepEqual(adapter.buildInfo, {
    referenceCommit: REFERENCE_COMMIT,
    reportedCommit: REFERENCE_COMMIT,
    matchesReference: true,
    serverVersion: '0.3.1',
  });
  const all = getEntities(replica.state, adapter.scope);
  const task = all.find((e) => e.type === 'task' && e.id === 'task-a');
  assert.equal(task.status, 'running');
  assert.equal(all.find((e) => e.type === 'run' && e.id === 'run-a').status, 'done');
  assert.equal(all.find((e) => e.type === 'run' && e.id === 'run-b').status, 'unknown');
  assert.equal(all.find((e) => e.id === 'task-b').status, 'unknown');
  assert.equal(all.filter((e) => e.type === 'attention').length, 1);
  assert.equal(all.find((e) => e.type === 'attention').blocking, true);
  assert.equal(all.filter((e) => e.type === 'project').length, 1);
  assert.equal(all.find((e) => e.type === 'project').lifecycle, 'active');
  assert.deepEqual(adapter.evidence.losses, {
    unassignedIssues: 1,
    outOfScopeIssues: 1,
    redactedRuns: 1,
    unmappedRuns: 2,
    unmappedCards: 1,
    unknownTaskStatuses: 1,
    unknownRunStatuses: 1,
    unmappedProjectStatuses: 1,
    staleCards: 1,
  });
  assert.doesNotMatch(JSON.stringify(all), /must-stay-out|synthetic-reader/);
  assert.equal(adapter.deepLink('task', 'task-a'), `${mock.origin}/TST/issues/task-a`);
  assert.equal(adapter.deepLink('run', 'run-a'), `${mock.origin}/TST/agents/agent-a/runs/run-a`);
  assert.equal(adapter.deepLink('project', 'other-project'), undefined);
  assert.equal(sourceLink(adapter, { deepLink: true }, 'task', 'task-a'), task.sourceUrl);
  assert.equal(evaluateClosure(replica.state, adapter.scope, 'project-a', now, 30000).status, 'continuous');
  let slots;
  const bridge = await startBridge({
    replica,
    project(state, scope, view) {
      const matrix = projectMatrix(state, scope, { nowMs: now, ttlMs: 30000 }, slots);
      slots = matrix.slots;
      const viewport = getViewport(matrix, view.bank, view.page);
      return viewport.columns.flatMap((c, column) =>
        c.cells.flatMap((cell, row) =>
          cell
            ? [
                {
                  row,
                  column,
                  taskId: cell.task.id,
                  projectId: cell.task.projectId,
                  label: cell.task.title,
                  status: cell.task.status,
                  attention: cell.attention?.reason ?? 'none',
                },
              ]
            : [],
        ),
      );
    },
  });
  t.after(() => bridge.close());
  const initial = await connect(bridge.url),
    paired = await exchange(initial, { v: 1, op: 'pair', code: bridge.issuePairingCode() });
  const view = { v: 1, op: 'view', bank: 0, page: 0, selectedId: 'task-a' };
  const first = await exchange(initial, view);
  assert.deepEqual(
    first.cells.map((c) => [c.taskId, c.status, c.attention]),
    [
      ['task-a', 'running', 'review'],
      ['task-b', 'unknown', 'none'],
    ],
  );
  const closed = once(initial, 'close');
  initial.close();
  await closed;
  const reconnect = await connect(bridge.url);
  assert.equal((await exchange(reconnect, { v: 1, op: 'resume', token: paired.token })).op, 'resumed');
  now++;
  await replica.sync();
  assert.deepEqual((await exchange(reconnect, view)).cells, first.cells);
  mock.fail(503);
  await assert.rejects(replica.sync(), /unsupported response/);
  assert.equal(replica.freshness, 'disconnected');
  assert.equal((await exchange(reconnect, view)).cells.length, 2);
  mock.fail(401);
  await assert.rejects(replica.sync(), ProviderAccessDenied);
  assert.deepEqual((await exchange(reconnect, view)).cells, []);
  assert.equal(adapter.deepLink('task', 'task-a'), undefined);
  mock.fail(0);
  now++;
  await replica.sync();
  assert.equal((await exchange(reconnect, view)).cells.length, 2);
  const ended = once(reconnect, 'close');
  reconnect.close();
  await ended;
  assert.ok(mock.requests.length > 15);
  assert.ok(mock.requests.every((r) => r.method === 'GET' && !r.path.includes('/runs?view=recent')));
});

const fakeOrigin = 'https://example.invalid';
function json(value) {
  return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
}
function mocked(edit, extra = {}) {
  return createPaperclipProvider(
    config(fakeOrigin, {
      token: () => 'fictional-token',
      fetch: async (url, opts) => {
        assert.equal(opts.method, 'GET');
        assert.equal(opts.redirect, 'manual');
        assert.equal(url.origin, fakeOrigin);
        return (await edit(url, opts)) ?? json(fixtureReply(url));
      },
      ...extra,
    }),
  );
}
const request = () => ({ signal: AbortSignal.timeout(5000), previousSequence: null });
test('principal credentials cannot follow redirects or leave the configured origin', async () => {
  for (const unsafe of [
    'https://other.invalid',
    'http://example.invalid',
    'https://example.invalid/private',
    'https://example.invalid?key=fake',
    'https://example.invalid#fragment',
  ]) {
    assert.throws(() => createPaperclipProvider(config(unsafe, { allowedOrigins: [fakeOrigin] })));
  }
  assert.throws(() => createPaperclipProvider(config(fakeOrigin, { companyId: '..' })));
  const noCredential = mocked(() => assert.fail('missing credentials must never reach the wire'), {
    token: () => undefined,
  });
  await assert.rejects(noCredential.snapshot(request()), ProviderAccessDenied);
  let calls = 0;
  const redirected = mocked(() => {
    calls++;
    return new Response(null, { status: 302, headers: { Location: 'https://other.invalid/private' } });
  });
  await assert.rejects(redirected.discover(request().signal), /unsupported response/);
  assert.equal(calls, 1);
  const access = mocked(() => new Response('fictional-token', { status: 403 }));
  await assert.rejects(access.snapshot(request()), ProviderAccessDenied);
  const unavailable = mocked(() => {
    throw new Error('fictional-token');
  });
  await assert.rejects(unavailable.snapshot(request()), (e) => !e.message.includes('fictional-token'));
  const oversize = mocked(
    () => new Response('x'.repeat(1024 * 1024 + 1), { headers: { 'content-type': 'application/json' } }),
  );
  await assert.rejects(oversize.snapshot(request()), /oversized/);
  const partial = mocked((url) =>
    url.pathname.endsWith('/health') ? json({ status: 'ok', commit: 'unknown' }) : undefined,
  );
  await partial.discover(request().signal);
  assert.equal(partial.buildInfo.reportedCommit, null);
  assert.equal(partial.buildInfo.matchesReference, null);
});
test('foreign data, missing scopes, malformed pages and cursor loops cannot replace the last successful evidence', async () => {
  const conditions = ['company', 'missing', 'attention-cursor', 'issue-cursor', 'duplicate', 'malformed'];
  for (const condition of conditions) {
    let invalid = false;
    const adapter = mocked((url) => {
      if (!invalid) return;
      const normal = fixtureReply(url);
      if (condition === 'company' && url.pathname.endsWith('/issues'))
        return json([{ ...normal[0], companyId: 'other-team' }]);
      if (condition === 'missing' && url.pathname.endsWith('/projects')) return json([]);
      if (condition === 'attention-cursor' && url.pathname.endsWith('/attention'))
        return json({ ...normal, nextCursor: '1' });
      if (condition === 'issue-cursor' && url.searchParams.get('afterId') === 'task-b')
        return json([
          { ...normal[0], id: 'task-a' },
          { ...normal[1], id: 'task-b' },
        ]);
      if (condition === 'duplicate' && url.pathname.endsWith('/heartbeat-runs'))
        return json([normal[0], { ...normal[0], status: 'failed' }]);
      if (condition === 'malformed' && url.pathname.endsWith('/attention'))
        return new Response('{"private":"fictional-token"', {
          headers: { 'content-type': 'application/json' },
        });
    });
    await adapter.snapshot(request());
    const before = adapter.evidence;
    invalid = true;
    await assert.rejects(adapter.snapshot(request()), (e) => !e.message.includes('fictional-token'));
    if (condition === 'missing') {
      assert.equal(adapter.evidence, null);
      assert.equal(adapter.deepLink('task', 'task-a'), undefined);
    } else {
      assert.deepEqual(adapter.evidence, before);
      assert.match(adapter.deepLink('task', 'task-a'), /task-a$/);
    }
  }
});

for (const [snapshotMs, withinBudget] of [
  [10000, true],
  [13000, false],
]) {
  test(`controller reconciliation taking ${8000 + snapshotMs}ms ${withinBudget ? 'succeeds' : 'times out'}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const latency = new Map([
      ['/api/health', 8000],
      [`/api/companies/${company}/projects`, snapshotMs],
    ]);
    const options = config(fakeOrigin, {
      fetch: async (url, { signal }) => {
        const ms = latency.get(url.pathname);
        if (ms !== undefined) {
          latency.delete(url.pathname);
          await nextTurn();
          t.mock.timers.tick(ms);
        }
        signal.throwIfAborted();
        return json(fixtureReply(url));
      },
    });
    const starting = startPaperclipController(options);
    if (withinBudget) {
      const host = await starting;
      await host.close();
    } else {
      await assert.rejects(starting, /interrupted/);
    }
    assert.equal(latency.size, 0);
  });
}

test('controller hides stale or denied source data, recovers and expires the paired session', async (t) => {
  const source = await synthetic(t);
  let now = 10;
  const options = config(source.origin, { token: () => 'synthetic-reader' });
  source.fail(403);
  await assert.rejects(startPaperclipController(options), ProviderAccessDenied);
  source.fail(0);
  const host = await startPaperclipController(options, { now: () => now, pollMs: 100 });
  t.after(() => host.close());
  const socket = await connect(host.url);
  t.after(() => socket.close());
  assert.equal((await exchange(socket, { v: 1, op: 'pair', code: host.issuePairingCode() })).op, 'paired');
  const view = { v: 1, op: 'view', bank: 0, page: 0, selectedId: null };
  async function observe(freshness) {
    for (let i = 0; i < 50; i++) {
      const frame = await exchange(socket, view);
      if (frame.freshness === freshness) return frame;
      await delay(60);
    }
    assert.fail(`Controller did not report ${freshness}`);
  }
  const initial = await observe('fresh');
  assert.equal(initial.cells[0].taskId, 'task-a');
  assert.doesNotMatch(JSON.stringify(initial), /synthetic-reader|must-stay-out/);
  source.fail(503);
  assert.deepEqual((await observe('disconnected')).cells, []);
  source.fail(403);
  assert.deepEqual((await observe('unseen')).cells, []);
  now++;
  source.fail(0);
  assert.deepEqual((await observe('fresh')).cells, initial.cells);
  source.fail(503);
  now += 16000;
  const expired = await exchange(socket, view);
  assert.ok(['stale', 'disconnected'].includes(expired.freshness));
  assert.deepEqual(expired.cells, []);
  now += 15 * 60000;
  const ended = once(socket, 'close');
  socket.send(JSON.stringify(view));
  assert.equal((await ended)[0].code, 1008);
  await Promise.all([host.close(), host.close()]);
});

test('host config trusts only the selected origin and an explicit anonymous loopback', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'paperclip-config-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'config.json');
  async function load(origin, extra) {
    await writeFile(
      path,
      JSON.stringify({ ...config(origin), allowedOrigins: ['https://elsewhere.invalid'], ...extra }),
    );
    return readPaperclipConfig(path);
  }
  const local = 'http://127.0.0.1:3100';
  assert.equal(typeof (await load(local, {})).token, 'function');
  const anon = await load(local, { anonymousLoopback: true, token: 'ignored-config-value' });
  assert.equal(anon.token, undefined);
  assert.deepEqual(anon.allowedOrigins, [local]);
  assert.equal(typeof (await load('https://service.invalid', { anonymousLoopback: true })).token, 'function');
});
