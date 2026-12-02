// SPDX-License-Identifier: Apache-2.0
import { inventorySnapshot } from './chat-inventory.mjs';

const states = new Map([
  ['active', 'working'],
  ['idle', 'idle'],
  ['waitingOnApproval', 'attention'],
  ['waitingOnUserInput', 'attention'],
]);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function label(text, fallback, limit) {
  return Array.from(
    String(text || fallback)
      .replace(/\p{Cc}/gu, ' ')
      .trim() || fallback,
  )
    .slice(0, limit)
    .join('');
}

// Read only the approved account inventory tools, via the enrolled thread's connector.
export async function collectDesktopChats(call, now = Date.now) {
  const observedAt = new Date(now()).toISOString();
  const { projects } = await call('list_projects', {});
  const names = new Map(projects.map((p) => [p.projectId, p.label]));
  const chats = [];
  for (const source of ['codex', 'chatgpt']) {
    const cursors = new Set(),
      ids = new Set();
    let cursor;
    do {
      const page = await call('list_threads', {
        source,
        mode: 'history',
        archived: false,
        limit: 50,
        ...(cursor && { cursor }),
      });
      if (!Array.isArray(page.threads) || page.threads.length > 50) throw Error('Invalid inventory page.');
      for (const chat of page.threads) {
        if (
          chat.kind !== source ||
          !uuid.test(chat.id) ||
          ids.has(chat.id) ||
          !Number.isFinite(chat.updatedAt)
        )
          throw Error('Incomplete or changed inventory. Retry the full refresh.');
        ids.add(chat.id);
        const project = names.get(chat.projectId);
        chats.push({
          source,
          id: chat.id,
          title: label(chat.title, 'Untitled chat', 500),
          state: states.get(chat.status) || 'stale',
          ...(typeof chat.open === 'boolean' && { open: chat.open }),
          updatedAt: new Date(chat.updatedAt * 1000).toISOString(),
          ...(chat.projectId && {
            nativeProject: { id: chat.projectId, name: label(project, 'Unnamed project', 120) },
          }),
        });
      }
      cursor = page.nextCursor;
      if (cursor && (typeof cursor !== 'string' || cursors.has(cursor) || !page.threads.length))
        throw Error('Invalid inventory cursor.');
      cursors.add(cursor);
      if (chats.length > 100000) throw Error('Inventory exceeds the supported size.');
    } while (cursor);
  }
  return { observedAt, chats };
}

// A local desktop session can own the connector independently of the app server.
// Keep the most recent complete observation usable during refresh or disconnection.
export function desktopCatalog(connect, now = Date.now) {
  let owner,
    available,
    disconnected = false,
    nextAttempt = 0,
    inFlight;
  return (inventory, registrations, force = false) => {
    const id = inventory?.syncThreadId;
    if (!uuid.test(id) || !registrations.some((r) => r.threadId === id)) {
      owner = undefined;
      available = undefined;
      disconnected = false;
      nextAttempt = 0;
      return inventory;
    }
    if (owner !== id) {
      owner = id;
      available = undefined;
      disconnected = false;
      nextAttempt = 0;
    }
    if (!inFlight && (force || now() >= nextAttempt)) {
      nextAttempt = now() + 15000;
      inFlight = (async () => {
        const connection = await connect();
        try {
          const result = await collectDesktopChats(async (tool, args) => {
            const reply = await connection.rpc('mcpServer/tool/call', {
              threadId: id,
              server: 'codex_app',
              tool,
              arguments: args,
            });
            if (reply.isError) throw Error('Desktop connector unavailable.');
            return reply.structuredContent ?? JSON.parse(reply.content[0].text);
          }, now);
          inventorySnapshot({ ...inventory, ...result }, [], [], now());
          if (owner === id) {
            available = result;
            disconnected = false;
          }
        } finally {
          connection.close();
        }
      })()
        .catch(() => {
          if (owner === id) disconnected = true;
        })
        .finally(() => {
          inFlight = undefined;
        });
    }
    return available && Date.parse(available.observedAt) > Date.parse(inventory.observedAt)
      ? { ...inventory, ...available, activityDisconnected: disconnected }
      : inventory;
  };
}
