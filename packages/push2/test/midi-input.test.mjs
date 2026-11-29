// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('native receiver preserves MIDI framing across packet boundaries', {
  skip: process.platform === 'win32',
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gridlith-midi-input-'));
  try {
    const exe = join(directory, 'midi-input-test');
    const source = fileURLToPath(new URL('./midi-input.c', import.meta.url));
    execFileSync('cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', source, '-o', exe]);
    execFileSync(exe);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
