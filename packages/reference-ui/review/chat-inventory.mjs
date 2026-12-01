// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const scopeKeys = ['origin', 'companyId', 'projectId', 'userId'];
const maxBytes = 32 * 1024 * 1024;
const freshness = 15 * 60 * 1000;
const statuses = { working: 'running', idle: 'idle', attention: 'blocked', stale: 'stale' };
function requireValue(value) {
  if (!value) throw Error('Invalid chat inventory.');
}
function label(value, max) {
  return typeof value === 'string' && value.length <= max && value.trim() && !/\p{Cc}/u.test(value);
}
function sourceKey({ source, id }) {
  requireValue(['codex', 'chatgpt'].includes(source) && typeof id === 'string' && uuid.test(id));
  return `${source}:${id}`;
}
function timestamp(value) {
  requireValue(typeof value === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value));
  const ms = Date.parse(value);
  requireValue(Number.isFinite(ms));
  return ms;
}
function checkGroup(group) {
  requireValue(label(group?.id, 512) && label(group?.name, 256));
}
function groupKey(...parts) {
  return `chat-group:${JSON.stringify(parts)}`;
}

export function inventoryChatUrl(item) {
  if (
    !item ||
    !['codex', 'chatgpt'].includes(item.inventorySource) ||
    !uuid.test(item.chatId) ||
    item.id !== `${item.inventorySource}:${item.chatId}`
  )
    return undefined;
  return item.inventorySource === 'codex'
    ? `codex://threads/${item.chatId}`
    : `https://chatgpt.com/c/${item.chatId}`;
}

// The collector replaces a complete, scoped metadata inventory by rename. Open the
// descriptor before checking its ownership so a concurrent replacement stays atomic.
export async function loadChatInventory(config, directory) {
  let handle;
  try {
    const dir = await lstat(directory);
    requireValue(dir.isDirectory() && dir.uid === process.getuid() && !(dir.mode & 0o077));
    handle = await open(
      join(directory, 'chat-inventory.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const file = await handle.stat();
    requireValue(
      file.isFile() && file.uid === process.getuid() && !(file.mode & 0o077) && file.size <= maxBytes,
    );
    const inventory = JSON.parse(await handle.readFile('utf8'));
    requireValue(
      inventory?.version === 1 &&
        scopeKeys.every((key) => typeof config[key] === 'string' && config[key] === inventory.scope?.[key]),
    );
    return inventory;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

function withActivity(item, state) {
  const source = item.inventorySource === 'codex' ? 'Codex' : 'ChatGPT';
  return {
    ...item,
    text: `${source} · ${state}. Last updated ${item.updatedAt}.`,
    revision: createHash('sha256')
      .update(JSON.stringify([item.id, item.title, state, item.updatedAt]))
      .digest('hex'),
    status: statuses[state],
    needsAttention: state === 'attention',
  };
}

export async function applyCodexActivity(items, observe, now = Date.now) {
  if (!observe) return items;
  const ids = items.filter((item) => item.inventorySource === 'codex').map((item) => item.chatId);
  if (!ids.length) return items;
  let live;
  try {
    live = await observe(ids);
  } catch {
    return items;
  }
  if (!(live instanceof Map)) return items;
  const time = now();
  return items.map((item) => {
    const signal = item.inventorySource === 'codex' ? live.get(item.chatId) : undefined;
    return signal &&
      ['working', 'idle', 'attention'].includes(signal.state) &&
      Number.isFinite(signal.observedAt) &&
      signal.observedAt <= time + 60000 &&
      time - signal.observedAt <= freshness
      ? withActivity(item, signal.state)
      : item;
  });
}

export function inventorySnapshot(inventory, pinned, registeredThreads, now = Date.now()) {
  if (!inventory) return { items: [], projects: [] };
  const observed = timestamp(inventory.observedAt);
  const fresh = observed <= now + 60000 && now - observed <= freshness;
  requireValue(Array.isArray(inventory.chats) && Array.isArray(inventory.bindings));
  const bindings = new Map();
  for (const entry of inventory.bindings) {
    const key = sourceKey(entry);
    requireValue(!bindings.has(key));
    checkGroup(entry.project);
    if (entry.workstream) checkGroup(entry.workstream);
    bindings.set(key, entry);
  }
  const pinnedNames = new Map(pinned.map((project) => [project.id, project.name]));
  const known = new Set(registeredThreads.map((thread) => `codex:${thread.threadId}`));
  const projects = new Map(),
    seen = new Set(),
    items = [];
  for (const chat of inventory.chats) {
    const id = sourceKey(chat);
    requireValue(!seen.has(id));
    seen.add(id);
    if (known.has(id)) continue;
    requireValue(label(chat.title, 1024) && Object.hasOwn(statuses, chat.state));
    timestamp(chat.updatedAt);
    const binding = bindings.get(id);
    let projectId = groupKey('other'),
      projectName = 'Other chats';
    if (binding) {
      const { project, workstream } = binding;
      projectId = workstream
        ? groupKey('workstream', project.id, workstream.id)
        : pinnedNames.has(project.id)
          ? project.id
          : groupKey('project', project.id);
      projectName = workstream
        ? `${project.name} · ${workstream.name}`
        : pinnedNames.get(projectId) || project.name;
    } else if (chat.nativeProject) {
      checkGroup(chat.nativeProject);
      projectId = groupKey('native', chat.source, chat.nativeProject.id);
      projectName = chat.nativeProject.name;
    }
    if (!pinnedNames.has(projectId)) projects.set(projectId, { id: projectId, name: projectName });
    const state = fresh ? chat.state : 'stale';
    const item = {
      id,
      chatId: chat.id,
      inventorySource: chat.source,
      sourceKind: 'chat-inventory',
      projectId,
      projectName,
      title: chat.title,
      updatedAt: chat.updatedAt,
      priority: chat.priority === 'high' ? 'high' : 'regular',
      options: [],
    };
    item.sourceUrl = inventoryChatUrl(item);
    items.push(withActivity(item, state));
  }
  return { projects: [...projects.values()], items };
}
