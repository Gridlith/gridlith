// SPDX-License-Identifier: Apache-2.0

import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize } from 'node:path';
import {
  applyCodexActivity,
  externalInventorySnapshot,
  inventorySnapshot,
  loadChatInventory,
  loadExternalInventory,
  withActivity,
} from './chat-inventory.mjs';

const keys = ['origin', 'companyId', 'projectId', 'userId'];
const projectId = /^[a-z\d][a-z\d_-]{0,127}$/i;
const threadId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
function requireValue(ok) {
  if (!ok) throw Error('Invalid project registration.');
}
function docs(value, approved) {
  if (!value) return undefined;
  const url = new URL(value);
  requireValue(
    !url.username &&
      !url.password &&
      url.protocol === 'https:' &&
      approved.some((entry) => URL.canParse(entry) && new URL(entry).href === url.href) &&
      /^\/d\/[\w-]+\/?$/.test(url.pathname),
  );
  return url.href;
}
export function portfolioStore(
  config,
  dir = join(homedir(), 'Library', 'Application Support', 'Gridlith'),
  refreshCatalog,
) {
  if (typeof process.getuid !== 'function')
    throw Error('Local project registration requires POSIX file ownership.');
  const path = join(dir, 'portfolio.json');
  const defaultDocuments = config.docsUrl ? [config.docsUrl] : [];
  async function registrations() {
    const scope = Object.fromEntries(keys.map((k) => [k, config[k]]));
    let file;
    try {
      const info = await lstat(dir);
      requireValue(info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o077));
      file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = await file.stat();
      requireValue(
        stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077) && stat.size <= 65536,
      );
      const data = JSON.parse(await file.readFile('utf8'));
      if (!keys.every((k) => data[k] === scope[k]))
        return { ...scope, projects: [], threads: [], otherScope: true };
      const approved = [...defaultDocuments, ...(data.documents || [])];
      requireValue(approved.length <= 64 && approved.every((u) => typeof u === 'string' && u.length <= 2048));
      requireValue(
        Array.isArray(data.projects) &&
          Array.isArray(data.threads) &&
          data.projects.length + data.threads.length <= 64,
      );
      requireValue(
        data.projects.every(
          (p) =>
            typeof p.projectId === 'string' &&
            projectId.test(p.projectId) &&
            (!p.docsUrl || docs(p.docsUrl, approved)),
        ),
      );
      requireValue(
        data.threads.every(
          (t) =>
            typeof t.threadId === 'string' &&
            threadId.test(t.threadId) &&
            typeof t.title === 'string' &&
            t.title.trim() &&
            t.title.length <= 128,
        ),
      );
      requireValue(
        new Set(data.projects.map((p) => p.projectId)).size === data.projects.length &&
          new Set(data.threads.map((t) => t.threadId)).size === data.threads.length,
      );
      return { ...scope, projects: data.projects, threads: data.threads, documents: approved };
    } catch (error) {
      if (error.code === 'ENOENT') return { ...scope, projects: [], threads: [] };
      throw error;
    } finally {
      await file?.close();
    }
  }
  const bucket = createHash('sha256')
    .update(JSON.stringify(keys.map((k) => config[k])))
    .digest('hex');
  const selectedDir = join(dir, `project-rows-${bucket}`);
  async function checkDirectory(directory) {
    const stat = await lstat(directory);
    requireValue(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077));
  }
  async function loadPilot() {
    let file;
    try {
      await checkDirectory(dir);
      file = await open(
        join(dir, `shared-pilot-${bucket}.json`),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      const stat = await file.stat();
      requireValue(
        stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077) && stat.size <= 8192,
      );
      const p = JSON.parse(await file.readFile('utf8'));
      const label = (v) => typeof v === 'string' && v.trim() && v.length <= 128 && !/\p{Cc}/u.test(v);
      requireValue(
        p.version === 1 && typeof p.projectId === 'string' && projectId.test(p.projectId) && label(p.title),
      );
      requireValue(typeof p.codex?.threadId === 'string' && threadId.test(p.codex.threadId));
      requireValue(
        typeof p.claude?.sessionId === 'string' && threadId.test(p.claude.sessionId) && label(p.claude.title),
      );
      const cwd = p.claude.cwd;
      requireValue(
        typeof cwd === 'string' &&
          cwd.length <= 4096 &&
          isAbsolute(cwd) &&
          cwd === normalize(cwd) &&
          !/\p{Cc}/u.test(cwd),
      );
      return {
        projectId: p.projectId,
        title: p.title,
        codex: { threadId: p.codex.threadId },
        claude: { sessionId: p.claude.sessionId, title: p.claude.title, cwd },
      };
    } finally {
      await file?.close();
    }
  }
  async function load() {
    const settings = await registrations();
    let files;
    try {
      await checkDirectory(selectedDir);
      files = await readdir(selectedDir);
    } catch (error) {
      if (error.code === 'ENOENT') return settings;
      throw error;
    }
    const rows = new Map(settings.projects.map((p) => [p.projectId, p]));
    for (const file of files.sort()) {
      if (!file.endsWith('.json') || !projectId.test(file.slice(0, -5))) continue;
      const handle = await open(
        join(selectedDir, file),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await handle.stat();
        requireValue(
          stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077) && stat.size <= 4096,
        );
        const row = JSON.parse(await handle.readFile('utf8'));
        requireValue(row.projectId === file.slice(0, -5));
        rows.set(row.projectId, {
          projectId: row.projectId,
          docsUrl: docs(row.docsUrl, settings.documents || defaultDocuments),
        });
      } finally {
        await handle.close();
      }
    }
    return { ...settings, projects: [...rows.values()] };
  }
  async function add(id, doc) {
    requireValue(typeof id === 'string' && projectId.test(id));
    const registered = await registrations();
    const docsUrl = docs(doc, registered.documents || defaultDocuments);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await checkDirectory(dir);
    await mkdir(selectedDir, { recursive: true, mode: 0o700 });
    await checkDirectory(selectedDir);
    // Each project has its own atomically replaced record. Other project registrations
    // and private thread bindings survive concurrent updates and interrupted writes.
    const tmp = join(selectedDir, `.${randomUUID()}`);
    const file = await open(tmp, 'wx', 0o600);
    try {
      try {
        await file.writeFile(JSON.stringify({ projectId: id, docsUrl }));
      } finally {
        await file.close();
      }
      await rename(tmp, join(selectedDir, `${id}.json`));
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }
  async function readHandoff(id) {
    requireValue(threadId.test(id));
    let handle;
    try {
      await checkDirectory(dir);
      handle = await open(
        join(dir, `thread-handoff-${id}.json`),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      const stat = await handle.stat();
      requireValue(
        stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077) && stat.size <= 32768,
      );
      const h = JSON.parse(await handle.readFile('utf8'));
      if (h.threadId === id && typeof h.text === 'string') return h;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    } finally {
      await handle?.close();
    }
    return undefined;
  }
  return {
    load,
    add,
    readHandoff,
    loadPilot,
    loadExternalInventory: () => loadExternalInventory(config, dir),
    loadInventory: async (threads = [], force = false) => {
      const snapshot = await loadChatInventory(config, dir);
      return refreshCatalog ? refreshCatalog(snapshot, threads, force) : snapshot;
    },
  };
}

export function createPortfolio(
  config,
  {
    store,
    createProject,
    createThread,
    createClaudeSession,
    createConcordRoute,
    onThreadChange,
    authoredPrSource,
    observeCodex,
    readOpenCodex,
    now = Date.now,
  },
) {
  const uncertainReceipts = new Map();
  let openOwner,
    lastOpen,
    latestOpen,
    nextOpenPoll = 0;
  async function withOpenCatalog(raw, registrations, projects, force) {
    const snapshot = inventorySnapshot(raw, projects, registrations, now());
    const owner = raw?.syncThreadId;
    if (
      !threadId.test(owner) ||
      !registrations.some((thread) => thread.threadId === owner) ||
      !readOpenCodex
    ) {
      openOwner = lastOpen = latestOpen = undefined;
      return snapshot;
    }
    if (owner !== openOwner) {
      openOwner = owner;
      lastOpen = latestOpen = undefined;
      nextOpenPoll = 0;
    }
    if (force || now() >= nextOpenPoll) {
      nextOpenPoll = now() + 15000;
      latestOpen = null;
      try {
        const result = await readOpenCodex();
        if (result?.chats.every((chat) => chat.source === 'codex' && chat.open === true)) {
          const native = inventorySnapshot(
            { ...raw, sourceObservedAt: undefined, activityDisconnected: false, ...result },
            projects,
            registrations,
            now(),
          );
          latestOpen = new Set(result.chats.map((chat) => chat.id));
          lastOpen = { snapshot: native, observedAt: result.observedAt };
        }
      } catch {
        // A failed ownership or metadata observation never asserts a closed chat.
      }
    }
    if (!lastOpen) return snapshot;
    const current = latestOpen;
    const native = lastOpen.snapshot;
    if (current)
      snapshot.completeChatSources.codex = {
        ...snapshot.completeChatSources.codex,
        'codex-loaded': lastOpen.observedAt,
      };
    for (const item of snapshot.items) {
      if (current && item.inventorySource === 'codex' && !current.has(item.chatId)) item.nativeNotOpen = true;
    }
    const indexed = new Map([...snapshot.items, ...snapshot.pinnedItems].map((item) => [item.id, item]));
    const groups = new Map(snapshot.projects.map((project) => [project.id, project]));
    for (const list of ['items', 'pinnedItems']) {
      for (const item of native[list]) {
        const original = indexed.get(item.id);
        const nativeEvidence = { observedAt: lastOpen.observedAt, open: true, verified: !!current };
        if (original) {
          original.open = true;
          original.nativeOpen = true;
          original.chatEvidence['codex-loaded'] = nativeEvidence;
          if (
            current &&
            item.status !== 'stale' &&
            (original.status === 'stale' || Date.parse(lastOpen.observedAt) >= Date.parse(raw.observedAt))
          ) {
            Object.assign(original, withActivity(original, item.activityState));
          }
        } else {
          snapshot[list].push({
            ...(current ? item : withActivity(item, 'stale')),
            chatEvidence: { 'codex-loaded': nativeEvidence },
            open: true,
            nativeOpen: true,
          });
          const project = native.projects.find((project) => project.id === item.projectId);
          if (project && !groups.has(project.id)) groups.set(project.id, project);
        }
      }
    }
    snapshot.projects = [...groups.values()];
    if (Date.parse(lastOpen.observedAt) >= Date.parse(snapshot.sourceObservations.codex.observedAt)) {
      snapshot.sourceObservations.codex = {
        ...native.sourceObservations.codex,
        status: current ? native.sourceObservations.codex.status : 'stale',
      };
    }
    return snapshot;
  }
  let routes = new Map(),
    documents = new Map();
  const accounts = new Map();
  async function project(id, docsUrl) {
    const key = JSON.stringify([id, docsUrl]);
    if (!accounts.has(key)) accounts.set(key, createProject({ ...config, projectId: id, docsUrl }));
    try {
      return await accounts.get(key);
    } catch (error) {
      accounts.delete(key);
      throw error;
    }
  }
  // Snapshot requests can finish out of order. Publish only successful reads and
  // return the freshest completed read to both the periodic list and notifications.
  function orderedSource(source) {
    let next = 0,
      published = 0,
      latest;
    return {
      ...source,
      get latestSnapshot() {
        return latest;
      },
      async listSnapshot() {
        const generation = ++next;
        const snapshot = await source.listSnapshot();
        if (generation > published) {
          published = generation;
          latest = snapshot;
        }
        return latest;
      },
    };
  }
  const bindings = new Map();
  function bindSession(kind, registration, project) {
    const isCodex = kind === 'codex';
    const sessionId = isCodex ? registration.threadId : registration.sessionId;
    const id = `${isCodex ? 'codex' : 'claude-code'}:${sessionId}`;
    const scope = JSON.stringify([...keys.map((key) => config[key]), project]);
    const key = JSON.stringify([registration, scope]);
    const prior = bindings.get(kind);
    if (prior?.key === key) return prior.source;
    const binding = { key };
    const factory = isCodex ? createThread : createClaudeSession;
    binding.source = orderedSource(
      factory(registration, {
        ...(isCodex && { readHandoff: store.readHandoff, pilotThreadId: sessionId }),
        concordRoute: createConcordRoute?.({ kind, sessionId, scope }),
        async onStatusChange() {
          try {
            const snapshot = await binding.source.listSnapshot();
            const item = snapshot.items.find(
              (item) => item.id === id && item.sourceKind === `${kind}-thread` && item.threadId === sessionId,
            );
            if (!item || bindings.get(kind) !== binding) return;
            if (routes.get(id) === binding.source) onThreadChange?.(item);
          } catch {
            /* The next ordinary refresh can recover the observation. */
          }
        },
      }),
    );
    bindings.set(kind, binding);
    return binding.source;
  }
  let authoredRead;
  const authoredRow = { id: 'github:authored', title: 'My PRs', readOnly: true };
  let authoredSnapshot = { items: [], projects: [{ id: authoredRow.id, name: 'My PRs · loading' }] };
  async function readAuthored(force) {
    try {
      authoredSnapshot = await authoredPrSource.listSnapshot({ force });
    } catch {
      authoredSnapshot = undefined;
    }
  }
  async function listSnapshot({ force = false } = {}) {
    // A slow GitHub search must not delay the other rows or their controls.
    // Its latest completed observation is collected on the next board refresh.
    if (authoredPrSource && !authoredRead)
      authoredRead = readAuthored(force).finally(() => {
        authoredRead = undefined;
      });
    const settings = await store.load().catch(() => ({ projects: [], threads: [] }));
    const enrollment = await store.loadPilot?.().catch(() => undefined);
    const pilot =
      createClaudeSession &&
      enrollment &&
      settings.threads.some((t) => t.threadId === enrollment.codex.threadId)
        ? enrollment
        : undefined;
    const shared = pilot && { id: `shared-project:${pilot.projectId}`, name: pilot.title };
    const rows = new Map([[config.projectId, { projectId: config.projectId, docsUrl: config.docsUrl }]]);
    for (const p of settings.projects) rows.set(p.projectId, p);
    const entries = [...rows.values()].map((p) => ({
      id: p.projectId,
      get: () => project(p.projectId, p.docsUrl),
      docs: p.docsUrl,
    }));
    for (const thread of settings.threads) {
      const id = `codex-project:${thread.threadId}`;
      entries.push({
        id,
        title: /\p{Cc}/u.test(thread.title) ? 'Chat' : thread.title,
        get: () =>
          pilot?.codex.threadId === thread.threadId
            ? bindSession('codex', thread, pilot.projectId)
            : createThread(thread, { readHandoff: store.readHandoff }),
      });
    }
    if (!pilot) bindings.clear();
    if (pilot)
      entries.push({
        id: `claude-project:${pilot.claude.sessionId}`,
        get: () => bindSession('claude', pilot.claude, pilot.projectId),
      });
    const results = await Promise.all(
      entries.map(async (e) => {
        try {
          const src = await e.get(),
            snapshot = await src.listSnapshot();
          return { e, src, snapshot };
        } catch {
          return { e };
        }
      }),
    );
    if (authoredPrSource) results.splice(1, 0, { e: authoredRow, snapshot: authoredSnapshot });
    const seen = new Set(),
      next = new Map(),
      links = new Map(),
      items = [],
      completedIds = [],
      projects = [];
    for (const { e, src, snapshot } of results) {
      if (!snapshot) {
        projects.push({ id: e.id, name: `${e.title || 'Project'} · unavailable` });
        continue;
      }
      if (e === authoredRow && snapshot.unavailable)
        projects.push({ id: e.id, name: 'My PRs · unavailable' });
      else projects.push(...snapshot.projects);
      for (const item of snapshot.items) {
        requireValue(!seen.has(item.id) && item.projectId === e.id);
        seen.add(item.id);
        if (!e.readOnly) next.set(item.id, src);
        items.push(item);
      }
      if (e.docs) links.set(e.id, e.docs);
      completedIds.push(...(snapshot.completedIds || []));
    }
    const pinnedActivity = new Map();
    let chatgptActivityUnavailable = true;
    const completeChatSources = {};
    const sourceObservations = {
      ...inventorySnapshot(null, [], []).sourceObservations,
      ...externalInventorySnapshot(null, []).sourceObservations,
    };
    // Read-only inventory never registers a provider mutation route.
    try {
      const raw = await store.loadInventory?.(settings.threads, force);
      const chats = await withOpenCatalog(raw, settings.threads, projects, force);
      Object.assign(sourceObservations, chats.sourceObservations);
      Object.assign(completeChatSources, chats.completeChatSources);
      for (const project of chats.projects) projects.push(project);
      const pinnedPositions = new Map(items.map((item, index) => [item.id, index]));
      const observations = await applyCodexActivity(chats.items.concat(chats.pinnedItems), observeCodex);
      chatgptActivityUnavailable = chats.chatgptActivityUnavailable;
      for (const chat of observations) {
        const position = pinnedPositions.get(chat.id);
        if (position === undefined) {
          if (chat.projectId) items.push(chat);
          continue;
        }
        if (items[position].sourceKind === 'codex-thread' && chat.status !== 'stale') {
          pinnedActivity.set(position, chat);
        }
      }
    } catch {
      // Unavailable or invalid inventory leaves the authorized project sources usable.
    }
    // A missing or invalid external feed cannot hide the desktop catalog or enrolled rows.
    try {
      const external = externalInventorySnapshot(await store.loadExternalInventory?.(), projects);
      Object.assign(sourceObservations, external.sourceObservations);
      Object.assign(completeChatSources, external.completeChatSources);
      projects.push(...external.projects);
      items.push(...external.items.filter((item) => !seen.has(item.id)));
    } catch {
      // Retain independently verified sources.
    }
    if (pilot) {
      // Only the two exact registrations acquire the shared identity. A native
      // project or chat with a matching title stays in its own inventory row.
      const codexProject = `codex-project:${pilot.codex.threadId}`,
        claudeProject = `claude-project:${pilot.claude.sessionId}`;
      const index = projects.findIndex((p) => p.id === codexProject);
      if (index >= 0) projects.splice(index, 1, shared);
      const claudeIndex = projects.findIndex((p) => p.id === claudeProject);
      if (claudeIndex >= 0) projects.splice(claudeIndex, 1);
      const ids = new Set([`codex:${pilot.codex.threadId}`, `claude-code:${pilot.claude.sessionId}`]);
      for (let i = 0; i < items.length; i++) {
        let item = items[i];
        if (!ids.has(item.id)) continue;
        const kind = item.sourceKind === 'codex-thread' ? 'codex' : 'claude';
        item = bindings.get(kind)?.source.latestSnapshot?.items.find((chat) => chat.id === item.id) || item;
        items[i] = { ...item, projectId: shared.id, projectName: shared.name };
      }
    }
    // A pilot notification can refresh a native pad while the catalogs are loading.
    // Use inventory activity only when that latest native observation is still stale.
    for (const [position, chat] of pinnedActivity) {
      const item = items[position];
      if (item.status === 'stale') {
        items[position] = {
          ...item,
          status: chat.status,
          priority: chat.priority,
          needsAttention: chat.needsAttention,
        };
      }
    }
    routes = next;
    documents = links;
    return {
      items,
      completedIds,
      projects,
      chatgptActivityUnavailable,
      sourceObservations,
      completeChatSources,
    };
  }
  function route(id) {
    const src = routes.get(id);
    requireValue(src);
    return src;
  }
  async function available() {
    return (await project(config.projectId, config.docsUrl)).listProjects();
  }
  return {
    listSnapshot,
    docsUrl: (id) => documents.get(id),
    async answer(intent) {
      const source = route(intent.id);
      try {
        return await source.answer(intent);
      } catch (error) {
        if (error.code === 'ANSWER_OUTCOME_UNKNOWN') uncertainReceipts.set(intent.id, source);
        throw error;
      }
    },
    async readReceipt(intent) {
      const source = uncertainReceipts.get(intent.id) || route(intent.id);
      try {
        const result = await source.readReceipt(intent);
        uncertainReceipts.delete(intent.id);
        return result;
      } catch (error) {
        if (error.code === 'ANSWER_NO_LONGER_CURRENT') uncertainReceipts.delete(intent.id);
        throw error;
      }
    },
    dispatchDraft: (intent) => route(intent.item.id).dispatchDraft(intent),
    async choices() {
      const settings = await store.load();
      return {
        projects: await available(),
        selected: [config.projectId, ...settings.projects.map((p) => p.projectId)],
        threads: settings.threads.map((t) => t.title),
        documents: settings.documents || (config.docsUrl ? [config.docsUrl] : []),
      };
    },
    async add(id, url) {
      requireValue((await available()).some((p) => p.id === id));
      await store.add(id, url);
    },
  };
}
