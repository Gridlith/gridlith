// SPDX-License-Identifier: Apache-2.0
// Read on stdin from inside the extracted application, using its own Node and dependencies.
import assert from 'node:assert/strict';
import { openRepositories } from '@concord-ai/concord-mcp/dist/db/index.js';
import { agentIdForSession } from '@concord-ai/concord-mcp/dist/domain/identity.js';
import { handleSendAgentMessage } from '@concord-ai/concord-mcp/dist/tools/agent-messages.js';
import { ensureAgentRegistered } from '@concord-ai/concord-mcp/dist/tools/register-agent.js';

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
