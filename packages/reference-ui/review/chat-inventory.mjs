// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const desktopSources = ['codex', 'chatgpt'];
const externalSources = ['grok-bot', 'claude-desktop', 'claude-code'];
const names = {
  codex: 'Codex',
  chatgpt: 'ChatGPT',
  'grok-bot': 'Grok Bot',
  'claude-desktop': 'Claude Desktop',
  'claude-code': 'Claude Code',
};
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
function sourceKey({ source, id }, external) {
  requireValue(
    external
      ? externalSources.includes(source) && label(id, 160)
      : desktopSources.includes(source) && typeof id === 'string' && uuid.test(id),
  );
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
  if (!item?.chatId || item.id !== `${item.inventorySource}:${item.chatId}`) return undefined;
  if (item.inventorySource === 'claude-desktop') {
    const route = uuid.test(item.chatId)
      ? 'chat'
      : /^cse_[a-zA-Z0-9]+$/.test(item.chatId)
        ? 'cowork'
        : undefined;
    if (!route) return undefined;
    const expected = `https://claude.ai/${route}/${item.chatId}`;
    return item.sourceUrl === expected ? expected : undefined;
  }
  if (!desktopSources.includes(item.inventorySource) || !uuid.test(item.chatId)) return undefined;
  return item.inventorySource === 'codex'
    ? `codex://threads/${item.chatId}`
    : `https://chatgpt.com/c/${item.chatId}`;
}

// The collector replaces a complete, scoped metadata inventory by rename. Open the
// descriptor before checking its ownership so a concurrent replacement stays atomic.
export const loadChatInventory = (config, directory) =>
  loadInventoryFile(config, directory, 'chat-inventory.json');
export const loadExternalInventory = (config, directory) =>
  loadInventoryFile(config, directory, 'external-chats.json');

async function loadInventoryFile(config, directory, filename) {
  let handle;
  try {
    const dir = await lstat(directory);
    requireValue(dir.isDirectory() && dir.uid === process.getuid() && !(dir.mode & 0o077));
    handle = await open(
      join(directory, filename),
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

export function withActivity(item, state) {
  const source = names[item.inventorySource];
  return {
    ...item,
    text: `${source} · ${state}. Last updated ${item.updatedAt}.`,
    revision: inventoryActivityRevision(item, state),
    activityState: state,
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
      ? {
          ...withActivity(item, signal.state),
          chatEvidence: {
            ...item.chatEvidence,
            ...(['working', 'attention'].includes(signal.state) && {
              'codex-loaded': { open: true, observedAt: new Date(signal.observedAt).toISOString() },
            }),
          },
        }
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
  return projectInventory(inventory, pinned, registeredThreads, now, false);
}

export function externalInventorySnapshot(inventory, pinned, now = Date.now()) {
  return projectInventory(inventory, pinned, [], now, true);
}

function projectInventory(inventory, pinned, registeredThreads, now, external) {
  const providers = external ? externalSources : desktopSources;
  const sourceObservations = Object.fromEntries(
    providers.map((source) => [source, { observedAt: null, status: 'unavailable' }]),
  );
  if (!inventory)
    return { items: [], projects: [], pinnedItems: [], chatgptActivityUnavailable: true, sourceObservations };
  timestamp(inventory.observedAt);
  const freshBySource = new Map();
  for (const source of providers) {
    const observedAt = inventory.sourceObservedAt?.[source] ?? inventory.observedAt;
    const providerTime = timestamp(observedAt);
    freshBySource.set(
      source,
      !inventory.activityDisconnected && providerTime <= now + 60000 && now - providerTime <= freshness,
    );
    sourceObservations[source].observedAt = observedAt;
  }
  requireValue(Array.isArray(inventory.chats) && Array.isArray(inventory.bindings));
  const bindings = new Map();
  for (const entry of inventory.bindings) {
    const key = sourceKey(entry, external);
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
    const id = sourceKey(chat, external);
    requireValue(!seen.has(id));
    seen.add(id);
    requireValue(label(chat.title, 1024) && Object.hasOwn(statuses, chat.state));
    const fresh = freshBySource.get(chat.source);
    const observedAt = sourceObservations[chat.source].observedAt;
    const evidence = external ? 'external' : 'desktop';
    const wasOpen =
      chat.open === true || (chat.open !== false && ['working', 'attention'].includes(chat.state));
    const wasClosed = chat.open === false || (chat.state === 'idle' && chat.open !== true);
    const base = {
      chatEvidence: {
        [evidence]: {
          observedAt,
          verified: fresh,
          open:
            Date.parse(observedAt) > now + 60000 ? null : wasOpen ? true : wasClosed && fresh ? false : null,
        },
      },

      id,
      chatId: chat.id,
      sourceKind: 'chat-inventory',
      inventorySource: chat.source,
      title: chat.title,
      updatedAt: chat.updatedAt,
      updatedMs: timestamp(chat.updatedAt),
      // Open and activity are independent. An aged snapshot can prove past work, never current activity.
      open: chat.open === true || (!fresh && ['working', 'attention'].includes(chat.state)),
      knownClosed: fresh && chat.open === false,
      priority: chat.priority === 'high' ? 'high' : 'regular',
      options: [],
    };
    // Only the validated destination is projected onto the returned item.
    if (chat.source === 'claude-desktop') base.sourceUrl = chat.url;
    const item = withActivity(base, fresh ? chat.state : 'stale');
    if (known.has(id)) {
      pinnedItems.push(item);
      continue;
    }
    const binding = bindings.get(id);
    if (external && chat.nativeWorkstream) {
      checkGroup(chat.nativeProject);
      checkGroup(chat.nativeWorkstream);
    }
    let projectId = groupKey('other'),
      projectName = 'Other chats';
    const project = binding?.project || chat.nativeProject;
    if (project) {
      checkGroup(project);
      const workstream = binding ? binding.workstream : external && chat.nativeWorkstream;
      projectId = workstream
        ? groupKey('workstream', project.id, workstream.id)
        : pinnedNames.has(project.id)
          ? project.id
          : groupKey('project', project.id);
      projectName =
        pinnedNames.get(projectId) || (workstream ? `${project.name} · ${workstream.name}` : project.name);
    }
    if (!pinnedNames.has(projectId) && (binding || !projects.has(projectId)))
      projects.set(projectId, { id: projectId, name: projectName, inventoryGroup: true });
    items.push({ ...item, projectId, projectName, sourceUrl: inventoryChatUrl(item) });
  }
  for (const item of items) item.projectName = projects.get(item.projectId)?.name || item.projectName;
  for (const source of providers) {
    const providerChats = inventory.chats.filter((chat) => chat.source === source);
    const hasSignal =
      !providerChats.length || providerChats.some((chat) => chat.state !== 'stale' || chat.open === true);
    sourceObservations[source].status = freshBySource.get(source) && hasSignal ? 'available' : 'stale';
  }
  return {
    completeChatSources: Object.fromEntries(
      providers
        .filter(
          (provider) =>
            freshBySource.get(provider) &&
            (!inventory.sourceObservedAt || Object.hasOwn(inventory.sourceObservedAt, provider)),
        )
        .map((provider) => [
          provider,
          { [external ? 'external' : 'desktop']: sourceObservations[provider].observedAt },
        ]),
    ),
    projects: [...projects.values()],
    items,
    pinnedItems,
    sourceObservations,
    chatgptActivityUnavailable: sourceObservations.chatgpt?.status !== 'available',
  };
}
