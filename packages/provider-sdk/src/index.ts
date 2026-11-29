// SPDX-License-Identifier: Apache-2.0
import {
  type EntityType,
  type ProviderCapabilities,
  type ProviderEvent,
  type Scope,
  type Snapshot,
  scopeKey,
  validateInput,
} from '@gridlith/core';

export interface Discovery {
  readonly protocolVersion: 1;
  readonly scope: Scope;
  readonly capabilities: ProviderCapabilities;
}
export interface SnapshotRequest {
  readonly signal: AbortSignal;
  readonly previousSequence: number | null;
}
export interface ReadRequest extends SnapshotRequest {
  readonly after: string | null;
}
export type ReadPage =
  | { readonly kind: 'snapshot'; readonly snapshot: Snapshot }
  | { readonly kind: 'events'; readonly after: string | null; readonly events: readonly ProviderEvent[] };
export interface ReadProvider {
  discover(signal: AbortSignal): Promise<Discovery>;
  snapshot(request: SnapshotRequest): Promise<Snapshot>;
  poll?(request: ReadRequest): Promise<ReadPage>;
  subscribe?(request: ReadRequest): AsyncIterable<ReadPage>;
  deepLink?(type: EntityType, id: string): string | undefined;
}

export class ProviderAccessDenied extends Error {
  constructor() {
    super('Provider access denied.');
    this.name = 'ProviderAccessDenied';
  }
}

function invalid(): never {
  throw new TypeError('Invalid read-only provider response.');
}
function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    invalid();
  if (Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) invalid();
  return value as Record<string, unknown>;
}
export function validateScope(value: unknown): asserts value is Scope {
  const s = fields(value, ['workspaceId', 'providerInstanceId']);
  if (
    ![s.workspaceId, s.providerInstanceId].every(
      (id) => typeof id === 'string' && id.trim().length > 0 && id.length <= 256,
    )
  )
    invalid();
}
export function validateDiscovery(
  value: unknown,
  scope: Scope,
  provider: ReadProvider,
): asserts value is Discovery {
  const d = fields(value, ['protocolVersion', 'scope', 'capabilities']);
  validateScope(d.scope);
  if (d.protocolVersion !== 1 || scopeKey(d.scope) !== scopeKey(scope)) invalid();
  const c = fields(d.capabilities, ['poll', 'subscribe', 'deepLink']);
  for (const k of ['poll', 'subscribe', 'deepLink'] as const) {
    if (typeof c[k] !== 'boolean' || (c[k] && typeof provider[k] !== 'function')) invalid();
  }
}
export function validateSnapshot(value: unknown, scope: Scope): asserts value is Snapshot {
  validateInput(value);
  if (value.type !== 'snapshot' || scopeKey(value.scope) !== scopeKey(scope) || value.entities.length > 16384)
    invalid();
}
export function validatePage(value: unknown, scope: Scope, after: string | null): asserts value is ReadPage {
  if (value && typeof value === 'object' && 'kind' in value && value.kind === 'snapshot') {
    const d = fields(value, ['kind', 'snapshot']);
    validateSnapshot(d.snapshot, scope);
    return;
  }
  const d = fields(value, ['kind', 'after', 'events']);
  if (d.kind !== 'events' || d.after !== after || !Array.isArray(d.events) || d.events.length > 256)
    invalid();
  for (const e of d.events) {
    validateInput(e);
    if (e.type !== 'event' || scopeKey(e.scope) !== scopeKey(scope) || !e.cursor || e.cursor.length > 1024)
      invalid();
  }
}
export function sourceLink(
  provider: ReadProvider,
  capabilities: ProviderCapabilities,
  type: EntityType,
  id: string,
): string | undefined {
  if (!capabilities.deepLink) return undefined;
  const raw = provider.deepLink?.(type, id);
  if (!raw) return undefined;
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) invalid();
  return url.href;
}
