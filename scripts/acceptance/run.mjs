// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { exerciseStandalone } from './standalone.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const core = join(root, 'packages/core');
const required = [
  'LICENSE',
  'NOTICE',
  'README.md',
  'dist/domain.d.ts',
  'dist/domain.js',
  'dist/index.d.ts',
  'dist/index.js',
  'dist/projection.d.ts',
  'dist/projection.js',
  'dist/reducer.d.ts',
  'dist/reducer.js',
  'package.json',
];
const staging = mkdtempSync(join(tmpdir(), 'gridlith-pack-'));

try {
  const home = join(staging, 'home');
  const consumer = join(staging, 'consumer');
  mkdirSync(home);
  mkdirSync(consumer);
  const config = join(home, '.npmrc');
  writeFileSync(config, '');
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    npm_config_cache: join(home, 'cache'),
    npm_config_userconfig: config,
    npm_config_offline: 'true',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
  };

  function pack(flags) {
    const output = execFileSync('npm', ['pack', '--json', '--pack-destination', staging, ...flags], {
      cwd: core,
      env,
      encoding: 'utf8',
    });
    const [archive] = JSON.parse(output);
    assert.equal(archive.name, '@gridlith/core');
    assert.deepEqual(archive.files.map((file) => file.path).sort(), required, 'unexpected tarball files');
    return join(staging, archive.filename);
  }

  pack(['--dry-run']);
  const archive = pack([]);
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  execFileSync('npm', ['install', '--offline', '--ignore-scripts', '--no-package-lock', archive], {
    cwd: consumer,
    env,
    stdio: 'inherit',
  });
  const installed = join(consumer, 'node_modules/@gridlith/core');
  for (const file of ['LICENSE', 'NOTICE']) {
    assert.deepEqual(readFileSync(join(installed, file)), readFileSync(join(root, file)), file);
  }
  const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  assert.equal(manifest.license, 'Apache-2.0');
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies']) {
    assert.equal(Object.keys(manifest[field] ?? {}).length, 0, `unexpected core ${field}`);
  }
  const assertion = `import assert from 'node:assert/strict';
import { SCHEMA_VERSION, getEntities, getFreshness, initialState, reduce, getViewport, projectMatrix, selectAt } from '@gridlith/core';
assert.equal(SCHEMA_VERSION, 1);
const scope = {workspaceId:'demo', providerInstanceId:'fixture'};
const snapshot = {type:'snapshot',schemaVersion:1,scope,complete:true,sequence:0,observedAt:1,entities:[]};
const task = {type:'task',id:'clip',projectId:'project',title:'Sample',status:'running'};
const event = {type:'event',schemaVersion:1,scope,eventId:'first',entityId:task.id,entityType:'task',sequence:1,occurredAt:2,receivedAt:2,kind:'upsert',payload:task};
const state = [snapshot,event,event].reduce(reduce,initialState());
assert.deepEqual(getEntities(state,scope),[task]);
assert.equal(getFreshness(state,scope,3,10),'fresh');
const {snapshot: sessionFixture, scope: studio} = await import('./fixture.mjs');
const projected = projectMatrix(reduce(initialState(),sessionFixture()),studio,{nowMs:100,ttlMs:20});
assert.equal(projected.columns.length,10);
assert.deepEqual(selectAt(getViewport(projected,1,1),1,1),{scope:studio,taskId:'group-1-project-4-task-09'});
`;
  writeFileSync(join(consumer, 'fixture.mjs'), readFileSync(join(root, 'packages/reference-ui/fixture.mjs')));
  writeFileSync(join(consumer, 'consume.mjs'), assertion);
  execFileSync(process.execPath, ['consume.mjs'], { cwd: consumer, env, stdio: 'inherit' });
  writeFileSync(
    join(consumer, 'consume.mts'),
    "import { SCHEMA_VERSION, initialState, reduce, type Snapshot, type ExecutionState } from '@gridlith/core';\nconst version: 1 = SCHEMA_VERSION;\nconst replay = (s: Snapshot): ExecutionState => reduce(initialState(), s);\n",
  );
  execFileSync(
    join(root, 'node_modules/.bin/tsc'),
    ['--module', 'NodeNext', '--strict', '--noEmit', 'consume.mts'],
    {
      cwd: consumer,
      env,
      stdio: 'inherit',
    },
  );
  console.log(
    'Core tarball contents, license notices, offline installation, ESM and TypeScript consumers passed.',
  );
  exerciseStandalone(root, staging, archive, env);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
