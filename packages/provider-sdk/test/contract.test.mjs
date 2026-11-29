// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceLink, validateDiscovery, validatePage, validateSnapshot } from '../dist/index.js';

const scope = { workspaceId: 'sample', providerInstanceId: 'source' };
const capabilities = { poll: true, subscribe: false, deepLink: true };
test('capability, envelope, scope, cursor and source URL boundaries', () => {
  const adapter = { poll() {}, deepLink: () => 'https://example.invalid/tasks/one' };
  const discovery = { protocolVersion: 1, scope, capabilities };
  validateDiscovery(discovery, scope, adapter);
  assert.throws(() => validateDiscovery({ ...discovery, protocolVersion: 2 }, scope, adapter));
  assert.throws(() => validateDiscovery(discovery, scope, {}));
  assert.throws(() =>
    validateDiscovery({ ...discovery, capabilities: { ...capabilities, execute: true } }, scope, adapter),
  );
  const snapshot = {
    type: 'snapshot',
    schemaVersion: 1,
    scope,
    sequence: 1,
    observedAt: 1,
    complete: true,
    entities: [],
  };
  validateSnapshot(snapshot, scope);
  assert.throws(() => validateSnapshot(snapshot, { ...scope, workspaceId: 'another' }));
  validatePage({ kind: 'snapshot', snapshot }, scope, null);
  validatePage({ kind: 'events', after: null, events: [] }, scope, null);
  assert.throws(() => validatePage({ kind: 'events', after: 'old', events: [] }, scope, null));
  assert.throws(() => validatePage({ kind: 'events', after: null, events: [], raw: {} }, scope, null));
  assert.equal(sourceLink(adapter, capabilities, 'task', 'one'), 'https://example.invalid/tasks/one');
  assert.equal(sourceLink(adapter, { ...capabilities, deepLink: false }, 'task', 'one'), undefined);
  assert.throws(() => sourceLink({ deepLink: () => 'file:///sample' }, capabilities, 'task', 'one'));
});
