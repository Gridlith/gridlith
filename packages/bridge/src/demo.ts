#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEntities, type Scope } from '@gridlith/core';
import type { ReadProvider } from '@gridlith/provider-sdk';
import { createReplica, startBridge } from './index.js';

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
      project(state, scope, view) {
        if (view.bank || view.page) return [];
        return getEntities(state, scope)
          .filter((e) => e.type === 'task')
          .slice(0, 8)
          .map((e, row) => ({
            row,
            column: 0,
            taskId: e.id,
            projectId: e.projectId,
            label: e.title,
            status: e.status,
            attention: 'review' as const,
          }));
      },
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
