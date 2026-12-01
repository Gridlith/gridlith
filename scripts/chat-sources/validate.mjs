// SPDX-License-Identifier: Apache-2.0
import { readFile, stat } from 'node:fs/promises';
import { externalInventorySnapshot } from '../../packages/reference-ui/review/chat-inventory.mjs';

const file = process.argv[2];
if ((await stat(file)).size > 32 * 1024 * 1024) throw Error('Inventory exceeds the supported size');
externalInventorySnapshot(JSON.parse(await readFile(file, 'utf8')), []);
