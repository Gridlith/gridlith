// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCodexOpenCatalog } from '../review/codex-open-catalog.mjs';

const id = (i) => `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`;
test('open catalog joins loaded IDs to scoped top-level metadata without retaining previews', async () => {
  const row = (n) => ({
    id: id(n),
    ephemeral: false,
    status: { type: 'idle' },
    name: 'Example',
    updatedAt: 10,
    preview: 'unrelated',
  });
  const sample = createCodexOpenCatalog({
    now: () => 10000,
    connect: async () => ({
      async rpc(method, args) {
        if (method === 'thread/loaded/list') return { data: [id(1), id(2), id(4)] };
        assert.equal(args.currentAccountOnly, true);
        assert.equal(args.archived, false);
        if (!args.cursor) return { data: [row(3)], nextCursor: 'next' };
        return { data: [row(1), { ...row(4), parentThreadId: id(7) }] };
      },
      close() {},
    }),
  });
  const result = await sample();
  assert.deepEqual(result.chats, [
    {
      id: id(1),
      source: 'codex',
      title: 'Example',
      updatedAt: new Date(10000).toISOString(),
      state: 'idle',
      open: true,
    },
  ]);
});
test('unavailable owner and genuinely empty loaded set have distinct results', async () => {
  const offline = createCodexOpenCatalog({
    connect: async () => {
      throw Error('unavailable');
    },
  });
  assert.equal(await offline(), null);
  const empty = createCodexOpenCatalog({
    connect: async () => ({ rpc: async () => ({ data: [] }), close() {} }),
  });
  assert.deepEqual((await empty()).chats, []);
});
