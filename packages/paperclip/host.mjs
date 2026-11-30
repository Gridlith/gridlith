// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReplica, createSessionProjector, startBridge } from '@gridlith/bridge';
import { initialState } from '@gridlith/core';
import { createPaperclipProvider } from './dist/index.js';

// Discovery and snapshot share one outer deadline in both Paperclip hosts.
export const RECONCILIATION_TIMEOUT_MS = 20000;

/** The operator selects the source and projects. Credentials belong to this host process. */
export async function readPaperclipConfig(path) {
  const file = JSON.parse(await readFile(path, 'utf8'));
  const { origin, companyId, companyPrefix, companyName, workspaceId, projects } = file;
  const config = {
    origin,
    allowedOrigins: [origin],
    companyId,
    companyPrefix,
    companyName,
    workspaceId,
    projects,
  };
  if (file.anonymousLoopback !== true || !['127.0.0.1', '[::1]'].includes(new URL(origin).hostname)) {
    const token = process.env.PAPERCLIP_READ_TOKEN;
    config.token = () => token;
  }
  return config;
}

/** Each invocation serves one viewer and owns a separate temporary checkpoint. */
export async function startPaperclipController(config, { now = Date.now, pollMs = 5000 } = {}) {
  const bearer = config.token?.();
  const provider = createPaperclipProvider({
    ...config,
    ...(config.token ? { token: () => bearer } : {}),
    now,
  });
  const directory = await mkdtemp(join(tmpdir(), 'gridlith-paperclip-'));
  let replica, bridge, closing;
  async function cleanup() {
    try {
      if (bridge) await bridge.close();
      else await replica?.stop();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  try {
    replica = await createReplica({
      provider,
      scope: provider.scope,
      principal: randomUUID(),
      cacheDirectory: directory,
      ttlMs: 15000,
      timeoutMs: RECONCILIATION_TIMEOUT_MS,
      pollMs,
      now,
    });
    await replica.sync();
    const project = createSessionProjector(now);
    bridge = await startBridge({
      replica,
      now,
      sessionTtlMs: 15 * 60000,
      project(state, scope, request) {
        return project(replica.freshness === 'fresh' ? state : initialState(), scope, request);
      },
    });
    return {
      url: bridge.url,
      issuePairingCode: bridge.issuePairingCode,
      close: () => (closing ??= cleanup()),
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
