#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Scope } from '@gridlith/core';
import type { ReadProvider } from '@gridlith/provider-sdk';
import { createReplica, createSessionProjector, startBridge } from './index.js';

const scope: Scope = { workspaceId: 'demo-workspace', providerInstanceId: 'demo-provider' };
const provider: ReadProvider = {
  async discover() {
    return { protocolVersion: 1, scope, capabilities: { poll: false, subscribe: false, deepLink: false } };
  },
  async snapshot({ previousSequence }) {
    return {
      type: 'snapshot',
      schemaVersion: 1,
      scope,
      sequence: (previousSequence ?? -1) + 1,
      observedAt: Date.now(),
      complete: true,
      entities: [
        { type: 'organization', id: 'demo-org', name: 'Demo workspace' },
        { type: 'workstream', id: 'demo-stream', organizationId: 'demo-org', name: 'Studio' },
        {
          type: 'project',
          id: 'sample-project',
          workstreamId: 'demo-stream',
          name: 'Sample project',
          goal: 'Review the sample',
          acceptanceCriteria: ['Sample reviewed'],
          ownerId: 'operator',
          mode: 'finite',
          closurePolicy: 'owner-confirm',
          lifecycle: 'active',
          requiredTaskIds: ['sample-task'],
          requiredArtifactIds: [],
        },
        {
          type: 'attention',
          id: 'sample-review',
          projectId: 'sample-project',
          taskId: 'sample-task',
          reason: 'review',
          blocking: true,
          resolved: false,
        },
        {
          type: 'task',
          id: 'sample-task',
          title: 'Review the sample',
          projectId: 'sample-project',
          status: 'review',
        },
      ],
    };
  },
};
async function main() {
  // Pairing codes are shown only on the operator's controlling terminal.
  const tty = await open('/dev/tty', 'w');
  const dir = await mkdtemp(join(tmpdir(), 'gridlith-demo-'));
  try {
    const replica = await createReplica({ scope, provider, principal: 'demo', cacheDirectory: dir });
    await replica.sync();
    const bridge = await startBridge({
      replica,
      project: createSessionProjector(),
    });
    let ending = false;
    async function close() {
      if (ending) return;
      ending = true;
      await bridge.close();
      await tty.close();
      await rm(dir, { recursive: true, force: true });
    }
    process.once('SIGINT', () => void close());
    process.once('SIGTERM', () => void close());
    async function showPairing() {
      await tty.write(`Bridge ${bridge.url}\nOne-use pairing code: ${bridge.issuePairingCode()}\n`);
    }
    process.on('SIGUSR1', () => {
      void showPairing().catch(() => {});
    });
    await showPairing();
  } catch (error) {
    await tty.close();
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
main().catch(() => {
  console.error('Bridge demo needs a local controlling terminal and loopback access.');
  process.exitCode = 1;
});
