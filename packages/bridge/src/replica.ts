// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type ExecutionState,
  getFreshness,
  initialState,
  type ProviderEvent,
  reduce,
  type Scope,
  type Snapshot,
  scopeKey,
} from '@gridlith/core';
import {
  ProviderAccessDenied,
  type ReadProvider,
  validateDiscovery,
  validatePage,
  validateScope,
  validateSnapshot,
} from '@gridlith/provider-sdk';

const MAX_BYTES = 4 * 1024 * 1024;
type Journal = readonly [Snapshot, ...ProviderEvent[]];
export interface ReplicaOptions {
  provider: ReadProvider;
  scope: Scope;
  principal: string;
  cacheDirectory: string;
  now?: () => number;
  fullIntervalMs?: number;
  pollMs?: number;
  timeoutMs?: number;
  ttlMs?: number;
}
function positive(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError('Expected a positive interval.');
  return value;
}
function checkSize(value: unknown) {
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_BYTES)
    throw new Error('Provider data exceeds the cache limit.');
}
function validateJournal(value: unknown, scope: Scope): asserts value is Journal {
  if (!Array.isArray(value) || !value.length || value.length > 1025) throw new Error('Invalid checkpoint.');
  validateSnapshot(value[0], scope);
  for (let i = 1; i < value.length; i++)
    validatePage({ kind: 'events', after: null, events: [value[i]] }, scope, null);
}
function applyJournal(base: ExecutionState, inputs: Journal | readonly ProviderEvent[], scope: Scope) {
  let result = base;
  for (const input of inputs) {
    result = reduce(result, input);
    if (result.get(scopeKey(scope))?.resync) throw new Error('Authoritative snapshot required.');
  }
  return result;
}

async function waitForRead<T>(read: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(new Error('Provider read interrupted.'));
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([read, interrupted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export async function createReplica(options: ReplicaOptions) {
  const { provider, principal, cacheDirectory } = options;
  validateScope(options.scope);
  const scope = { ...options.scope };
  if (!principal.trim() || principal.length > 256)
    throw new Error('A stable local authorization partition is required.');
  const now = options.now ?? Date.now;
  const ttl = positive(options.ttlMs ?? 30000);
  // Allow time for a full read before the current snapshot expires, even when polls keep succeeding.
  const fullInterval = Math.min(positive(options.fullIntervalMs ?? 60000), Math.max(1, Math.floor(ttl / 2)));
  const pollMs = Math.min(positive(options.pollMs ?? 2000), fullInterval);
  const timeout = positive(options.timeoutMs ?? 10000);
  await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
  const dir = await lstat(cacheDirectory);
  if (!dir.isDirectory() || (dir.mode & 0o077) !== 0) throw new Error('Expected a private cache directory.');
  const partition = createHash('sha256')
    .update(JSON.stringify([1, scope.workspaceId, scope.providerInstanceId, principal]))
    .digest('hex');
  const path = join(cacheDirectory, `${partition}.json`);
  let journal: Journal | undefined;
  let state = initialState(),
    authorized = false,
    force = true,
    recoveryAfter = 0,
    minimumSequence = 0;
  let pending: Promise<void> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined,
    stopped = false,
    running = false;
  try {
    const file = await open(path, 'r');
    try {
      const stat = await file.stat();
      if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > MAX_BYTES)
        throw new Error('Invalid checkpoint file.');
      const saved = JSON.parse(await file.readFile('utf8'));
      if (saved.version !== 1 || saved.partition !== partition)
        throw new Error('Invalid checkpoint partition.');
      validateJournal(saved.journal, scope);
      state = applyJournal(initialState(), saved.journal, scope);
      journal = saved.journal;
      recoveryAfter = now();
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  async function save(next: Journal) {
    const text = JSON.stringify({ version: 1, partition, journal: next });
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('Checkpoint exceeds the cache limit.');
    const tmp = `${path}.${randomUUID()}`;
    try {
      const file = await open(tmp, 'wx', 0o600);
      try {
        await file.writeFile(text);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(tmp, path);
    } finally {
      await rm(tmp, { force: true });
    }
  }
  async function perform(signal: AbortSignal) {
    const discovery = await waitForRead(provider.discover(signal), signal);
    validateDiscovery(discovery, scope, provider);
    const current = state.get(scopeKey(scope));
    const request = { signal, after: current?.cursor ?? null, previousSequence: current?.sequence ?? null };
    const tooOld = current?.lastConfirmedAt == null || now() - current.lastConfirmedAt >= fullInterval;
    const caps = discovery.capabilities;
    async function readPage() {
      if (!journal || force || tooOld || journal.length >= 769 || !(caps.poll || caps.subscribe)) {
        return { kind: 'snapshot', snapshot: await provider.snapshot(request) } as const;
      } else if (caps.poll && provider.poll) {
        return provider.poll(request);
      } else {
        const stream = provider.subscribe?.(request);
        if (stream) for await (const page of stream) return page;
        throw new Error('Subscription ended before delivering a page.');
      }
    }
    const result = await waitForRead(readPage(), signal);
    signal.throwIfAborted();
    checkSize(result);
    validatePage(result, scope, request.after);
    let candidate: Journal, next: ExecutionState;
    if (result.kind === 'snapshot') {
      const snap = result.snapshot;
      if (
        snap.sequence < Math.max(minimumSequence, current?.sequence ?? 0) ||
        snap.observedAt < Math.max(recoveryAfter, current?.lastConfirmedAt ?? 0)
      )
        throw new Error('Stale snapshot.');
      next = reduce(state, snap);
      const accepted = next.get(scopeKey(scope));
      if (
        accepted?.resync ||
        accepted?.sequence !== snap.sequence ||
        accepted.lastConfirmedAt !== snap.observedAt
      ) {
        minimumSequence = Math.max(minimumSequence, accepted?.minimumSequence ?? 0);
        throw new Error('Snapshot did not reconcile.');
      }
      candidate = [snap];
    } else {
      if (!journal) throw new Error('Missing checkpoint.');
      const additions: ProviderEvent[] = [];
      next = state;
      for (const event of result.events) {
        const applied = reduce(next, event);
        if (applied.get(scopeKey(scope))?.resync) {
          for (const observed of result.events) {
            minimumSequence = Math.max(minimumSequence, observed.sequence ?? 0);
            recoveryAfter = Math.max(recoveryAfter, observed.receivedAt);
          }
          throw new Error('Authoritative snapshot required.');
        }
        if (applied !== next) additions.push(event);
        next = applied;
      }
      candidate = [journal[0], ...(journal.slice(1) as ProviderEvent[]), ...additions];
    }
    signal.throwIfAborted();
    if (result.kind === 'snapshot' || next !== state) {
      const observed = next.get(scopeKey(scope));
      minimumSequence = Math.max(minimumSequence, observed?.sequence ?? 0);
      recoveryAfter = Math.max(recoveryAfter, observed?.reconcileAfter ?? 0);
      await save(candidate);
    }
    journal = candidate;
    state = next;
    force = false;
    authorized = true;
    recoveryAfter = 0;
    minimumSequence = 0;
  }
  function sync(): Promise<void> {
    if (stopped) return Promise.reject(new Error('Replica stopped.'));
    if (pending) return pending;
    const controller = new AbortController();
    active = controller;
    const timer = setTimeout(() => controller.abort(), timeout);
    pending = perform(controller.signal)
      .catch(async (error: unknown) => {
        force = true;
        if (error instanceof ProviderAccessDenied) {
          authorized = false;
          journal = undefined;
          state = initialState();
          minimumSequence = 0;
          recoveryAfter = 0;
          await rm(path, { force: true });
        } else if (state.size) {
          recoveryAfter = Math.max(now(), recoveryAfter, state.get(scopeKey(scope))?.reconcileAfter ?? 0);
          state = reduce(state, {
            type: 'connection',
            schemaVersion: 1,
            scope,
            connected: false,
            observedAt: recoveryAfter,
          });
        }
        throw error;
      })
      .finally(() => {
        clearTimeout(timer);
        pending = undefined;
        active = undefined;
      });
    return pending;
  }
  function start() {
    if (stopped || running) return;
    running = true;
    let failures = 0;
    async function tick() {
      try {
        await sync();
        failures = 0;
      } catch {
        failures = Math.min(failures + 1, 6);
      }
      if (!stopped) {
        const delay = failures
          ? Math.min(60000, pollMs * 2 ** failures) * (0.75 + Math.random() * 0.25)
          : pollMs;
        timer = setTimeout(tick, delay);
        timer.unref();
      }
    }
    void tick();
  }
  return {
    scope,
    get state() {
      return authorized ? state : initialState();
    },
    get freshness() {
      return authorized ? getFreshness(state, scope, now(), ttl) : 'unseen';
    },
    get sequence() {
      return authorized ? (state.get(scopeKey(scope))?.sequence ?? null) : null;
    },
    sync,
    start,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      active?.abort();
      await pending?.catch(() => {});
    },
  };
}
export type Replica = Awaited<ReturnType<typeof createReplica>>;
