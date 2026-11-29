// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const approved = new Set([
  '0BSD',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MIT',
  'MIT OR Apache-2.0',
  'Apache-2.0 OR MIT',
]);
const inventory = JSON.parse(
  execFileSync('pnpm', ['licenses', 'list', '--recursive', '--json'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  }),
);
const installed = new Set();
for (const [license, entries] of Object.entries(inventory)) {
  for (const entry of entries) {
    installed.add(entry.name);
    if (!approved.has(license.replace(/^\(([^()]+)\)$/, '$1'))) {
      throw new Error(`License review required for ${entry.name}@${entry.versions.join(', ')} (${license})`);
    }
  }
}
const root = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
for (const name of Object.keys({ ...root.dependencies, ...root.devDependencies })) {
  if (!installed.has(name)) throw new Error(`License inventory is missing direct dependency ${name}`);
}
console.log(`Verified license inventory for ${installed.size} installed package names.`);
