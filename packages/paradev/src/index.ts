// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { Scope, Snapshot } from '@gridlith/core';
import { ProviderAccessDenied, type ReadProvider, validateSnapshot } from '@gridlith/provider-sdk';

export interface ParadevConfig {
  readonly origin: string;
  readonly workspaceId: string;
  readonly paradevWorkspaceId: string;
  readonly projectId: string;
  readonly principalId: string;
  readonly token: () => string | undefined;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export interface WorkspaceObservation {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly worktreeExists: boolean;
}

export interface ParadevProvider extends ReadProvider {
  readonly scope: Scope;
  readWorkspace(signal: AbortSignal): Promise<WorkspaceObservation>;
}

function unavailable(): never {
  throw new Error('Paradev workspace unavailable.');
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) unavailable();
  return value as Record<string, unknown>;
}

const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const limit = 65536;

async function responseValue(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) unavailable();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get('content-length') ?? 0) > limit) unavailable();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) unavailable();
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createParadevProvider(config: ParadevConfig): ParadevProvider {
  const {
    origin,
    workspaceId,
    paradevWorkspaceId,
    projectId,
    principalId,
    token,
    fetch: request = fetch,
    now = Date.now,
  } = config;
  let base: URL;
  try {
    base = new URL(origin);
  } catch {
    throw new TypeError('Invalid Paradev host origin.');
  }
  if (
    base.origin !== origin ||
    base.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]'].includes(base.hostname)
  ) {
    throw new TypeError('Invalid Paradev host origin.');
  }
  if (
    ![workspaceId, principalId].every((id) => typeof id === 'string' && identifier.test(id)) ||
    ![projectId, paradevWorkspaceId].every((id) => typeof id === 'string' && uuid.test(id)) ||
    typeof token !== 'function'
  )
    throw new TypeError('Invalid Paradev registration.');

  const fingerprint = createHash('sha256')
    .update(JSON.stringify([origin, principalId, projectId, paradevWorkspaceId]))
    .digest('hex');
  const scope = Object.freeze({ workspaceId, providerInstanceId: `paradev-${fingerprint}` });
  const endpoint = new URL('/trpc/workspace.get', base);
  endpoint.searchParams.set('input', JSON.stringify({ json: { id: paradevWorkspaceId } }));

  async function readWorkspace(signal: AbortSignal): Promise<WorkspaceObservation> {
    let credential: string | undefined;
    try {
      credential = token();
    } catch {
      throw new ProviderAccessDenied();
    }
    if (typeof credential !== 'string' || credential.length > 8192 || !/^[!-~]+$/.test(credential))
      throw new ProviderAccessDenied();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    try {
      deadline.throwIfAborted();
      const response = await request(endpoint.href, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        signal: deadline,
        headers: {
          Accept: 'application/json',
          'Cache-Control': 'no-store',
          Authorization: `Bearer ${credential}`,
        },
      });
      if (
        response.status !== 200 ||
        response.redirected ||
        response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
      ) {
        await response.body?.cancel().catch(() => {});
        if ([401, 403, 404].includes(response.status)) throw new ProviderAccessDenied();
        unavailable();
      }
      const envelope = record(await responseValue(response));
      deadline.throwIfAborted();
      const data = record(record(envelope.result).data).json;
      if (data == null) throw new ProviderAccessDenied();
      const workspace = record(data);
      if (workspace.id !== paradevWorkspaceId || workspace.projectId !== projectId)
        throw new ProviderAccessDenied();
      if (
        typeof workspace.name !== 'string' ||
        !workspace.name.trim() ||
        workspace.name.length > 256 ||
        /\p{Cc}|\p{Cf}/u.test(workspace.name) ||
        typeof workspace.worktreeExists !== 'boolean'
      )
        unavailable();
      return {
        id: paradevWorkspaceId,
        projectId,
        name: workspace.name,
        worktreeExists: workspace.worktreeExists,
      };
    } catch (error) {
      if (error instanceof ProviderAccessDenied) throw error;
      unavailable();
    }
  }

  return {
    scope,
    readWorkspace,
    async discover(signal) {
      await readWorkspace(signal);
      return { protocolVersion: 1, scope, capabilities: { poll: false, subscribe: false, deepLink: false } };
    },
    async snapshot({ signal, previousSequence }) {
      if (
        previousSequence !== null &&
        (!Number.isSafeInteger(previousSequence) ||
          previousSequence < 0 ||
          previousSequence >= Number.MAX_SAFE_INTEGER)
      )
        throw new TypeError('Invalid previous sequence.');
      await readWorkspace(signal);
      const snapshot: Snapshot = {
        type: 'snapshot',
        schemaVersion: 1,
        scope,
        sequence: (previousSequence ?? -1) + 1,
        observedAt: now(),
        complete: true,
        entities: [],
      };
      validateSnapshot(snapshot, scope);
      return snapshot;
    },
  };
}
