// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { connectLiveView } from '../live-view.mjs';

test('expiry cancels an outstanding read and ignores its result during the next refresh', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const browser = {
    location: { hash: '#pair', pathname: '/' },
    history: { replaceState() {} },
    document: new EventTarget(),
    addEventListener() {},
  };
  for (const [key, value] of Object.entries(browser)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  const reads = [];
  t.mock.method(globalThis, 'fetch', (path, { signal }) => {
    if (path === '/session/pair') return Response.json({ token: 'x'.repeat(43) });
    assert.equal(path, '/session/snapshot');
    const { promise, resolve } = Promise.withResolvers();
    reads.push({ signal, resolve });
    return promise;
  });
  const shown = [];
  const cleared = [];
  const refresh = connectLiveView({
    show: (snapshot) => shown.push(snapshot),
    clear: (message) => cleared.push(message),
  });
  const complete = (read, snapshot) =>
    read.resolve(Response.json({ validUntil: Date.now() + 15000, snapshot }));
  await setImmediate();
  complete(reads[0], 'first');
  await setImmediate();
  assert.deepEqual(shown, ['first']);

  t.mock.timers.tick(10000);
  assert.equal(reads.length, 2);
  t.mock.timers.tick(5000);
  assert.equal(reads[1].signal.aborted, true);
  assert.deepEqual(cleared, ['Refresh to confirm Paperclip access.']);
  assert.equal(reads.length, 3);

  complete(reads[1], 'expired');
  await setImmediate();
  assert.deepEqual(shown, ['first']);
  void refresh();
  assert.equal(reads.length, 3);
  complete(reads[2], 'fresh');
  await setImmediate();
  assert.deepEqual(shown, ['first', 'fresh']);
});
