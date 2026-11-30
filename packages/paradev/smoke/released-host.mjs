// SPDX-License-Identifier: Apache-2.0
// Run inside the disposable container described in README.md.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createParadevProvider } from '@gridlith/paradev';
import { ProviderAccessDenied } from '@gridlith/provider-sdk';

if (process.platform !== 'linux' || process.env.PARADEV_DISPOSABLE_SMOKE !== '1')
  throw new Error('Use the isolated Linux smoke container.');
const root = await mkdtemp(join(tmpdir(), 'workspace-read-'));
const worktree = join(root, 'worktree');
const database = join(root, 'host.db');
const registration = {
  workspaceId: 'workshop',
  principalId: 'observer',
  projectId: randomUUID(),
  paradevWorkspaceId: randomUUID(),
  origin: 'http://127.0.0.1:43219',
};
const env = {
  PATH: '/usr/bin:/bin',
  HOME: root,
  HOST_DB_PATH: database,
  HOST_MIGRATIONS_FOLDER: '/release/share/migrations',
  SUPERSET_HOME_DIR: root,
  PARADEV_HOME_DIR: root,
  SUPERSET_API_URL: 'http://127.0.0.1:9',
  PARADEV_API_URL: 'http://127.0.0.1:9',
  SUPERSET_WEB_URL: 'http://127.0.0.1:9',
  PARADEV_WEB_URL: 'http://127.0.0.1:9',
  ORGANIZATION_ID: randomUUID(),
  AUTH_TOKEN: 'disposable',
  PORT: '43219',
  DO_NOT_TRACK: '1',
};
const signal = () => AbortSignal.timeout(5000);
let credential = randomBytes(32).toString('hex');
const provider = createParadevProvider({ ...registration, token: () => credential });
let child;
let exited;

async function start(key) {
  child = spawn('/release/bin/superset-host', [], {
    cwd: root,
    env: { ...env, HOST_SERVICE_SECRET: key },
    stdio: 'ignore',
  });
  exited = once(child, 'exit');
  const endpoint = new URL('/trpc/workspace.get', registration.origin);
  endpoint.searchParams.set('input', JSON.stringify({ json: { id: registration.paradevWorkspaceId } }));
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Released host exited.');
    try {
      const response = await fetch(endpoint, {
        headers: { Authorization: `Bearer ${key}` },
        signal: signal(),
      });
      await response.body?.cancel();
      if ([200, 404].includes(response.status)) return;
    } catch {
      /* Startup may still be running migrations. */
    }
    await delay(100);
  }
  throw new Error('Released host did not start.');
}

async function stop() {
  if (!child) return;
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  try {
    child.kill('SIGTERM');
    await exited;
  } finally {
    clearTimeout(timer);
    child = undefined;
  }
}

try {
  await mkdir(worktree);
  await start(credential);
  const db = new DatabaseSync(database);
  try {
    const timestamp = Date.now();
    db.prepare('INSERT INTO projects(id,repo_path,name,created_at,updated_at) VALUES(?,?,?,?,?)').run(
      registration.projectId,
      worktree,
      'Workbench',
      timestamp,
      timestamp,
    );
    db.prepare(
      'INSERT INTO workspaces(id,project_id,worktree_path,name,branch,type,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
    ).run(
      registration.paradevWorkspaceId,
      registration.projectId,
      worktree,
      'Sample',
      'main',
      'local',
      timestamp,
      timestamp,
    );
  } finally {
    db.close();
  }

  const expected = {
    id: registration.paradevWorkspaceId,
    projectId: registration.projectId,
    name: 'Sample',
    worktreeExists: true,
  };
  assert.deepEqual(await provider.readWorkspace(signal()), expected);
  assert.deepEqual((await provider.discover(signal())).capabilities, {
    poll: false,
    subscribe: false,
    deepLink: false,
  });
  assert.deepEqual((await provider.snapshot({ signal: signal(), previousSequence: null })).entities, []);
  const otherProject = createParadevProvider({
    ...registration,
    projectId: randomUUID(),
    token: () => credential,
  });
  await assert.rejects(() => otherProject.readWorkspace(signal()), ProviderAccessDenied);
  const configFile = join(root, 'registration.json');
  await writeFile(configFile, JSON.stringify(registration));
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['/consumer/node_modules/@gridlith/paradev/cli.mjs', configFile],
    { env: { ...env, PARADEV_HOST_TOKEN: credential } },
  );
  assert.deepEqual(JSON.parse(stdout), expected);

  const update = await fetch(new URL('/trpc/workspace.update', registration.origin), {
    method: 'POST',
    headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ json: { id: registration.paradevWorkspaceId, name: 'Renamed' } }),
    signal: signal(),
  });
  assert.equal(update.status, 200);
  await update.body?.cancel();
  assert.deepEqual(await provider.readWorkspace(signal()), { ...expected, name: 'Renamed' });
  await stop();
  await assert.rejects(() => provider.readWorkspace(signal()), { message: 'Paradev workspace unavailable.' });
  const replacement = randomBytes(32).toString('hex');
  await start(replacement);
  await assert.rejects(() => provider.readWorkspace(signal()), ProviderAccessDenied);
  credential = replacement;
  assert.deepEqual(await provider.readWorkspace(signal()), { ...expected, name: 'Renamed' });
  console.log(
    'Released host passed workspace discovery, packed CLI read, rename, project isolation, disconnect and credential rotation.',
  );
} finally {
  await stop();
  await rm(root, { recursive: true, force: true });
}
