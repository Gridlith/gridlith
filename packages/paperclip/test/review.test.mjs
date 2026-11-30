// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReviewSource } from '../review.mjs';

function fixture() {
  const question = {
    id: 'q',
    prompt: 'Which sample should we inspect?',
    selectionMode: 'single',
    options: [
      { id: 'one', label: 'First sample', description: 'Calibrated signal' },
      { id: 'two', label: 'Second sample' },
    ],
  };
  const row = {
    id: 'interaction',
    companyId: 'company',
    issueId: 'issue',
    addresseeUserId: 'board-user',
    kind: 'ask_user_questions',
    status: 'pending',
    payload: { version: 1, questions: [question] },
    createdAt: '2025-01-02T00:00:00Z',
  };
  const me = {
    source: 'board_key',
    userId: 'board-user',
    companyIds: ['company'],
    memberships: [{ companyId: 'company', membershipRole: 'operator' }],
  };
  const issue = {
    id: 'issue',
    identifier: 'LAB-1',
    title: 'Inspect a signal',
    projectId: 'p',
    companyId: 'company',
    status: 'todo',
  };
  const state = { me, issue, row, posts: 0, lost: false };
  const source = createReviewSource({
    origin: 'http://127.0.0.1:3100',
    companyId: 'company',
    projectId: 'p',
    issueId: 'issue',
    userId: 'board-user',
    token: () => 'fictional',
    docsUrl: 'https://docs.example.test/signal',
    fetch: async (url, req) => {
      assert.equal(req.redirect, 'error');
      assert.equal(req.credentials, 'omit');
      assert.equal(req.headers.Authorization, 'Bearer fictional');
      const path = new URL(url).pathname;
      if (req.method === 'GET') {
        const data = {
          '/api/cli-auth/me': me,
          '/api/issues/issue': issue,
          '/api/issues/issue/interactions': [row],
        };
        assert.ok(Object.hasOwn(data, path));
        return Response.json(data[path]);
      }
      assert.equal(path, '/api/issues/issue/interactions/interaction/respond');
      state.posts++;
      const answers = JSON.parse(req.body).answers;
      Object.assign(row, {
        status: 'answered',
        resolvedByUserId: 'board-user',
        resolvedAt: '2025-01-02T00:15:00Z',
        result: { version: 1, answers },
      });
      if (state.conflict)
        return new Response(
          new ReadableStream({
            cancel: () => {
              state.cancelled = true;
            },
          }),
          { status: 409 },
        );
      if (state.lost) throw new Error('Connection closed');
      return Response.json(row);
    },
  });
  return { source, state };
}
test('an explicitly confirmed addressed choice is accepted and replay reads the original receipt', async () => {
  const { source, state } = fixture(),
    [card] = await source.list();
  assert.match(card.text, /Calibrated signal/);
  assert.equal(card.sourceUrl, 'http://127.0.0.1:3100/LAB/issues/issue');
  const intent = { id: card.id, revision: card.revision, optionId: 'one' };
  await assert.rejects(source.answer(intent), /explicit confirmation/);
  assert.equal(state.posts, 0);
  const result = await source.answer({ ...intent, confirmed: true });
  assert.equal(result.status, 'accepted');
  assert.deepEqual(await source.answer({ ...intent, confirmed: true }), result);
  assert.equal(state.posts, 1);
  assert.deepEqual(await source.list(), []);
  await assert.rejects(source.answer({ ...intent, optionId: 'two', confirmed: true }));
  assert.equal(state.posts, 1);
});
test('discard reviewed choice after prompt, option description, project, affiliation or actor changes', async () => {
  for (const change of [
    (s) => {
      s.row.payload.questions[0].prompt = 'Revised?';
    },
    (s) => {
      s.row.payload.questions[0].options[0].description = 'Revised';
    },
    (s) => {
      s.row.addresseeUserId = 'other';
    },
    (s) => {
      s.me.userId = 'different';
    },
    (s) => {
      s.issue.projectId = 'changed';
    },
    (s) => {
      s.me.memberships[0].membershipRole = 'viewer';
    },
  ]) {
    const { source, state } = fixture();
    const [card] = await source.list();
    change(state);
    await assert.rejects(
      source.answer({ id: card.id, revision: card.revision, optionId: 'one', confirmed: true }),
    );
    assert.equal(state.posts, 0);
  }
});
test('lost POST response can be confirmed from the original server receipt without sending a second answer', async () => {
  const { source, state } = fixture();
  const [card] = await source.list();
  const intent = { id: card.id, revision: card.revision, optionId: 'two', confirmed: true };
  assert.equal(await source.readReceipt(intent), null);
  assert.equal(state.posts, 0);
  state.lost = true;
  await assert.rejects(source.answer(intent), { code: 'ANSWER_OUTCOME_UNKNOWN' });
  assert.equal((await source.readReceipt(intent)).optionId, 'two');
  await assert.rejects(source.readReceipt({ ...intent, optionId: 'one' }));
  await assert.rejects(source.readReceipt({ ...intent, revision: 'outdated' }), {
    code: 'ANSWER_NO_LONGER_CURRENT',
  });
  state.me.userId = 'different';
  await assert.rejects(source.readReceipt(intent));
  assert.equal(state.posts, 1);
});
test('a conflicting submission reconciles the matching receipt without resending', async () => {
  const { source, state } = fixture();
  const [card] = await source.list();
  const intent = { id: card.id, revision: card.revision, optionId: 'one', confirmed: true };
  state.conflict = true;
  await assert.rejects(source.answer(intent), { code: 'ANSWER_OUTCOME_UNKNOWN' });
  assert.equal(state.cancelled, true);
  assert.equal((await source.readReceipt(intent)).optionId, 'one');
  assert.equal(state.posts, 1);
});
test('leaves multi-select, multi-question and text-only forms in the source app', async () => {
  for (const change of [
    (q) => {
      q.selectionMode = 'multi';
    },
    (q) => {
      q.options.forEach((o) => {
        o.freeText = true;
      });
    },
  ]) {
    const { source, state } = fixture();
    change(state.row.payload.questions[0]);
    assert.deepEqual(await source.list(), []);
  }
  const { source, state } = fixture();
  state.row.payload.questions.push({ ...state.row.payload.questions[0], id: 'q2' });
  assert.deepEqual(await source.list(), []);
});

test('questions without a usable source link remain reviewable', async () => {
  const { source, state } = fixture();
  for (const value of [null, undefined, 23, 'bad identifier', '../redirect-42']) {
    state.issue.identifier = value;
    const [card] = await source.list();
    assert.equal(card.id, 'interaction');
    assert.ok(!Object.hasOwn(card, 'sourceUrl'));
  }
});

test('priority follows current structured issue fields and visible outgoing dependencies', async () => {
  const { source, state } = fixture();
  state.row.payload.questions[0].prompt = 'Urgent: blocking everything!';
  const [original] = await source.list();
  assert.equal(original.priority, 'regular');
  const check = async (priority) => {
    const [current] = await source.list();
    assert.equal(current.priority, priority);
    assert.equal(current.revision, original.revision);
  };
  for (const [value, expected] of [
    ['high', 'high'],
    ['critical', 'high'],
    ['medium', 'regular'],
    ['low', 'regular'],
  ]) {
    state.issue.priority = value;
    await check(expected);
  }
  const downstream = { id: 'dependent', status: 'todo' };
  state.issue.blockedBy = [downstream];
  state.issue.status = 'blocked';
  await check('regular');
  for (const status of ['backlog', 'todo', 'in_progress', 'in_review', 'blocked']) {
    state.issue.blocks = [{ ...downstream, status }];
    await check('high');
  }
  state.issue.blocks = [
    { ...downstream, status: 'done' },
    { ...downstream, status: 'cancelled' },
    { id: 'private', locked: true },
    { ...downstream, locked: true },
    { id: 'other', status: 'unknown' },
    { status: 'todo' },
  ];
  await check('regular');
  assert.equal(state.posts, 0);
});
