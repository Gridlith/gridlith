// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { startPaperclipView } from '../paperclip-serve.mjs';

test('local browser credential is single use, origin-bound and rechecks the source before every read', async (t) => {
  const origin = 'https://example.invalid';
  let authorized = true,
    reads = 0;
  const config = {
    origin,
    allowedOrigins: [origin],
    companyId: 'company',
    companyPrefix: 'TST',
    companyName: 'Company',
    workspaceId: 'desk',
    projects: [
      {
        projectId: 'project',
        workstreamId: 'stream',
        workstreamName: 'Stream',
        ownerId: 'owner',
        goal: 'Observe',
      },
    ],
    token: () => 'source-only',
    fetch: async (url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer source-only');
      assert.equal(init.method, 'GET');
      reads++;
      if (!authorized) return new Response('private diagnostic', { status: 401 });
      const value = url.pathname.endsWith('/health')
        ? { status: 'ok' }
        : url.pathname.endsWith('/projects')
          ? [
              {
                id: 'project',
                companyId: 'company',
                status: 'in_progress',
                archivedAt: null,
                name: 'Authorized track',
              },
            ]
          : url.pathname.endsWith('/attention')
            ? { companyId: 'company', generatedAt: new Date().toISOString(), nextCursor: null, items: [] }
            : [];
      return Response.json(value);
    },
  };
  const view = await startPaperclipView(config);
  t.after(() => view.close());
  const code = new URL(view.issuePairingUrl()).hash.slice(1);
  const post = (path, token, overrides = {}) =>
    fetch(view.origin + path, {
      method: 'POST',
      headers: {
        Origin: view.origin,
        'Sec-Fetch-Site': 'same-origin',
        Authorization: `Bearer ${token}`,
        ...overrides,
      },
    });
  assert.equal((await post('/session/pair', code, { Origin: origin })).status, 403);
  assert.equal(reads, 0);
  const paired = await post('/session/pair', code);
  assert.equal(paired.status, 200);
  const { token } = await paired.json();
  assert.equal((await post('/session/pair', code)).status, 401);
  assert.equal((await post('/session/snapshot', code)).status, 401);
  const snapshot = await post('/session/snapshot', token);
  assert.equal(snapshot.headers.get('cache-control'), 'no-store');
  assert.match(await snapshot.text(), /Authorized track/);
  authorized = false;
  const denied = await post('/session/snapshot', token);
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), /source-only|Authorized track|diagnostic/);
});
