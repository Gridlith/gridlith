// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const core = join(root, 'packages/core');
const required = ['LICENSE', 'NOTICE', 'README.md', 'dist/index.d.ts', 'dist/index.js', 'package.json'];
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
import { SCHEMA_VERSION } from '@gridlith/core';
assert.equal(SCHEMA_VERSION, 1);
`;
  writeFileSync(join(consumer, 'consume.mjs'), assertion);
  execFileSync(process.execPath, ['consume.mjs'], { cwd: consumer, env, stdio: 'inherit' });
  writeFileSync(
    join(consumer, 'consume.mts'),
    "import { SCHEMA_VERSION } from '@gridlith/core';\nconst version: 1 = SCHEMA_VERSION;\n",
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
} finally {
  rmSync(staging, { recursive: true, force: true });
}
