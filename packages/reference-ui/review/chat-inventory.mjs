// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const scopeKeys = ['origin', 'companyId', 'projectId', 'userId'];
const maxBytes = 32 * 1024 * 1024;
const freshness = 15 * 60 * 1000;
const priorityOrder = { blocked: 0, running: 1, idle: 2, stale: 3 };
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

export function inventoryActivityRevision(item, state) {
  return createHash('sha256')
    .update(JSON.stringify([item.id, item.title, state, item.updatedAt]))
    .digest('hex');
}

function withActivity(item, state) {
  const source = item.inventorySource === 'codex' ? 'Codex' : 'ChatGPT';
  return {
    ...item,
    text: `${source} · ${state}. Last updated ${item.updatedAt}.`,
    revision: inventoryActivityRevision(item, state),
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

export function orderInventorySlots(slots) {
  if (!slots.some((slot) => slot.sourceKind === 'chat-inventory')) return slots;
  // Stable sort retains provider order, including witnessed closure animations.
  return slots.sort((a, b) => {
    const aChat = a.sourceKind === 'chat-inventory',
      bChat = b.sourceKind === 'chat-inventory';
    if (!aChat || !bChat) return Number(aChat) - Number(bChat);
    return priorityOrder[a.status] - priorityOrder[b.status] || b.updatedMs - a.updatedMs;
  });
}

export function inventorySnapshot(inventory, pinned, registeredThreads, now = Date.now()) {
  if (!inventory) return { items: [], projects: [], pinnedItems: [], chatgptActivityUnavailable: true };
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
    items = [],
    pinnedItems = [];
  for (const chat of inventory.chats) {
    const id = sourceKey(chat);
    requireValue(!seen.has(id));
    seen.add(id);
    requireValue(label(chat.title, 1024) && Object.hasOwn(statuses, chat.state));
    const base = {
      id,
      chatId: chat.id,
      sourceKind: 'chat-inventory',
      inventorySource: chat.source,
      title: chat.title,
      updatedAt: chat.updatedAt,
      updatedMs: timestamp(chat.updatedAt),
      priority: chat.priority === 'high' ? 'high' : 'regular',
      options: [],
    };
    const item = withActivity(base, fresh ? chat.state : 'stale');
    if (known.has(id)) {
      pinnedItems.push(item);
      continue;
    }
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
      projectId = pinnedNames.has(chat.nativeProject.id)
        ? chat.nativeProject.id
        : groupKey('project', chat.nativeProject.id);
      projectName = pinnedNames.get(projectId) || chat.nativeProject.name;
    }
    if (!pinnedNames.has(projectId) && (binding || !projects.has(projectId)))
      projects.set(projectId, { id: projectId, name: projectName, inventoryGroup: true });
    items.push({ ...item, projectId, projectName, sourceUrl: inventoryChatUrl(item) });
  }
  for (const item of items) item.projectName = projects.get(item.projectId)?.name || item.projectName;
  const gptChats = items.filter((item) => item.inventorySource === 'chatgpt');
  return {
    projects: [...projects.values()],
    items,
    pinnedItems,
    chatgptActivityUnavailable:
      !fresh || (gptChats.length > 0 && gptChats.every((item) => item.status === 'stale')),
  };
}
