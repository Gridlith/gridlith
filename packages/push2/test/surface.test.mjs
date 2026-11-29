// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createReplica, createSessionProjector, startBridge } from '../../bridge/dist/index.js';
import { getViewport, initialState, projectMatrix, reduce, selectAt } from '../../core/dist/index.js';
import { scope, snapshot } from '../../reference-ui/fixture.mjs';
import { bridgeAddress, connectSurface } from '../client.mjs';
import { midiSurface, userPort } from '../midi.mjs';
import { cellForNote, noteFor, padColors, readViewport, terminalView } from '../surface.mjs';

const example = {
  v: 1,
  op: 'viewport',
  bank: 0,
  page: 0,
  selectedId: null,
  freshness: 'fresh',
  sequence: 1,
  cells: [
    {
      row: 7,
      column: 0,
      taskId: 'stable',
      projectId: 'project',
      label: 'Demo',
      status: 'done',
      attention: 'none',
    },
  ],
};
test('official corner notes, color palette, fresh selections, stale pads and MIDI reattachment', () => {
  assert.equal(noteFor(7, 0), 36);
  assert.equal(noteFor(0, 7), 99);
  assert.equal(padColors(example)[0], 126);
  assert.equal(cellForNote(example, 36).taskId, 'stable');
  assert.equal(cellForNote({ ...example, freshness: 'stale' }, 36), null);
  assert.equal(cellForNote(example, 99), null);
  assert.equal(terminalView(example).split('\n').length, 9);
  const written = [],
    pressed = [];
  const attach = () =>
    midiSurface({
      send: (...bytes) => written.push(bytes),
      onPress: (n) => pressed.push(n),
      onMove: (bank, page) => pressed.push([bank, page]),
    });
  const first = attach();
  first.render(example);
  first.render(example);
  assert.equal(written.length, 64);
  const fresh = attach();
  fresh.render(example);
  assert.equal(written.length, 128);
  fresh.input(36);
  fresh.input(35);
  fresh.navigation(44);
  fresh.navigation(47);
  fresh.navigation(48);
  assert.deepEqual(pressed, [36, [-1, 0], [0, 1]]);
  fresh.render(null);
  assert.deepEqual(written.at(-1), [36, 0]);
  assert.throws(() => userPort('Ableton Push 2 Live Port'));
  assert.equal(userPort('Ableton Push 2 User Port'), 'Ableton Push 2 User Port');
  assert.throws(() => readViewport({ ...example, cells: [...example.cells, ...example.cells] }));
  assert.throws(() => bridgeAddress('ws://example.invalid:9000/v1'));
  assert.throws(() => bridgeAddress('ws://127.0.0.1:9000/v1?code=example'));
});
test('pair, select, bank and resume a real bridge without changing provider state', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gridlith-surface-'));
  const seed = snapshot();
  const provider = {
    async discover() {
      return { protocolVersion: 1, scope, capabilities: { poll: false, subscribe: false, deepLink: false } };
    },
    async snapshot() {
      return seed;
    },
  };
  const replica = await createReplica({
    scope,
    provider,
    principal: 'operator',
    cacheDirectory: dir,
    now: () => 100,
  });
  await replica.sync();
  const bridge = await startBridge({ replica, project: createSessionProjector(() => 100) });
  let view;
  let ends = 0;
  const client = connectSurface({
    address: bridge.url,
    code: bridge.issuePairingCode(),
    pollMs: 120,
    retryMs: 25,
    onFrame: (v) => {
      view = v;
    },
    onEnd: () => ends++,
  });
  t.after(async () => {
    client.stop();
    await bridge.close();
    await rm(dir, { recursive: true, force: true });
  });
  async function until(predicate) {
    for (let i = 0; i < 200; i++) {
      if (predicate()) return;
      await wait(15);
    }
    assert.fail('Timed out waiting for client state');
  }
  // Enter and pad presses before the first reply must leave the pending pairing alone.
  client.press(noteFor(0, 0));
  assert.equal(view, undefined);
  await until(() => view?.cells.length === 64);
  assert.equal(view.selectedId, null);
  const browser = projectMatrix(reduce(initialState(), seed), scope, { nowMs: 100, ttlMs: 100 });
  for (const cell of view.cells)
    assert.equal(selectAt(getViewport(browser), cell.column, cell.row).taskId, cell.taskId);
  const target = view.cells[3];
  client.press(noteFor(target.row, target.column));
  await until(() => view?.selectedId === target.taskId);
  client.move(1, 1);
  assert.equal(view, null);
  await until(() => view?.bank === 1 && view.page === 1);
  assert.equal(view.cells.length, 4);
  client.suspend();
  assert.equal(view, null);
  client.press(36);
  await until(() => view?.bank === 1 && view.page === 1);
  assert.equal(view.selectedId, target.taskId);
  assert.equal(view.sequence, 1);
  assert.equal(ends, 0);
  let denied = false;
  const rejected = connectSurface({
    address: bridge.url,
    code: 'invalid',
    onFrame: () => {},
    onEnd: () => {
      denied = true;
    },
  });
  t.after(() => rejected.stop());
  await until(() => denied);
});
