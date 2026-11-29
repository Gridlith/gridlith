# @gridlith/core

Gridlith's dependency-free execution model accepts normalized JSON and projects the latest confirmed state for each workspace and provider instance. Timestamps are nonnegative integer UTC milliseconds. The caller supplies the time for every freshness and closure check.

```ts
import { getFreshness, initialState, reduce, type Snapshot } from '@gridlith/core';

const scope = { workspaceId: 'studio', providerInstanceId: 'simulator' };
const snapshot: Snapshot = {
  type: 'snapshot',
  schemaVersion: 1,
  scope,
  complete: true,
  sequence: 0,
  observedAt: 100,
  entities: [],
};
const state = reduce(initialState(), snapshot);
getFreshness(state, scope, 120, 50); // 'fresh'
```

## Identity and events

`Scope` identifies one workspace and one provider instance/account. An adapter or bridge maintains stable internal IDs for provider identities across reconciliation, retries and renames. `externalId` can retain an adapter identifier. `entityKey(scope, type, id)` includes all four components. Use this key for selection and linkage across scopes. A task owns its clip identity. A `Run` points to the task and has its own ID for each attempt. Relationships within an envelope refer to IDs in the same scope.

`Entity` is a discriminated union. `Organization` contains `Workstream`, which contains `Project`. `Task` belongs to a project. `Run` belongs to a task. `ArtifactRef` and `AttentionRequest` belong to a project and can also identify a task. A source URL or artifact locator is opaque input. A client must validate any navigation target before use. `ProviderCapabilities` describes subscription, polling and deep-link support independently of execution state.

`validateInput` checks a complete schema-v1 JSON envelope, rejecting unknown fields, invalid values and duplicate entities before changing state. `reduce` validates inputs, returns a new `ExecutionState` for updates and leaves previous states intact. Treat returned maps and entities as read-only. `getEntities(state, scope)` reads one scope. `state.get(scopeKey(scope))` also exposes the last confirmed opaque cursor, sequence, connection state and observed project lifecycle transitions.

A complete `Snapshot` atomically replaces one scope. Omission from it removes the entity. Do not submit a paginated or permission-incomplete listing as a complete snapshot. `sequence` is a nonnegative monotonic integer watermark for the entire scope. The adapter must assign or obtain a trustworthy ordering, including a baseline for polling sources. A `ProviderEvent` carries a scope, event ID, entity type and ID, occurrence and receipt times, and an upsert payload or deletion. Its optional provider revision and cursor are opaque. An accepted upsert retains the observed revision on the entity. A subsequent observation that lacks a revision leaves it unknown. Timestamps and revision strings never determine event order.

Only the next contiguous event advances state or cursor. At the current sequence, a repeated event ID must match the accepted entity type and ID, operation, effective revision and resulting entity content. Delivery time and cursor may change on a retry. A state created by an older reducer can lack the identity of its last event. Replaying that event then requests a covering snapshot. Matching event IDs and sequences behind the current head are already covered. An event without an ordered sequence, a conflicting event, a sequence gap or a disconnect requires a complete reconciliation. The bridge should retain its last acknowledged cursor and request a current snapshot. A snapshot must cover the greatest observed sequence and the observation that triggered reconciliation. An equal-sequence snapshot must agree with the retained content. Changed content at that sequence requires a later checkpoint. Late events at or below a reconciled snapshot cannot resurrect deleted entities. A provider which resets its ordering must use a new stream identity or a persistent bridge mapping that maintains the existing sequence.

## Closure and freshness

`getFreshness(state, scope, nowMs, ttlMs)` returns `unseen`, `disconnected`, `resync-required`, `stale` or `fresh`. Data ages out at the TTL boundary measured from the last complete reconciliation. Receiving delayed individual events cannot refresh an entire scope. Reconnecting the transport leaves reconciliation pending until a complete authoritative snapshot arrives.

`evaluateClosure(state, scope, projectId, nowMs, ttlMs)` returns a status and blocking reason codes. A finite project needs fresh observations, intact ancestry, each required task done or explicitly waived, published required artifacts, and resolved blocking or explicitly required attention. Missing requirements and foreign-project entities block eligibility. Optional task failures alone do not block closure. Continuous projects remain open for periodic review. The usual `owner-confirm` policy returns `ready-to-close`. Explicit `automatic` policy returns `eligible-automatic`. The caller must revalidate authority and revision before any write. Only an observed authoritative lifecycle change records closure, archive or reopen. Existing artifact references remain available until the authority deletes them.
