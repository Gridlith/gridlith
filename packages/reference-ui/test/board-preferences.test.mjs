// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openBoardPreferences } from '../review/board-preferences.mjs';
import { createSession } from '../review/session.mjs';

const task = (id, projectId) => ({
  id,
  projectId,
  status: 'review',
  options: [{ id: 'go', label: 'Proceed' }],
  title: `Task ${id}`,
  text: 'Review the task',
  revision: 'r1',
});
const projects = [
  { id: 'a', name: 'First' },
  { id: 'b', name: 'Second' },
];

test('surface actions color tasks and projects by identity, compact rows, protect confirms and undo locally', async () => {
  const items = [task('one', 'a'), task('two', 'b')];
  const session = createSession(
    { listSnapshot: async () => ({ projects, items }), answer: () => assert.fail('source write') },
    {},
  );
  const frame = () => session.frame();
  const act = (type, other = {}) => session.act({ type, frameKey: frame().frameKey, ...other });
  await session.refresh();
  const stale = frame().frameKey;
  await act('setColor', { target: 'project', id: 'a', color: 0 });
  assert.equal(frame().cells[0].color, 0);
  assert.equal(frame().rows[0].color, 0);
  await act('setColor', { target: 'item', id: 'one', color: 27 });
  assert.equal(frame().items[0].color, 27);
  await act('setColor', { target: 'item', id: 'one', color: 28 });
  assert.equal(frame().cells[0].color, 27);
  await act('setColor', { target: 'item', id: 'one', color: null });
  assert.equal(frame().cells[0].color, 0);
  await act('option', { index: 0 });
  assert.ok(frame().pending);
  await act('dismiss', { target: 'item', id: 'one' });
  assert.equal(frame().selectedId, 'one');
  assert.ok(frame().pending);
  assert.deepEqual(frame().dismissed, []);
  await act('cancel');
  await act('dismiss', { target: 'item', id: 'one' });
  assert.equal(frame().selectedId, null);
  assert.equal(frame().pending, null);
  assert.deepEqual(
    frame().rows.map((r) => r.id),
    ['b'],
  );
  assert.deepEqual(frame().dismissed, [{ target: 'item', id: 'one', label: 'Task one' }]);
  await act('next');
  assert.equal(frame().selectedId, 'two');
  await act('restore', { target: 'item', id: 'one', frameKey: stale });
  assert.deepEqual(
    frame().cells.map((c) => c.id),
    ['two'],
  );
  await act('undo');
  assert.equal(frame().cells[0].color, 0);
  assert.equal(frame().selectedId, 'two');
  await act('dismiss', { target: 'project', id: 'a' });
  items.push(task('three', 'a'));
  await session.refresh();
  assert.deepEqual(
    frame().cells.map((c) => c.id),
    ['two'],
  );
  await act('restore', { target: 'project', id: 'a' });
  assert.deepEqual(
    frame().cells.map((c) => [c.id, c.color]),
    [
      ['one', 0],
      ['three', 0],
      ['two', undefined],
    ],
  );
  await act('undo');
  assert.deepEqual(
    frame().cells.map((c) => c.id),
    ['two'],
  );
});

test('dismissal, color and undo survive restart; scoped concurrent operators cannot overwrite a newer change', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gridlith-board-prefs-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = {
    scope: 'project',
    projectId: 'p',
    companyId: 'co',
    userId: 'user',
    origin: 'http://127.0.0.1:2345',
  };
  const p = openBoardPreferences(config, home);
  const q = openBoardPreferences(config, home);
  const set = { type: 'setColor', target: 'item', id: 'one', color: 12 };
  assert.equal(p.apply(set, 0), true);
  assert.equal(q.apply({ ...set, color: 7 }, 0), false);
  assert.equal(q.apply({ type: 'dismiss', target: 'item', id: 'one' }, 1, 'Task one'), true);
  p.close();
  q.close();
  const reopened = openBoardPreferences(config, home);
  assert.equal(reopened.read().dismissed[0].label, 'Task one');
  assert.equal(reopened.apply({ type: 'undo' }, 2), true);
  assert.equal(reopened.read().dismissed.length, 0);
  assert.equal(reopened.read().item.get('one').color, 12);
  assert.equal(reopened.apply({ type: 'undo' }, 3), true);
  assert.equal(reopened.read().canUndo, false);
  reopened.close();
  for (const field of ['projectId', 'companyId', 'userId', 'origin']) {
    const separate = openBoardPreferences({ ...config, [field]: 'elsewhere' }, home);
    assert.equal(separate.read().rev, 0);
    separate.close();
  }
  if (process.getuid) {
    const directory = join(home, 'Library', 'Application Support', 'Gridlith', 'preferences');
    for (const file of await readdir(directory))
      assert.equal((await stat(join(directory, file))).mode & 0o077, 0);
  }
});

test('preferences can target the inspected item after banking away but reject unrelated off-screen items', async () => {
  const items = Array.from({ length: 9 }, (_, n) => task(String(n), 'a'));
  const session = createSession({ list: async () => items }, {});
  await session.refresh();
  const act = (type, params = {}) => session.act({ type, ...params, frameKey: session.frame().frameKey });
  await act('bank', { delta: 1 });
  assert.deepEqual(
    session.frame().cells.map((c) => c.id),
    ['8'],
  );
  assert.equal(session.frame().selectedId, '0');
  await act('dismiss', { target: 'item', id: '1' });
  assert.equal(session.frame().dismissed.length, 0);
  await act('setColor', { target: 'item', id: '0', color: 4 });
  assert.equal(session.frame().items.find((i) => i.id === '0').color, 4);
  await act('dismiss', { target: 'item', id: '0' });
  assert.equal(session.frame().dismissed[0].id, '0');
  assert.equal(session.frame().selectedId, null);
});
