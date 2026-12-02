// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { refreshLabel, sourceLabel } from '../review/observation-labels.mjs';

test('board refresh and provider observations retain their independent timestamps', () => {
  const now = '2026-02-12T18:43:25Z',
    prior = '2026-02-10T13:12:04.020Z';
  assert.match(refreshLabel(now), /Last successful refresh/);
  assert.notEqual(refreshLabel(now), refreshLabel(prior));
  assert.equal(refreshLabel(null), 'Awaiting first successful refresh');
  const item = { sourceKind: 'codex-thread' };
  assert.match(
    sourceLabel({ codex: { status: 'stale', observedAt: prior } }, item),
    /^Codex activity stale · Source observed/,
  );
  assert.equal(sourceLabel({}, item), 'Codex activity unavailable');
  assert.equal(sourceLabel({}, { inventorySource: 'claude-code' }), 'Claude Code activity unavailable');
  assert.equal(sourceLabel({}, {}), '');
});
