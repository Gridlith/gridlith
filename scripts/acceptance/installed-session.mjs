// SPDX-License-Identifier: Apache-2.0
// Copied into the clean offline consumer so every import resolves from the packed distribution.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createReplica, createSessionProjector, startBridge } from '@gridlith/bridge';
import { getViewport, projectMatrix, selectAt } from '@gridlith/core';
import { createPaperclipProvider, REFERENCE_COMMIT } from '@gridlith/paperclip';
import { connectSurface } from '@gridlith/push2/client.mjs';
import { noteFor, terminalView } from '@gridlith/push2/surface.mjs';

test('packed Paperclip, bridge, browser projection and Push simulator agree on one read-only task', async (t) => {
  const companyId = 'sample-company',
    projectId = 'project-a',
    taskId = 'task-a',
    stamp = '2026-01-02T00:00:00.000Z';
  const routes = new Map([
    ['/api/health', { status: 'ok', commit: REFERENCE_COMMIT, serverVersion: '0.3.1' }],
    [
      `/api/companies/${companyId}/projects`,
      [
        {
          id: projectId,
          companyId,
          name: 'Sampling',
          status: 'in_progress',
          archivedAt: null,
          updatedAt: stamp,
        },
      ],
    ],
    [
      `/api/companies/${companyId}/issues`,
      [{ id: taskId, projectId, companyId, title: 'Sample audio', status: 'in_progress', updatedAt: stamp }],
    ],
    [`/api/companies/${companyId}/heartbeat-runs`, []],
    [`/api/companies/${companyId}/attention`, { companyId, generatedAt: stamp, items: [], nextCursor: null }],
  ]);
  const seen = new Set();
  const source = createServer((request, response) => {
    const path = new URL(request.url, 'http://127.0.0.1').pathname;
    if (request.method !== 'GET' || request.headers.authorization || !routes.has(path)) {
      response.writeHead(403).end();
      return;
    }
    seen.add(path);
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(routes.get(path)));
  });
  source.listen(0, '127.0.0.1');
  await once(source, 'listening');
  t.after(() => {
    source.closeAllConnections();
    return new Promise((resolve) => source.close(resolve));
  });
  const origin = `http://127.0.0.1:${source.address().port}`;
  const provider = createPaperclipProvider({
    origin,
    allowedOrigins: [origin],
    companyId,
    companyPrefix: 'SMPL',
    companyName: 'Sample company',
    workspaceId: 'studio',
    projects: [
      {
        projectId,
        workstreamId: 'stream-a',
        workstreamName: 'Sound design',
        ownerId: 'operator',
        goal: 'Prepare a sound sample',
      },
    ],
    now: () => 100,
  });
  const replica = await createReplica({
    provider,
    scope: provider.scope,
    principal: 'operator',
    cacheDirectory: 'replica',
    now: () => 100,
  });
  await replica.sync();
  const bridge = await startBridge({ replica, project: createSessionProjector(() => 100) });
  t.after(() => bridge.close());
  const browser = getViewport(projectMatrix(replica.state, provider.scope, { nowMs: 100, ttlMs: 30000 }));
  assert.deepEqual(selectAt(browser, 0, 0), { scope: provider.scope, taskId });
  let frame;
  const client = connectSurface({
    address: bridge.url,
    code: bridge.issuePairingCode(),
    onFrame: (value) => {
      frame = value;
    },
  });
  t.after(() => client.stop());
  async function until(predicate) {
    for (let i = 0; i < 200; i++) {
      if (predicate()) return;
      await wait(20);
    }
    assert.fail('Timed out waiting for the paired viewport');
  }
  await until(() => frame?.cells.length === 1);
  assert.deepEqual([...seen].sort(), [...routes.keys()].sort());
  assert.equal(frame.freshness, 'fresh');
  const cell = frame.cells[0],
    browserCell = browser.columns[0].cells[0];
  assert.equal(cell.taskId, browserCell.task.id);
  assert.equal(cell.projectId, projectId);
  assert.equal(cell.status, 'running');
  client.press(noteFor(cell.row, cell.column));
  await until(() => frame?.selectedId === taskId);
  assert.match(terminalView(frame), /\*Sample au/);
});
