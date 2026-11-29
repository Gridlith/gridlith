// SPDX-License-Identifier: Apache-2.0
import {
  type Entity,
  entityKey,
  type Project,
  type ProviderEvent,
  type Scope,
  type Snapshot,
  scopeKey,
  validateInput,
} from './domain.js';

export interface LifecycleChange {
  readonly projectId: string;
  readonly from: Project['lifecycle'];
  readonly to: Project['lifecycle'];
  readonly sequence: number;
  readonly observedAt: number;
}
export interface ScopeState {
  readonly entities: ReadonlyMap<string, Entity>;
  readonly sequence: number | null;
  readonly cursor: string | null;
  readonly lastConfirmedAt: number | null;
  readonly connectionAt: number | null;
  readonly connected: boolean;
  readonly resync: boolean;
  readonly minimumSequence: number;
  readonly reconcileAfter: number;
  readonly snapshotSequence: number | null;
  readonly seenEvents: ReadonlyMap<string, number>;
  /** Target, operation and effective revision of the latest event. Older states omit this field. */
  readonly headEventIdentity?: string | null;
  readonly lifecycleChanges: readonly LifecycleChange[];
}
export type ExecutionState = ReadonlyMap<string, ScopeState>;
export function initialState(): ExecutionState {
  return new Map();
}
function emptyScope(): ScopeState {
  return {
    entities: new Map(),
    sequence: null,
    cursor: null,
    lastConfirmedAt: null,
    connectionAt: null,
    connected: true,
    resync: true,
    minimumSequence: 0,
    reconcileAfter: 0,
    snapshotSequence: null,
    seenEvents: new Map(),
    headEventIdentity: null,
    lifecycleChanges: [],
  };
}
/** Detach caller-owned object and array values before retaining them in state. */
function copyEntity(entity: Entity): Entity {
  if (entity.type === 'project')
    return {
      ...entity,
      acceptanceCriteria: [...entity.acceptanceCriteria],
      requiredTaskIds: [...entity.requiredTaskIds],
      requiredArtifactIds: [...entity.requiredArtifactIds],
      ...(entity.requiredAttentionIds ? { requiredAttentionIds: [...entity.requiredAttentionIds] } : {}),
    };
  if (entity.type === 'task' && entity.waiver) return { ...entity, waiver: { ...entity.waiver } };
  return { ...entity };
}
function transition(
  previous: Entity | undefined,
  next: Entity,
  sequence: number,
  observedAt: number,
): LifecycleChange | undefined {
  if (previous?.type === 'project' && next.type === 'project' && previous.lifecycle !== next.lifecycle)
    return { projectId: next.id, from: previous.lifecycle, to: next.lifecycle, sequence, observedAt };
  return undefined;
}
// Inputs have validated JSON shapes. Compare envelopes independently of object key order and delivery metadata.
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
}
function applySnapshot(current: ScopeState, snapshot: Snapshot): ScopeState {
  if (
    (!current.connected && snapshot.observedAt === current.connectionAt) ||
    snapshot.sequence < current.minimumSequence ||
    snapshot.observedAt < current.reconcileAfter ||
    snapshot.observedAt < (current.lastConfirmedAt ?? 0) ||
    snapshot.observedAt < (current.connectionAt ?? 0)
  )
    return current;
  // A sequence names one authoritative state. Delayed conflicting contents cannot undo a deletion.
  if (snapshot.sequence === current.sequence) {
    const same =
      snapshot.entities.length === current.entities.size &&
      snapshot.entities.every(
        (item) =>
          canonical(current.entities.get(entityKey(snapshot.scope, item.type, item.id))) === canonical(item),
      );
    if (!same)
      return {
        ...current,
        resync: true,
        minimumSequence: snapshot.sequence + 1,
        reconcileAfter: Math.max(current.reconcileAfter, snapshot.observedAt),
      };
    if (
      !current.resync &&
      snapshot.sequence === current.snapshotSequence &&
      snapshot.observedAt === current.lastConfirmedAt
    )
      return current;
  }
  const entities = new Map<string, Entity>();
  const changes: LifecycleChange[] = [];
  for (const entity of snapshot.entities) {
    const key = entityKey(snapshot.scope, entity.type, entity.id);
    const changed = transition(current.entities.get(key), entity, snapshot.sequence, snapshot.observedAt);
    if (changed) changes.push(changed);
    entities.set(key, copyEntity(entity));
  }
  changes.sort((a, b) => (a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0));
  return {
    ...current,
    entities,
    sequence: snapshot.sequence,
    minimumSequence: snapshot.sequence,
    snapshotSequence: snapshot.sequence,
    lastConfirmedAt: snapshot.observedAt,
    connectionAt: snapshot.observedAt,
    connected: true,
    resync: false,
    reconcileAfter: snapshot.observedAt,
    cursor: snapshot.cursor ?? null,
    seenEvents: new Map(),
    headEventIdentity: null,
    lifecycleChanges: [...current.lifecycleChanges, ...changes],
  };
}
function requireSnapshot(current: ScopeState, event: ProviderEvent): ScopeState {
  return {
    ...current,
    resync: true,
    minimumSequence: Math.max(current.minimumSequence, event.sequence ?? 0),
    reconcileAfter: Math.max(current.reconcileAfter, event.receivedAt),
  };
}
function applyEvent(current: ScopeState, event: ProviderEvent): ScopeState {
  const sequence = event.sequence;
  if (sequence !== undefined && current.snapshotSequence !== null && sequence <= current.snapshotSequence)
    return current;
  const seen = current.seenEvents.get(event.eventId);
  const key = entityKey(event.scope, event.entityType, event.entityId);
  const entity =
    event.kind === 'upsert' && event.revision !== undefined
      ? { ...event.payload, revision: event.revision }
      : event.kind === 'upsert'
        ? event.payload
        : undefined;
  const identity = JSON.stringify([
    event.entityType,
    event.entityId,
    event.kind,
    event.revision ?? entity?.revision,
  ]);
  if (seen !== undefined && seen === sequence) {
    // Superseded events are already covered. At the head a conflicting duplicate needs reconciliation.
    if (sequence !== current.sequence) return current;
    if (identity === current.headEventIdentity && canonical(current.entities.get(key)) === canonical(entity))
      return current;
    return requireSnapshot(current, event);
  }
  if (
    current.resync ||
    !current.connected ||
    current.sequence === null ||
    sequence === undefined ||
    sequence !== current.sequence + 1 ||
    seen !== undefined
  )
    return requireSnapshot(current, event);
  const entities = new Map(current.entities);
  let lifecycleChanges = current.lifecycleChanges;
  if (!entity) entities.delete(key);
  else {
    const changed = transition(entities.get(key), entity, sequence, event.receivedAt);
    if (changed) lifecycleChanges = [...lifecycleChanges, changed];
    entities.set(key, copyEntity(entity));
  }
  return {
    ...current,
    entities,
    sequence,
    minimumSequence: sequence,
    reconcileAfter: Math.max(current.reconcileAfter, event.receivedAt),
    cursor: event.cursor ?? current.cursor,
    seenEvents: new Map(current.seenEvents).set(event.eventId, sequence),
    headEventIdentity: identity,
    lifecycleChanges,
  };
}
/** A complete authoritative snapshot initializes a scope. Each accepted event advances exactly one sequence. */
export function reduce(state: ExecutionState, input: unknown): ExecutionState {
  validateInput(input);
  const key = scopeKey(input.scope);
  const current = state.get(key) ?? emptyScope();
  let next: ScopeState;
  switch (input.type) {
    case 'snapshot':
      next = applySnapshot(current, input);
      break;
    case 'event':
      next = applyEvent(current, input);
      break;
    case 'connection': {
      if (input.observedAt < (current.connectionAt ?? 0) || input.observedAt < current.reconcileAfter)
        return state;
      if (input.observedAt === current.connectionAt && input.connected && !current.connected) return state;
      // Reconnecting restores transport; only a full reconciliation clears an observed disconnect.
      next = {
        ...current,
        connected: input.connected,
        connectionAt: input.observedAt,
        resync: current.resync || !input.connected,
        reconcileAfter: Math.max(current.reconcileAfter, input.observedAt),
      };
      break;
    }
  }
  return next === current ? state : new Map(state).set(key, next);
}

export function getEntities(state: ExecutionState, scope: Scope): readonly Entity[] {
  return Array.from(state.get(scopeKey(scope))?.entities.values() ?? []);
}
export type Freshness = 'unseen' | 'disconnected' | 'resync-required' | 'stale' | 'fresh';
/** Fresh for [lastConfirmedAt,lastConfirmedAt + ttlMs); future observations cannot demonstrate freshness. */
export function getFreshness(state: ExecutionState, scope: Scope, nowMs: number, ttlMs: number): Freshness {
  if (![nowMs, ttlMs].every((value) => Number.isSafeInteger(value) && value >= 0))
    throw new RangeError('Expected nonnegative integer freshness inputs');
  const current = state.get(scopeKey(scope));
  if (!current) return 'unseen';
  if (!current.connected) return 'disconnected';
  if (current.resync || current.lastConfirmedAt === null) return 'resync-required';
  const age = nowMs - current.lastConfirmedAt;
  return age < 0 || age >= ttlMs ? 'stale' : 'fresh';
}
export type ClosureReason =
  | 'source-unavailable'
  | 'missing-project'
  | 'missing-parent'
  | 'required-task'
  | 'required-artifact'
  | 'required-attention'
  | 'blocking-attention';
export interface ClosureResult {
  readonly status: 'blocked' | 'continuous' | 'ready-to-close' | 'eligible-automatic' | 'closed' | 'archived';
  readonly reasons: readonly ClosureReason[];
}
/** Compute eligibility from normalized authority observations; never mutate project state or execute a command. */
export function evaluateClosure(
  state: ExecutionState,
  scope: Scope,
  projectId: string,
  nowMs: number,
  ttlMs: number,
): ClosureResult {
  if (getFreshness(state, scope, nowMs, ttlMs) !== 'fresh')
    return { status: 'blocked', reasons: ['source-unavailable'] };
  const entities = state.get(scopeKey(scope))?.entities;
  const get = (type: Entity['type'], id: string) => entities?.get(entityKey(scope, type, id));
  const project = get('project', projectId);
  if (project?.type !== 'project') return { status: 'blocked', reasons: ['missing-project'] };
  if (project.lifecycle !== 'active') return { status: project.lifecycle, reasons: [] };
  if (project.mode === 'continuous') return { status: 'continuous', reasons: [] };
  const reasons: ClosureReason[] = [];
  const parent = get('workstream', project.workstreamId);
  if (parent?.type !== 'workstream' || !get('organization', parent.organizationId))
    reasons.push('missing-parent');
  if (
    project.requiredTaskIds.some((id) => {
      const task = get('task', id);
      return (
        task?.type !== 'task' || task.projectId !== projectId || (task.status !== 'done' && !task.waiver)
      );
    })
  )
    reasons.push('required-task');
  if (
    project.requiredArtifactIds.some((id) => {
      const artifact = get('artifact', id);
      return (
        artifact?.type !== 'artifact' || artifact.projectId !== projectId || artifact.state !== 'published'
      );
    })
  )
    reasons.push('required-artifact');
  if (
    project.requiredAttentionIds?.some((id) => {
      const attention = get('attention', id);
      return attention?.type !== 'attention' || attention.projectId !== projectId || !attention.resolved;
    })
  )
    reasons.push('required-attention');
  for (const item of entities?.values() ?? [])
    if (item.type === 'attention' && item.projectId === projectId && item.blocking && !item.resolved) {
      reasons.push('blocking-attention');
      break;
    }
  if (reasons.length) return { status: 'blocked', reasons };
  return {
    status: project.closurePolicy === 'automatic' ? 'eligible-automatic' : 'ready-to-close',
    reasons: [],
  };
}
