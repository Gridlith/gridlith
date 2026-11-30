// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

function outputs(modules) {
  return modules.flatMap((name) => [`dist/${name}.js`, `dist/${name}.d.ts`]);
}
const packages = {
  'provider-sdk': outputs(['index']),
  bridge: outputs(['demo', 'index', 'replica', 'server', 'viewport']),
  paperclip: ['host.mjs', 'controller-cli.mjs', ...outputs(['client', 'index', 'mapping'])],
  paradev: ['cli.mjs', ...outputs(['index'])],
  push2: ['cli.mjs', 'client.mjs', 'coremidi.c', 'midi-input.h', 'midi.mjs', 'surface.mjs'],
};

/** Exercise the distributable artifacts in a second consumer, independent of the core-only consumer. */
export function exerciseStandalone(root, staging, coreArchive, cleanEnv) {
  const env = { ...cleanEnv, npm_config_cache: join(staging, 'standalone-cache') };
  const consumer = join(staging, 'standalone');
  mkdirSync(consumer);
  writeFileSync(join(consumer, 'package.json'), '{"private":true,"type":"module"}');
  const archives = [coreArchive];
  for (const name of Object.keys(packages)) {
    const tarball = join(staging, `${name}.tgz`);
    // pnpm rewrites workspace: references to package versions during packing.
    execFileSync('pnpm', ['pack', '--out', tarball], {
      cwd: join(root, 'packages', name),
      env,
      stdio: 'pipe',
    });
    archives.push(tarball);
  }
  // Stage the transport already installed from the verified workspace lockfile.
  const fromBridge = createRequire(join(root, 'packages/bridge/package.json'));
  const transport = dirname(fromBridge.resolve('ws/package.json'));
  const [ws] = JSON.parse(
    execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', staging], {
      cwd: transport,
      env,
      encoding: 'utf8',
    }),
  );
  const wsVersion = JSON.parse(readFileSync(join(root, 'packages/bridge/package.json'), 'utf8')).dependencies
    .ws;
  assert.equal(ws.name, 'ws');
  assert.equal(ws.version, wsVersion);
  archives.push(join(staging, ws.filename));
  execFileSync('npm', ['install', '--offline', '--ignore-scripts', '--no-package-lock', ...archives], {
    cwd: consumer,
    env,
    stdio: 'inherit',
  });
  // Enumerate the complete installed dependency tree, including transitive packages.
  const installedRoot = realpathSync(consumer);
  const installed = execFileSync('npm', ['ls', '--all', '--parseable'], {
    cwd: consumer,
    env,
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
    .filter((path) => path !== installedRoot)
    .sort();
  assert.deepEqual(
    installed,
    ['ws', '@gridlith/core', ...Object.keys(packages).map((name) => `@gridlith/${name}`)]
      .map((name) => join(installedRoot, 'node_modules', name))
      .sort(),
    'unexpected standalone runtime dependency',
  );
  for (const [name, files] of Object.entries(packages)) {
    const dir = join(consumer, 'node_modules/@gridlith', name);
    const entries = readdirSync(dir, { recursive: true, withFileTypes: true });
    const actual = entries
      .filter((e) => !e.isDirectory())
      .map((e) => join(e.parentPath, e.name).slice(dir.length + 1));
    assert.deepEqual(
      actual.sort(),
      ['LICENSE', 'NOTICE', 'README.md', 'package.json', ...files].sort(),
      `${name} installed contents`,
    );
    for (const notice of ['LICENSE', 'NOTICE'])
      assert.deepEqual(readFileSync(join(dir, notice)), readFileSync(join(root, notice)));
  }
  execFileSync(join(consumer, 'node_modules/.bin/gridlith-push2'), ['--help'], {
    cwd: consumer,
    env,
    stdio: 'inherit',
  });
  execFileSync(join(consumer, 'node_modules/.bin/gridlith-paradev'), ['--help'], {
    cwd: consumer,
    env,
    stdio: 'inherit',
  });
  execFileSync(join(consumer, 'node_modules/.bin/gridlith-paperclip-controller'), ['--help'], {
    cwd: consumer,
    env,
    stdio: 'inherit',
  });
  copyFileSync(new URL('./installed-session.mjs', import.meta.url), join(consumer, 'installed-session.mjs'));
  execFileSync(process.execPath, ['--test', 'installed-session.mjs'], {
    cwd: consumer,
    env,
    stdio: 'inherit',
  });
  execFileSync(
    process.execPath,
    ['--test', 'packages/paperclip/test/paperclip.test.mjs', 'packages/push2/test/surface.test.mjs'],
    { cwd: root, env, stdio: 'inherit' },
  );
}
