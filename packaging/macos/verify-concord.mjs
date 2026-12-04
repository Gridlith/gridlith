// SPDX-License-Identifier: Apache-2.0
// Read on stdin from inside the extracted application, using its own Node and dependencies.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRepositories } from '@concord-ai/concord-mcp/dist/db/index.js';
import { agentIdForSession } from '@concord-ai/concord-mcp/dist/domain/identity.js';
import { handleSendAgentMessage } from '@concord-ai/concord-mcp/dist/tools/agent-messages.js';
import { ensureAgentRegistered } from '@concord-ai/concord-mcp/dist/tools/register-agent.js';

import { createConcordRoute } from './packages/reference-ui/review/concord-route.mjs';

const repos = openRepositories(':memory:');
try {
  const agentId = 'fixture-operator';
  const toAgentId = agentIdForSession('claude-code', 'fixture-session');
  ensureAgentRegistered(repos, { agentId, kind: 'test' });
  ensureAgentRegistered(repos, { agentId: toAgentId, kind: 'claude-code' });
  const request = {
    operation: 'prompt',
    agentId,
    toAgentId,
    content: 'Check the synthetic receipt.',
    idempotencyKey: 'package-check',
    expectsReply: true,
  };
  const sent = handleSendAgentMessage(repos, request);
  const retry = handleSendAgentMessage(repos, request);
  assert.equal(retry.message.messageId, sent.message.messageId);
  assert.equal(retry.idempotentReplay, true);
  assert.equal(repos.agentMessages.listPendingForRecipient(toAgentId).length, 1);
  assert.throws(() => handleSendAgentMessage(repos, { ...request, content: 'Changed wording.' }));
} finally {
  repos.db.close();
}
console.log('Packaged Concord messaging, native SQLite and idempotent retry passed');

const home = await mkdtemp(join(await realpath(tmpdir()), 'gridlith-concord-check-'));
try {
  const scope = 'packaged-test';
  for (const kind of ['codex', 'claude-code']) {
    const enrollment = { kind, sessionId: randomUUID(), scope };
    const connect = () => createConcordRoute(enrollment, { home });
    const request = {
      requestId: randomUUID(),
      text: 'Read the fixture.',
      destination: kind,
      revision: 'one',
    };
    const sender = connect();
    assert.equal((await sender.submit(request)).status, 'queued');
    const receiver = connect();
    assert.equal((await receiver.claim()).requestId, request.requestId);
    await receiver.settle({ requestId: request.requestId, status: 'accepted' });
    await receiver.settle({
      requestId: request.requestId,
      status: 'replied',
      replyText: 'Fixture received.',
    });
    const reopened = connect();
    assert.equal((await reopened.latest()).replyText, 'Fixture received.');
    assert.equal((await reopened.submit(request)).status, 'accepted');
    assert.equal(await reopened.claim(), null);
  }
} finally {
  await rm(home, { recursive: true, force: true });
}
console.log('Packaged Gridlith routes preserve both replies across reconnect');
