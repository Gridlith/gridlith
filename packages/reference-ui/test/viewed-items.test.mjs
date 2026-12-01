// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openViewedItems } from '../review/viewed.mjs';

test('independent sessions retain viewed revisions only for the intended viewer and project', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gridlith-views-'));
  t.after(() => rm(home, { force: true, recursive: true }));
  const config = { origin: 'https://example.org', companyId: 'studio', projectId: 'mix', userId: 'one' };
  const a = openViewedItems(config, home);
  const b = openViewedItems(config, home);
  const first = '1'.repeat(64);
  const second = '2'.repeat(64);
  a.onViewed(first);
  b.onViewed(second);
  b.onViewed(first);
  assert.deepEqual(openViewedItems(config, home).viewed, new Set([first, second]));
  for (const scope of [{ userId: 'two' }, { projectId: 'other' }, { companyId: 'other' }]) {
    assert.equal(openViewedItems({ ...config, ...scope }, home).viewed.size, 0);
  }
});
