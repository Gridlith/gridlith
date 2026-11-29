// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { Entity, EntityType, Project, Run, Scope, Snapshot, Task } from '@gridlith/core';
import {
  ProviderAccessDenied,
  type ReadProvider,
  type SnapshotRequest,
  validateScope,
  validateSnapshot,
} from '@gridlith/provider-sdk';
import {
  invalid,
  makeReader,
  number,
  origin,
  REFERENCE_COMMIT,
  record,
  rows,
  segment,
  type Transport,
  text,
} from './client.js';
import {
  groupedCards,
  type Losses,
  mapCard,
  mapIssue,
  mapRun,
  newLosses,
  type ProjectMapping,
  put,
  revision,
} from './mapping.js';

export { type Losses, type ProjectMapping, REFERENCE_COMMIT };
export interface PaperclipOptions extends Transport {
  workspaceId: string;
  companyId: string;
  companyPrefix: string;
  companyName: string;
  projects: readonly ProjectMapping[];
  issuePageSize?: number;
  attentionPageSize?: number;
  runLimit?: number;
  now?: () => number;
}
export interface BuildInfo {
  referenceCommit: string;
  serverVersion: string | null;
  reportedCommit: string | null;
  matchesReference: boolean | null;
}
export interface Evidence {
  observedAt: number;
  attentionGeneratedAt: string;
  runWindowLimit: number;
  runRowsRead: number;
  losses: Losses;
}
export function createPaperclipProvider(options: PaperclipOptions): ReadProvider & {
  readonly scope: Scope;
  readonly buildInfo: BuildInfo | null;
  readonly evidence: Evidence | null;
} {
  const base = origin(options.origin),
    company = segment(options.companyId),
    prefix = segment(options.companyPrefix),
    companyName = text(options.companyName);
  const scope = Object.freeze({
    workspaceId: text(options.workspaceId),
    providerInstanceId: `paperclip-${createHash('sha256')
      .update(JSON.stringify([base, company]))
      .digest('hex')}`,
  });
  validateScope(scope);
  const issueSize = number(options.issuePageSize ?? 100, 1, 100),
    attentionSize = number(options.attentionPageSize ?? 50, 1, 100),
    runLimit = number(options.runLimit ?? 50, 1, 100);
  if (!Array.isArray(options.projects) || !options.projects.length || options.projects.length > 16) invalid();
  const mapped = new Map<string, ProjectMapping>(),
    workstreams = new Map<string, string>();
  for (const raw of options.projects) {
    const projectId = segment(raw.projectId),
      workstreamId = segment(raw.workstreamId),
      workstreamName = text(raw.workstreamName);
    if (
      mapped.has(projectId) ||
      (workstreams.has(workstreamId) && workstreams.get(workstreamId) !== workstreamName)
    )
      invalid();
    mapped.set(projectId, {
      projectId,
      workstreamId,
      workstreamName,
      ownerId: segment(raw.ownerId),
      goal: text(raw.goal, 4096),
    });
    workstreams.set(workstreamId, workstreamName);
  }
  const read = makeReader(options),
    now = options.now ?? Date.now;
  const companyPath = `companies/${company}/`;
  const link = (...pieces: string[]) =>
    new URL(`/${[prefix, ...pieces].map((p) => encodeURIComponent(segment(p))).join('/')}`, base).href;
  let links = new Map<string, string>(),
    buildInfo: BuildInfo | null = null,
    evidence: Evidence | null = null;
  function key(type: EntityType, id: string) {
    return JSON.stringify([type, id]);
  }
  async function withAccess<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ProviderAccessDenied) {
        links = new Map();
        evidence = null;
        buildInfo = null;
      }
      throw error;
    }
  }
  async function snapshot({ signal, previousSequence }: SnapshotRequest): Promise<Snapshot> {
    return withAccess(async () => {
      const get = read(signal),
        loss = newLosses(),
        tasks = new Map<string, Task>(),
        runs = new Map<string, Run>(),
        projects = new Map<string, Project>();
      const entities: Entity[] = [
        { type: 'organization', id: company, externalId: company, name: companyName },
      ];
      for (const [id, name] of workstreams)
        entities.push({ type: 'workstream', id, organizationId: company, name });
      const sourceProjects = rows(await get(`${companyPath}projects`, { includeArchived: 'true' }));
      for (const row of sourceProjects) {
        if (row.companyId !== company) invalid();
        const id = segment(row.id),
          mapping = mapped.get(id);
        if (!mapping) continue;
        if (!['backlog', 'planned', 'in_progress'].includes(text(row.status))) loss.unmappedProjectStatuses++;
        if (row.archivedAt !== null && !revision(row.archivedAt).revision) invalid();
        put(projects, {
          type: 'project',
          id,
          externalId: id,
          name: text(row.name),
          workstreamId: mapping.workstreamId,
          ownerId: mapping.ownerId,
          goal: mapping.goal,
          acceptanceCriteria: [],
          mode: 'continuous',
          closurePolicy: 'owner-confirm',
          lifecycle: row.archivedAt ? 'archived' : 'active',
          requiredTaskIds: [],
          requiredArtifactIds: [],
          sourceUrl: link('projects', id),
          ...revision(row.updatedAt),
        });
      }
      if (projects.size !== mapped.size) throw new ProviderAccessDenied();
      for (const id of projects.keys()) {
        let after: string | undefined;
        for (;;) {
          const page = rows(
            await get(`${companyPath}issues`, {
              projectId: id,
              projection: 'index',
              sortField: 'id',
              sortDir: 'asc',
              limit: String(issueSize),
              ...(after ? { afterId: after } : {}),
            }),
            issueSize,
          );
          for (const row of page) {
            const task = mapIssue(row, id, company, link, loss);
            if (task) put(tasks, task);
          }
          if (page.length < issueSize) break;
          const next = segment(page.at(-1)?.id);
          if (after && next <= after) invalid();
          after = next;
        }
      }
      const runRows = rows(
        await get(`${companyPath}heartbeat-runs`, { summary: 'true', limit: String(runLimit) }),
        runLimit,
      );
      for (const row of runRows) {
        const run = mapRun(row, company, tasks, link, loss);
        if (run) put(runs, run);
      }
      const cards = new Map<string, NonNullable<ReturnType<typeof mapCard>>>(),
        cursors = new Set<string>();
      let cursor: string | undefined, attentionGeneratedAt: string | undefined;
      const projectIds = new Set(projects.keys());
      for (;;) {
        const feed = record(
          await get(`${companyPath}attention`, {
            view: 'mine',
            limit: String(attentionSize),
            ...(cursor ? { cursor } : {}),
          }),
        );
        if (feed.companyId !== company) invalid();
        const stamp = text(feed.generatedAt, 64);
        if (!Number.isFinite(Date.parse(stamp))) invalid();
        attentionGeneratedAt = stamp;
        for (const row of rows(feed.items, 512)) {
          const card = mapCard(row, company, projectIds, tasks, link, loss);
          if (card) {
            const previous = cards.get(card.cardId);
            if (previous && JSON.stringify(previous) !== JSON.stringify(card)) invalid();
            cards.set(card.cardId, card);
          }
        }
        if (feed.nextCursor === null) break;
        cursor = text(feed.nextCursor, 1024);
        if (cursors.has(cursor)) invalid();
        cursors.add(cursor);
      }
      entities.push(
        ...projects.values(),
        ...tasks.values(),
        ...runs.values(),
        ...groupedCards(cards.values()),
      );
      entities.sort((a, b) =>
        a.type < b.type ? -1 : a.type > b.type ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      );
      const sequence = previousSequence === null ? 0 : previousSequence + 1;
      const observedAt = now(),
        result: Snapshot = {
          type: 'snapshot',
          schemaVersion: 1,
          scope,
          sequence,
          observedAt,
          complete: true,
          entities,
        };
      validateSnapshot(result, scope);
      const nextLinks = new Map<string, string>();
      for (const e of entities) if (e.sourceUrl) nextLinks.set(key(e.type, e.id), e.sourceUrl);
      links = nextLinks;
      evidence = {
        observedAt,
        attentionGeneratedAt,
        runWindowLimit: runLimit,
        runRowsRead: runRows.length,
        losses: loss,
      };
      return result;
    });
  }
  return {
    scope,
    get buildInfo() {
      return buildInfo ? { ...buildInfo } : null;
    },
    get evidence() {
      return evidence ? { ...evidence, losses: { ...evidence.losses } } : null;
    },
    async discover(signal) {
      return withAccess(async () => {
        const health = record(await read(signal)('health'));
        if (health.status !== 'ok') throw new Error('Paperclip is not ready.');
        const rawVersion = health.serverVersion ?? health.version;
        const serverVersion =
          typeof rawVersion === 'string' && /^[\dv][a-z\d.+_-]{0,95}$/i.test(rawVersion) ? rawVersion : null;
        const reportedCommit =
          typeof health.commit === 'string' && /^[a-f0-9]{7,40}$/i.test(health.commit)
            ? health.commit.toLowerCase()
            : null;
        buildInfo = {
          referenceCommit: REFERENCE_COMMIT,
          serverVersion,
          reportedCommit,
          matchesReference: reportedCommit?.length === 40 ? reportedCommit === REFERENCE_COMMIT : null,
        };
        return { protocolVersion: 1, scope, capabilities: { poll: true, subscribe: false, deepLink: true } };
      });
    },
    snapshot,
    async poll(req) {
      return { kind: 'snapshot', snapshot: await snapshot(req) };
    },
    deepLink(type, id) {
      return links.get(key(type, id));
    },
  };
}
