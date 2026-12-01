// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createReviewSource } from '../review.mjs';
import { createDraftDispatcher, loadDraftWriter } from '../review-delivery.mjs';

const url = 'https://github.com/example/repository/pull/15';
const text = '  Handle this.\nPreserve this line.  ';
const config = {
  origin: 'https://example.test',
  projectId: 'project',
  companyId: 'company',
  userId: 'viewer',
  scope: 'project',
};
function fixture({ childResponse } = {}) {
  const parent = {
    id: 'parent',
    projectId: 'project',
    companyId: 'company',
    title: 'Review',
    status: 'in_review',
    description: `${url}\n\ngridlith-review-${'a'.repeat(64)}`,
    identifier: 'REVIEW-1',
  };
  const writer = { token: 'writer-key', userId: 'operator', agentId: 'agent' };
  const agent = { id: 'agent', name: 'Operator assistant', companyId: 'company', status: 'idle' };
  const posts = [];
  let role = 'operator';
  const source = createReviewSource({
    ...config,
    writer,
    token: 'reader-key',
    fetch: async (rawUrl, req) => {
      const path = new URL(rawUrl).pathname;
      const write = req.headers.Authorization === 'Bearer writer-key';
      if (path === '/api/cli-auth/me')
        return Response.json({
          source: 'board_key',
          userId: write ? 'operator' : 'viewer',
          companyIds: ['company'],
          memberships: [{ companyId: 'company', membershipRole: write ? role : 'viewer' }],
        });
      if (path === '/api/issues/parent') return Response.json(parent);
      if (path === '/api/agents/agent') {
        assert.ok(write);
        return Response.json(agent);
      }
      if (path === '/api/projects/project')
        return Response.json({ id: 'project', companyId: 'company', name: 'Queue' });
      if (path === '/api/issues/parent/interactions') return Response.json([]);
      assert.equal(path, '/api/companies/company/issues');
      if (req.method === 'GET')
        return Response.json([parent], { headers: { 'x-paperclip-has-more': 'false' } });
      assert.ok(write);
      assert.equal(req.headers.Origin, config.origin);
      const body = JSON.parse(req.body);
      posts.push(body);
      if (childResponse) return childResponse();
      return Response.json({ id: 'subtask', companyId: 'company', ...body });
    },
  });
  const claims = new Set();
  const claim = async (_config, id) => {
    if (claims.has(id)) throw Object.assign(Error(), { code: 'EEXIST' });
    claims.add(id);
  };
  return {
    source,
    posts,
    claim,
    parent,
    agent,
    setRole: (value) => {
      role = value;
    },
  };
}

test('an exact instruction creates one assigned child and preserves the operator issue', async () => {
  const { source, posts, claim } = fixture();
  const [item] = (await source.listSnapshot()).items;
  assert.equal(item.agentDestination, 'Operator assistant (agent) · Paperclip REVIEW-1');
  const dispatch = createDraftDispatcher(source, config, { claim });
  const intent = { mode: 'agent', item, text, requestId: randomUUID() };
  assert.deepEqual(await dispatch(intent), { receiptId: 'subtask' });
  await assert.rejects(dispatch(intent));
  assert.deepEqual(posts, [
    {
      title: 'Operator instruction for example/repository/pull/15',
      description: text,
      projectId: 'project',
      parentId: 'parent',
      assigneeAgentId: 'agent',
      status: 'todo',
      idempotencyKey: `gridlith-instruction-${intent.requestId}`,
      allowDuplicate: true,
    },
  ]);
});

test('refuses switched assignees, revoked writes and changed canonical links before posting', async () => {
  const { source, posts, claim, agent, parent, setRole } = fixture();
  const [item] = (await source.listSnapshot()).items;
  const dispatch = createDraftDispatcher(source, config, { claim });
  const intent = { mode: 'agent', item, text, requestId: randomUUID() };
  agent.name = 'Reassigned';
  await assert.rejects(dispatch(intent), { code: 'DRAFT_NOT_SENT' });
  setRole('viewer');
  assert.equal((await source.listSnapshot()).items[0].agentDestination, undefined);
  await assert.rejects(dispatch(intent), { code: 'DRAFT_NOT_SENT' });
  parent.description = 'changed';
  await assert.rejects(dispatch({ ...intent, mode: 'comment' }), { code: 'DRAFT_NOT_SENT' });
  assert.deepEqual(posts, []);
});

test('GitHub directs an exact comment only to the verified open pull request', async () => {
  const { source, claim } = fixture();
  const [item] = (await source.listSnapshot()).items;
  const calls = [];
  let state = 'closed';
  const dispatch = createDraftDispatcher(source, config, {
    claim,
    token: async () => 'sample',
    fetch: async (dest, opts) => {
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.headers.Authorization, 'Bearer sample');
      if (!opts.method) {
        assert.equal(dest, 'https://api.github.com/repos/example/repository/pulls/15');
        return Response.json({ html_url: url, number: 15, state });
      }
      calls.push({ dest, method: opts.method, ...JSON.parse(opts.body) });
      return Response.json({ id: 17, html_url: `${url}#issuecomment-17`, body: text }, { status: 201 });
    },
  });
  const intent = { mode: 'comment', item, text, requestId: randomUUID() };
  await assert.rejects(dispatch(intent), { code: 'DRAFT_NOT_SENT' });
  state = 'open';
  assert.deepEqual(await dispatch(intent), { receiptId: '17' });
  await assert.rejects(dispatch(intent));
  assert.deepEqual(calls, [
    {
      dest: 'https://api.github.com/repos/example/repository/issues/15/comments',
      method: 'POST',
      body: text,
    },
  ]);
});

test('scopes the writer to a private local profile and rejects symlinks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gridlith-writer-'));
  try {
    const path = join(dir, 'operator-delivery.json');
    await writeFile(
      path,
      JSON.stringify({ ...config, writerUserId: 'writer', agentId: 'a', token: 'synthetic' }),
      { mode: 0o600 },
    );
    assert.deepEqual(await loadDraftWriter(config, dir), {
      userId: 'writer',
      agentId: 'a',
      token: 'synthetic',
    });
    assert.equal(await loadDraftWriter({ ...config, projectId: 'other' }, dir), null);
    await chmod(path, 0o644);
    assert.equal(await loadDraftWriter(config, dir), null);
    await rm(path);
    await symlink(join(dir, 'other'), path);
    assert.equal(await loadDraftWriter(config, dir), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('lost GitHub receipt prevents replay of the confirmed request', async () => {
  const { source, claim } = fixture();
  const [item] = (await source.listSnapshot()).items;
  let writes = 0;
  const dispatch = createDraftDispatcher(source, config, {
    token: async () => 'sample',
    claim,
    fetch: async (_url, options) => {
      if (!options.method) return Response.json({ html_url: url, number: 15, state: 'open' });
      writes++;
      throw Error('Connection lost');
    },
  });
  const intent = { mode: 'comment', item, text, requestId: randomUUID() };
  await assert.rejects(dispatch(intent), /Connection lost/);
  await assert.rejects(dispatch(intent), /already attempted/);
  assert.equal(writes, 1);
});

test('a definite provider refusal permits a fresh confirmation; ambiguous replies do not', async () => {
  for (const mode of ['agent', 'comment']) {
    for (const status of [403, 422, 503, 201]) {
      const providerReply = () => Response.json({}, { status });
      const { source, claim } = fixture({ childResponse: providerReply });
      const [item] = (await source.listSnapshot()).items;
      const dispatch = createDraftDispatcher(source, config, {
        claim,
        token: async () => 'sample',
        fetch: async (_url, opts) =>
          opts.method === 'POST'
            ? providerReply()
            : Response.json({ html_url: url, number: 15, state: 'open' }),
      });
      await assert.rejects(dispatch({ mode, item, text, requestId: randomUUID() }), (error) => {
        assert.equal(error.code === 'DRAFT_NOT_SENT', status === 403 || status === 422);
        return true;
      });
    }
  }
});

test('a terminal parent accepts both routes until the tracking marker is cleared', async () => {
  const { source, parent, posts, claim } = fixture();
  const originalDescription = parent.description;
  parent.status = 'done';
  parent.description += '\ngridlith-track-until-closed';
  const [item] = (await source.listSnapshot()).items;
  let comments = 0;
  const dispatch = createDraftDispatcher(source, config, {
    claim,
    token: async () => 'sample',
    fetch: async (_url, options) => {
      if (!options.method) return Response.json({ html_url: url, number: 15, state: 'open' });
      comments++;
      return Response.json({ id: 17, html_url: `${url}#issuecomment-17`, body: text }, { status: 201 });
    },
  });
  const send = (mode) => dispatch({ mode, item, text, requestId: randomUUID() });
  assert.deepEqual(await send('agent'), { receiptId: 'subtask' });
  assert.deepEqual(await send('comment'), { receiptId: '17' });

  parent.description = originalDescription;
  for (const mode of ['agent', 'comment']) await assert.rejects(send(mode), { code: 'DRAFT_NOT_SENT' });
  assert.equal(posts.length, 1);
  assert.equal(comments, 1);
});
