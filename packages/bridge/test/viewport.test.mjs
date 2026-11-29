// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { getViewport, initialState, projectMatrix, reduce } from '@gridlith/core';
import { scope, snapshot } from '../../reference-ui/fixture.mjs';
import { createSessionProjector } from '../dist/index.js';

test('the bridge returns the browser task at every pad across both bank axes', () => {
  const state = reduce(initialState(), snapshot());
  const matrix = projectMatrix(state, scope, { nowMs: 100, ttlMs: 30000 });
  const project = createSessionProjector(() => 100);
  const seen = new Set();
  for (const bank of [0, 1]) {
    for (const page of [0, 1]) {
      const viewport = getViewport(matrix, bank, page);
      const cells = project(state, scope, { bank, page, selectedId: null });
      for (const cell of cells) {
        const browser = viewport.columns[cell.column].cells[cell.row];
        assert.equal(cell.taskId, browser.task.id);
        assert.equal(cell.projectId, browser.task.projectId);
        assert.equal(cell.attention, browser.attention?.reason ?? 'none');
        seen.add(cell.taskId);
      }
    }
  }
  assert.equal(seen.size, 100);
  assert.deepEqual(project(state, scope, { bank: 2, page: 0, selectedId: null }), []);
});
