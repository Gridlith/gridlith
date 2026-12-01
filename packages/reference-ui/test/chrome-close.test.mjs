// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../../../packaging/macos/ChromeReview.js', import.meta.url), 'utf8');
const address = 'http://127.0.0.1:3100/EX/issues/Review-1';
const github = 'https://github.com/example/repository/pull/42';

function fixture(groups, { running = true, beforeClose = () => {} } = {}) {
  const windows = groups.map((rows, i) => {
    const tabs = () => rows.map((row) => ({ id: () => row[0], url: () => row[1] }));
    tabs.byId = (id) => tabs().find((t) => t.id() === id);
    tabs.whose = ({ id, url }) => [
      {
        close() {
          beforeClose(rows);
          const index = rows.findIndex((row) => row[0] === id && row[1] === url);
          if (index < 0) throw Error('Tab changed');
          rows.splice(index, 1);
        },
      },
    ];
    return { id: () => String(i + 1), mode: () => 'normal', tabs };
  });
  const collection = () => windows;
  Object.assign(collection, windows);
  Object.defineProperty(collection, 'length', { value: windows.length });
  collection.byId = (id) => windows.find((w) => w.id() === id);
  const run = runInNewContext(`${script}\nrun`, {
    Application: () => ({ running: () => running, windows: collection }),
  });
  return (...args) => run(args);
}

test('close tracks the selected Chrome tab after a move and preserves other matches', () => {
  const first = [['7', github]],
    moved = [['3', `${github}/files`]];
  const run = fixture([first, moved]);
  assert.equal(run('closeProbe', github), '');
  assert.equal(run('closeKnown', github, '1', '3'), 'closed');
  assert.deepEqual(first, [['7', github]]);
  assert.deepEqual(moved, []);
  assert.equal(run('closeKnown', github, '1', '3'), '');
});

test('unique fallback rechecks the Paperclip URL, window, and tab at the mutation', () => {
  const rows = [
    ['7', `${address}#latest`],
    ['8', address.toLowerCase()],
  ];
  const run = fixture([rows]);
  assert.deepEqual(JSON.parse(run('closeProbe', address)), { original: '1', window: '1', tab: '7' });
  assert.equal(run('closeUnique', address, '2', '7', '1'), '');
  assert.equal(run('closeUnique', address, '1', '7', '2'), '');
  rows.push(['9', address]);
  assert.equal(run('closeUnique', address, '1', '7', '1'), '');
  rows.pop();
  assert.equal(run('closeUnique', address, '1', '7', '1'), 'closed');
  assert.deepEqual(rows, [['8', address.toLowerCase()]]);
});

test('changed target and unavailable Chrome fail closed', () => {
  const rows = [['7', address]];
  const run = fixture([rows], {
    beforeClose: (tabs) => {
      tabs[0][1] = `${address}-new`;
    },
  });
  assert.throws(() => run('closeKnown', address, '', '7'), /Tab changed/);
  assert.deepEqual(rows, [['7', `${address}-new`]]);
  assert.equal(run('closeKnown', address, '', '7'), '');
  assert.equal(fixture([rows], { running: false })('closeProbe', address), '');
});
