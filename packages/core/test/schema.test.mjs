// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { SCHEMA_VERSION } from '../dist/index.js';

test('the first execution schema has a stable numeric version', () => {
  assert.equal(SCHEMA_VERSION, 1);
});
