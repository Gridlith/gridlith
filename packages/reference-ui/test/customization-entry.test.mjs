// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';

test('the off-bank inspected task retains its customization target and color until it closes', async (t) => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { getElementById: () => null },
  });
  t.after(() => (prior ? Object.defineProperty(globalThis, 'document', prior) : delete globalThis.document));
  const { customizationEntry } = await import('../review/customization-client.mjs');
  const selected = { id: 'task-first', color: 0 };
  const frame = {
    selectedId: selected.id,
    items: [selected, { id: 'orphan' }],
    cells: [{ id: 'next-bank' }],
    rows: [{ id: 'row-1' }],
  };
  assert.equal(customizationEntry(frame, 'item', selected.id), selected);
  assert.equal(customizationEntry(frame, 'item', 'orphan'), undefined);
  assert.equal(customizationEntry(frame, 'item', 'next-bank'), frame.cells[0]);
  assert.equal(customizationEntry(frame, 'project', 'row-1'), frame.rows[0]);
  frame.cells.push({ id: selected.id, completing: true });
  assert.equal(customizationEntry(frame, 'item', selected.id), undefined);
});
