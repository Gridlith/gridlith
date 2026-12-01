// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { createReviewSource } from '../review.mjs';

function fixture() {
  const issue = (id, status = 'todo') => ({
    id,
    companyId: 'company',
    projectId: 'project',
    identifier: `TEST-${id.length}`,
    title: id.toUpperCase(),
    description: `Review ${id}`,
    status,
  });
  const interaction = (id, createdAt) => ({
    id,
    issueId: 'alpha',
    companyId: 'company',
    kind: 'ask_user_questions',
    addresseeUserId: 'reviewer',
    status: 'pending',
    createdAt,
    payload: {
      version: 1,
      questions: [
        {
          id: 'q',
          selectionMode: 'single',
          prompt: 'Which sample?',
          options: [{ id: 'one', label: 'Sample' }],
        },
      ],
    },
  });
  const rows = [
    issue('alpha'),
    issue('bravo', 'done'),
    issue('charlie', 'in_review'),
    issue('delta', 'cancelled'),
  ];
  const state = {
    rows,
    questions: [interaction('new', '2026-02-01'), interaction('old', '2026-01-01')],
    role: 'operator',
    posts: [],
    hidden: new Set(),
    reads: [],
  };
  const config = {
    scope: 'project',
    companyId: 'company',
    projectId: 'project',
    userId: 'reviewer',
    origin: 'https://board.example.test',
    token: 'synthetic',
    fetch: async (url, req) => {
      const { pathname, searchParams } = new URL(url);
      assert.equal(req.headers.Authorization, 'Bearer synthetic');
      assert.equal(req.redirect, 'error');
      if (req.method === 'GET') state.reads.push(pathname);
      if (pathname.endsWith('/cli-auth/me'))
        return Response.json({
          source: 'board_key',
          userId: 'reviewer',
          companyIds: ['company'],
          memberships: [{ companyId: 'company', membershipRole: state.role }],
        });
      if (pathname === '/api/projects/project')
        return Response.json({ id: 'project', companyId: 'company', name: 'Review backlog' });
      if (pathname === '/api/companies/company/issues') {
        assert.equal(searchParams.get('projectId'), 'project');
        assert.equal(searchParams.has('view'), false);
        assert.equal(searchParams.get('sortField'), 'id');
        const cursor = searchParams.get('afterId');
        const start = cursor ? rows.findIndex((row) => row.id === cursor) + 1 : 0;
        const data = rows.slice(start, start + 2);
        const more = start + 2 < rows.length;
        if (state.pageFailure && cursor) return new Response(null, { status: 500 });
        return Response.json(data, {
          headers: state.noHeaders
            ? {}
            : {
                'x-paperclip-has-more': String(more),
                ...(more ? { 'x-paperclip-next-after-id': state.badCursor ? 'wrong' : data.at(-1).id } : {}),
              },
        });
      }
      const [, , , id, action, question, verb] = pathname.split('/');
      if (state.hidden.has(id)) return new Response(null, { status: 404 });
      const row = rows.find((task) => task.id === id);
      assert.ok(row);
      if (!action) return Response.json(row);
      assert.equal(action, 'interactions');
      if (!verb) return Response.json(id === 'alpha' ? state.questions : []);
      assert.equal(verb, 'respond');
      const q = state.questions.find((entry) => entry.id === question);
      assert.equal(q.issueId, id);
      const body = JSON.parse(req.body);
      state.posts.push({ id, question, body });
      Object.assign(q, {
        status: 'answered',
        resolvedByUserId: 'reviewer',
        resolvedAt: '2026-02-02T00:00:00Z',
        result: body,
      });
      return Response.json(q);
    },
  };
  return { state, config, source: createReviewSource(config) };
}

test('project snapshots preserve task identity and verify completion independently from disappearance', async () => {
  const { state, source } = fixture();
  const snap = await source.listSnapshot();
  assert.deepEqual(snap.projects, [{ id: 'project', name: 'Review backlog' }]);
  assert.deepEqual(snap.completedIds, ['bravo']);
  assert.deepEqual(
    snap.items.map((item) => item.id),
    ['alpha', 'charlie'],
  );
  const [first, plain] = snap.items;
  assert.equal(first.interactionId, 'old');
  assert.equal(first.needsAttention, true);
  assert.equal(plain.needsAttention, false);
  assert.deepEqual(first.options, [{ id: 'one', label: 'Sample' }]);
  assert.equal(plain.text, 'Review charlie');
  assert.deepEqual(plain.options, []);
  assert.equal(plain.sourceUrl, 'https://board.example.test/TEST/issues/charlie');
  const intent = {
    id: first.id,
    revision: first.revision,
    interactionId: first.interactionId,
    optionId: 'one',
    confirmed: true,
  };
  await assert.rejects(source.answer({ ...intent, interactionId: 'new' }));
  await assert.rejects(source.answer({ ...intent, id: 'charlie' }));
  await assert.rejects(source.answer({ ...intent, confirmed: false }));
  const receipt = await source.answer(intent);
  assert.equal(receipt.id, 'alpha');
  assert.equal(receipt.receiptId, 'old');
  assert.deepEqual(await source.readReceipt(intent), receipt);
  assert.deepEqual(
    state.posts.map(({ id, question }) => [id, question]),
    [['alpha', 'old']],
  );
  const [next] = await source.list();
  assert.equal(next.id, 'alpha');
  assert.equal(next.taskRevision, first.taskRevision);
  assert.equal(next.interactionId, 'new');
  assert.notEqual(next.revision, first.revision);
  state.rows[2].assigneeUserId = 'reviewer';
  assert.equal((await source.list()).find((item) => item.id === 'charlie').needsAttention, true);
  state.rows.splice(2, 1);
  state.rows[0].status = 'cancelled';
  const empty = await source.listSnapshot();
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.completedIds, ['bravo']);
  assert.deepEqual(empty.projects, snap.projects);
});

test('invalid paging, denied reads and scope changes fail without emitting partial completion', async () => {
  for (const change of [
    (s) => {
      s.pageFailure = true;
    },
    (s) => {
      s.noHeaders = true;
    },
    (s) => {
      s.badCursor = true;
    },
    (s) => s.hidden.add('charlie'),
    (s) => {
      s.rows[2].projectId = 'foreign';
    },
    (s) => {
      s.rows[2].id = 'alpha';
    },
    (s) => {
      s.role = 'unknown';
    },
  ]) {
    const { state, source } = fixture();
    change(state);
    await assert.rejects(source.listSnapshot());
    assert.deepEqual(state.posts, []);
  }
});
test('read-only project member sees the task without ability to submit an answer', async () => {
  const { state, source, config } = fixture();
  assert.throws(() => createReviewSource({ ...config, scope: undefined }));
  assert.throws(() => createReviewSource({ ...config, issueId: 'alpha' }));
  state.role = 'viewer';
  const [card] = await source.list();
  assert.equal(card.id, 'alpha');
  assert.deepEqual(card.options, []);
  await assert.rejects(
    source.answer({ id: card.id, revision: card.revision, optionId: 'one', confirmed: true }),
  );
  assert.deepEqual(state.posts, []);
});

test('only a canonical PR in the importer envelope supplies a primary destination', async () => {
  const { source, state } = fixture();
  const task = state.rows[0];
  const url = 'https://github.com/example/widgets/pull/12';
  const marker = `gridlith-review-${'a'.repeat(64)}`;
  task.description = `${url}\n\n${marker}`;
  const [card] = await source.list();
  assert.equal(card.primaryUrl, url);
  assert.equal(card.sourceUrl, 'https://board.example.test/TEST/issues/alpha');
  const malformed = [
    url,
    `${url}\n\ngridlith-review-x`,
    `Read ${url}\n\n${marker}`,
    ...[
      'https://github.com@other.test/example/widgets/pull/12',
      'https://github.com/example/../pull/12',
      'https://github.com/example/widgets/pull/12?token=removed',
      'https://github.com/example/widgets/pull/12#open',
      'https://github.com/example/widgets/issues/12',
      'https://other.test/example/widgets/pull/12',
      'file:///tmp/file',
      'https://github.com/example/widgets/pull/00',
    ].map((value) => `${value}\n\n${marker}`),
    `${url}\n\n${marker}\nextra`,
  ];
  for (const description of malformed) {
    task.description = description;
    const [ordinary] = await source.list();
    assert.equal(ordinary.primaryUrl, undefined);
    assert.equal(ordinary.sourceUrl, card.sourceUrl);
  }
});

test('an imported PR remains visible until the importer confirms closure', async () => {
  const { state, source } = fixture();
  const row = state.rows.find((row) => row.status === 'done');
  const url = 'https://github.com/example/widgets/pull/8';
  const description = `${url}\n\ngridlith-review-${'a'.repeat(64)}`;
  row.description = `${description}\ngridlith-track-until-closed`;
  const tracked = await source.listSnapshot();
  assert.equal(tracked.items.find((item) => item.id === row.id).primaryUrl, url);
  assert.ok(!tracked.completedIds.includes(row.id));
  row.description = description;
  const closed = await source.listSnapshot();
  assert.ok(closed.completedIds.includes(row.id));
  assert.ok(!closed.items.some((item) => item.id === row.id));
});
