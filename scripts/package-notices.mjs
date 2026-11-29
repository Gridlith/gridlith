// SPDX-License-Identifier: Apache-2.0
import { copyFile } from 'node:fs/promises';

for (const name of ['LICENSE', 'NOTICE']) {
  await copyFile(new URL(`../${name}`, import.meta.url), name);
}
