// SPDX-License-Identifier: Apache-2.0
export const SCHEMA_VERSION = 1 as const;

export interface Scope {
  readonly workspaceId: string;
  readonly providerInstanceId: string;
}

export interface ProviderCapabilities {
  readonly subscribe: boolean;
  readonly poll: boolean;
  readonly deepLink: boolean;
}

interface Identity {
  readonly id: string;
  readonly externalId?: string;
  readonly revision?: string;
  readonly sourceUrl?: string;
}

export interface Organization extends Identity {
  readonly type: 'organization';
  readonly name: string;
}
export interface Workstream extends Identity {
  readonly type: 'workstream';
  readonly organizationId: string;
  readonly name: string;
}
export interface Project extends Identity {
  readonly type: 'project';
  readonly workstreamId: string;
  readonly name: string;
  readonly goal: string;
  readonly acceptanceCriteria: readonly string[];
  readonly ownerId: string;
  readonly mode: 'finite' | 'continuous';
  readonly closurePolicy: 'owner-confirm' | 'automatic';
  readonly lifecycle: 'active' | 'closed' | 'archived';
  readonly requiredTaskIds: readonly string[];
  readonly requiredArtifactIds: readonly string[];
  readonly requiredAttentionIds?: readonly string[];
}
export type TaskStatus =
  | 'queued'
  | 'running'
  | 'blocked'
  | 'review'
  | 'done'
  | 'cancelled'
  | 'failed'
  | 'unknown';
export interface Task extends Identity {
  readonly type: 'task';
  readonly projectId: string;
  readonly title: string;
  readonly status: TaskStatus;
  readonly waiver?: { readonly by: string; readonly reason: string };
}
export interface Run extends Identity {
  readonly type: 'run';
  readonly taskId: string;
  readonly status: TaskStatus;
}
export interface ArtifactRef extends Identity {
  readonly type: 'artifact';
  readonly projectId: string;
  readonly taskId?: string;
  readonly state: 'pending' | 'published';
  readonly locator?: string;
}
export interface AttentionRequest extends Identity {
  readonly type: 'attention';
  readonly projectId: string;
  readonly taskId?: string;
  readonly ownerId?: string;
  readonly reason: 'human' | 'review' | 'collaboration' | 'provider';
  readonly blocking: boolean;
  readonly resolved: boolean;
}
export type Entity = Organization | Workstream | Project | Task | Run | ArtifactRef | AttentionRequest;
export type EntityType = Entity['type'];

interface Envelope {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly scope: Scope;
}
export interface Snapshot extends Envelope {
  readonly type: 'snapshot';
  readonly complete: true;
  readonly sequence: number;
  readonly observedAt: number;
  readonly cursor?: string;
  readonly entities: readonly Entity[];
}
interface EventEnvelope extends Envelope {
  readonly type: 'event';
  readonly eventId: string;
  readonly entityType: EntityType;
  readonly entityId: string;
  readonly revision?: string;
  readonly sequence?: number;
  readonly occurredAt: number;
  readonly receivedAt: number;
  readonly cursor?: string;
}
export type ProviderEvent = EventEnvelope &
  ({ readonly kind: 'upsert'; readonly payload: Entity } | { readonly kind: 'delete' });
export interface ConnectionObservation extends Envelope {
  readonly type: 'connection';
  readonly connected: boolean;
  readonly observedAt: number;
}
export type ReconciliationInput = Snapshot | ProviderEvent | ConnectionObservation;

export function scopeKey(scope: Scope): string {
  return JSON.stringify([scope.workspaceId, scope.providerInstanceId]);
}
export function entityKey(scope: Scope, type: EntityType, id: string): string {
  return JSON.stringify([scope.workspaceId, scope.providerInstanceId, type, id]);
}

type Fields = Record<string, unknown>;
function invalid(): never {
  throw new TypeError('Invalid Gridlith schema v1 input');
}
function record(value: unknown): Fields {
  if (
    value === null ||
    typeof value !== 'object' ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(value))
  )
    invalid();
  return value as Fields;
}
function string(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.trim()) invalid();
}
function number(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid();
}
function strings(value: unknown) {
  if (!Array.isArray(value)) invalid();
  for (const item of value) string(item);
  if (new Set(value).size !== value.length) invalid();
}
function oneOf(value: unknown, choices: readonly string[]) {
  if (typeof value !== 'string' || !choices.includes(value)) invalid();
}
function keys(value: Fields, allowed: readonly string[]) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid();
}
function optional(value: Fields, key: string, check: (item: unknown) => void) {
  if (Object.hasOwn(value, key)) check(value[key]);
}
const statuses: readonly TaskStatus[] = [
  'queued',
  'running',
  'blocked',
  'review',
  'done',
  'cancelled',
  'failed',
  'unknown',
];
const entityFields = {
  organization: ['name'],
  workstream: ['organizationId', 'name'],
  project: [
    'workstreamId',
    'name',
    'goal',
    'acceptanceCriteria',
    'ownerId',
    'mode',
    'closurePolicy',
    'lifecycle',
    'requiredTaskIds',
    'requiredArtifactIds',
    'requiredAttentionIds',
  ],
  task: ['projectId', 'title', 'status', 'waiver'],
  run: ['taskId', 'status'],
  artifact: ['projectId', 'taskId', 'state', 'locator'],
  attention: ['projectId', 'taskId', 'ownerId', 'reason', 'blocking', 'resolved'],
} satisfies Record<EntityType, string[]>;

function validateEntity(input: unknown): asserts input is Entity {
  const item = record(input);
  const type = item.type;
  oneOf(type, Object.keys(entityFields));
  keys(item, ['type', 'id', 'externalId', 'sourceUrl', 'revision', ...entityFields[type as EntityType]]);
  string(item.id);
  optional(item, 'externalId', string);
  optional(item, 'revision', string);
  optional(item, 'sourceUrl', string);
  switch (type) {
    case 'organization':
      string(item.name);
      break;
    case 'workstream':
      string(item.name);
      string(item.organizationId);
      break;
    case 'project':
      for (const key of ['name', 'workstreamId', 'goal', 'ownerId']) string(item[key]);
      for (const key of ['acceptanceCriteria', 'requiredTaskIds', 'requiredArtifactIds']) strings(item[key]);
      optional(item, 'requiredAttentionIds', strings);
      oneOf(item.mode, ['finite', 'continuous']);
      oneOf(item.closurePolicy, ['owner-confirm', 'automatic']);
      oneOf(item.lifecycle, ['active', 'closed', 'archived']);
      break;
    case 'task':
      string(item.projectId);
      string(item.title);
      oneOf(item.status, statuses);
      optional(item, 'waiver', (value) => {
        const waiver = record(value);
        keys(waiver, ['by', 'reason']);
        string(waiver.by);
        string(waiver.reason);
      });
      break;
    case 'run':
      string(item.taskId);
      oneOf(item.status, statuses);
      break;
    case 'artifact':
      string(item.projectId);
      optional(item, 'taskId', string);
      oneOf(item.state, ['pending', 'published']);
      optional(item, 'locator', string);
      break;
    case 'attention':
      string(item.projectId);
      optional(item, 'taskId', string);
      optional(item, 'ownerId', string);
      oneOf(item.reason, ['human', 'review', 'collaboration', 'provider']);
      if (typeof item.blocking !== 'boolean' || typeof item.resolved !== 'boolean') invalid();
      break;
  }
}

/** Validate untrusted JSON before it can change execution state. Error messages contain no input values. */
export function validateInput(input: unknown): asserts input is ReconciliationInput {
  const envelope = record(input);
  if (envelope.schemaVersion !== SCHEMA_VERSION) invalid();
  const scope = record(envelope.scope);
  keys(scope, ['workspaceId', 'providerInstanceId']);
  string(scope.workspaceId);
  string(scope.providerInstanceId);
  const common = ['type', 'schemaVersion', 'scope'];
  switch (envelope.type) {
    case 'snapshot': {
      keys(envelope, [...common, 'sequence', 'observedAt', 'cursor', 'complete', 'entities']);
      number(envelope.sequence);
      number(envelope.observedAt);
      optional(envelope, 'cursor', string);
      if (envelope.complete !== true || !Array.isArray(envelope.entities)) invalid();
      const seen = new Set<string>();
      for (const item of envelope.entities) {
        validateEntity(item);
        const key = JSON.stringify([item.type, item.id]);
        if (seen.has(key)) invalid();
        seen.add(key);
      }
      break;
    }
    case 'event':
      keys(envelope, [
        ...common,
        'eventId',
        'entityType',
        'entityId',
        'kind',
        'occurredAt',
        'receivedAt',
        'sequence',
        'revision',
        'cursor',
        ...(envelope.kind === 'upsert' ? ['payload'] : []),
      ]);
      string(envelope.eventId);
      string(envelope.entityId);
      oneOf(envelope.entityType, Object.keys(entityFields));
      number(envelope.occurredAt);
      number(envelope.receivedAt);
      optional(envelope, 'sequence', number);
      optional(envelope, 'revision', string);
      optional(envelope, 'cursor', string);
      oneOf(envelope.kind, ['upsert', 'delete']);
      if (envelope.kind === 'upsert') {
        validateEntity(envelope.payload);
        if (
          envelope.revision !== undefined &&
          envelope.payload.revision !== undefined &&
          envelope.revision !== envelope.payload.revision
        )
          invalid();
        if (envelope.payload.id !== envelope.entityId || envelope.payload.type !== envelope.entityType)
          invalid();
      }
      break;
    case 'connection':
      keys(envelope, [...common, 'connected', 'observedAt']);
      number(envelope.observedAt);
      if (typeof envelope.connected !== 'boolean') invalid();
      break;
    default:
      invalid();
  }
}
