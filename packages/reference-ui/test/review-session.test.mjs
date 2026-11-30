// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from '../review/session.mjs';

test('selection previews, stale revisions and replay cannot submit; confirmation is shared', async () => {
  let revision = 'a',
    answered = 0;
  const source = {
    list: async () => [
      { id: 'q', title: 'Choose', revision, options: [{ id: 'x', label: 'First' }], text: 'Question' },
    ],
    answer: async ({ optionId }) => {
      assert.equal(optionId, 'x');
      answered++;
    },
  };
  const session = createSession(source, { openLink: async () => {} });
  await session.refresh();
  const act = (type, more = {}) => session.act({ type, frameKey: session.frame().frameKey, ...more });
  await act('option', { index: 0 });
  assert.equal(answered, 0);
  const old = session.frame().pending.nonce;
  revision = 'b';
  await act('confirm', { nonce: old });
  assert.equal(answered, 0);
  await act('option', { index: 0 });
  await act('confirm', { nonce: old });
  assert.equal(answered, 0);
  const event = { type: 'confirm', nonce: session.frame().pending.nonce, frameKey: session.frame().frameKey };
  await Promise.all([session.act(event), session.act(event)]);
  await session.act(event);
  assert.equal(answered, 1);
  assert.equal(session.frame().receipt.label, 'First');
});
