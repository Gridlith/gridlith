// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { portfolioSources, startPortfolioView } from '../portfolio-serve.mjs';
import { portfolioFixture } from './portfolio-fixture.mjs';

test('mixed source authority, private host handles, collisions and recovery are independent per reader', async (t) => {
  const fixture = await portfolioFixture();
  t.after(() => fixture.close());
  const sources = portfolioSources(fixture.config, fixture.env);
  const host = await startPortfolioView(sources);
  t.after(() => host.close());
  const pair = new URL(host.issuePairingUrl());
  assert.equal(pair.pathname, '/portfolio');
  const post = (path, token) =>
    fetch(host.origin + path, {
      method: 'POST',
      headers: { Origin: host.origin, 'Sec-Fetch-Site': 'same-origin', Authorization: `Bearer ${token}` },
    });
  const paired = await (await post('/session/pair', pair.hash.slice(1))).json();
  assert.deepEqual(
    paired.sources.map((s) => Object.keys(s).sort()),
    sources.map(() => ['id', 'kind', 'label']),
  );
  assert.equal((await post('/session/pair', pair.hash.slice(1))).status, 401);
  const read = (key) => post(`/session/source/${key}`, paired.token);
  assert.equal((await read('desk?url=https://example.invalid')).status, 404);
  assert.equal((await read('unknown')).status, 404);
  assert.deepEqual(
    fixture.controls.map((s) => s.calls),
    [0, 0, 0],
  );
  fixture.env[fixture.config.sources[0].tokenEnv] = 'different-principal';
  const [east, west, desk] = await Promise.all(
    ['east', 'west', 'desk'].map(async (key) => (await read(key)).json()),
  );
  assert.equal(
    east.snapshot.entities.find((e) => e.type === 'task').id,
    west.snapshot.entities.find((e) => e.type === 'task').id,
  );
  assert.notDeepEqual(east.snapshot.scope, west.snapshot.scope);
  assert.deepEqual(Object.keys(desk).sort(), ['validUntil', 'workspaceName']);
  assert.equal(desk.workspaceName, 'Orchid workspace');
  for (const secret of [
    ...Object.values(fixture.env),
    fixture.config.sources[2].settings.paradevWorkspaceId,
    '/tmp/source-handle',
    ...fixture.config.sources.map((s) => s.settings.origin),
    'sourceUrl',
    'externalId',
  ])
    assert.ok(!JSON.stringify([paired, east, west, desk]).includes(secret));
  fixture.controls[0].status = 403;
  fixture.controls[2].status = 503;
  assert.equal((await read('east')).status, 403);
  assert.equal((await read('west')).status, 200);
  assert.equal((await read('desk')).status, 503);
  fixture.controls[0].status = 200;
  assert.equal((await read('east')).status, 200);
  assert.ok(fixture.controls.every((s) => !s.badCredential));
});

test('configuration rejects colocation mistakes and inline credentials before pairing or source reads', async (t) => {
  const fixture = await portfolioFixture();
  t.after(() => fixture.close());
  for (const change of [
    (s) => {
      s[1].id = s[0].id;
    },
    (s) => {
      s[1].settings = s[0].settings;
    },
    (s) => {
      s[1].tokenEnv = s[0].tokenEnv;
    },
    (s) => {
      s[0].tokenEnv = 'UNRELATED_SECRET';
    },
    (s) => {
      s[0].settings.token = 'inline';
    },
  ]) {
    const conf = structuredClone(fixture.config);
    change(conf.sources);
    assert.throws(() => portfolioSources(conf, fixture.env), /configuration/);
  }
  assert.ok(fixture.controls.every((s) => s.calls === 0));
});
