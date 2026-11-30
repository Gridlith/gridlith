// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

async function nativeCheck(sourceName, compilerOptions = []) {
  const directory = await mkdtemp(join(tmpdir(), 'gridlith-midi-test-'));
  try {
    const exe = join(directory, 'midi-test');
    const source = fileURLToPath(new URL(sourceName, import.meta.url));
    execFileSync('cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', ...compilerOptions, source, '-o', exe]);
    execFileSync(exe);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test(
  'native receiver preserves MIDI framing across packet boundaries',
  {
    skip: process.platform === 'win32',
  },
  () => nativeCheck('./midi-input.c'),
);

test(
  'native helper returns an owned device to Live and abandons a lost attachment',
  {
    skip: process.platform !== 'darwin',
  },
  () =>
    nativeCheck('./midi-handoff.c', [
      '-Wno-deprecated-declarations',
      '-framework',
      'CoreMIDI',
      '-framework',
      'CoreFoundation',
    ]),
);
