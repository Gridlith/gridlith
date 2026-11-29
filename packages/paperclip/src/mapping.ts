// SPDX-License-Identifier: Apache-2.0
import type { AttentionRequest, Entity, Run, Task, TaskStatus } from '@gridlith/core';
import { invalid, record, segment, text } from './client.js';

export interface ProjectMapping {
  projectId: string;
  workstreamId: string;
  workstreamName: string;
  ownerId: string;
  goal: string;
}
export interface Losses {
  unassignedIssues: number;
  outOfScopeIssues: number;
  redactedRuns: number;
  unmappedRuns: number;
  unmappedCards: number;
  unknownTaskStatuses: number;
  unknownRunStatuses: number;
  unmappedProjectStatuses: number;
  staleCards: number;
}
export const newLosses = (): Losses => ({
  unassignedIssues: 0,
  outOfScopeIssues: 0,
  redactedRuns: 0,
  unmappedRuns: 0,
  unmappedCards: 0,
  unknownTaskStatuses: 0,
  unknownRunStatuses: 0,
  unmappedProjectStatuses: 0,
  staleCards: 0,
});
export type SourceLink = (...segments: string[]) => string;
const taskStates: Readonly<Record<string, TaskStatus>> = {
  backlog: 'queued',
  todo: 'queued',
  in_progress: 'running',
  in_review: 'review',
  blocked: 'blocked',
  done: 'done',
  cancelled: 'cancelled',
};
const runStates: Readonly<Record<string, TaskStatus>> = {
  queued: 'queued',
  scheduled_retry: 'queued',
  running: 'running',
  succeeded: 'done',
  failed: 'failed',
  timed_out: 'failed',
  cancelled: 'cancelled',
};
function status(table: Readonly<Record<string, TaskStatus>>, v: unknown): TaskStatus {
  const key = text(v, 100);
  return Object.hasOwn(table, key) ? (table[key] ?? 'unknown') : 'unknown';
}
export function revision(v: unknown): { revision?: string } {
  if (v === undefined || v === null) return {};
  const stamp = text(v, 64);
  if (!Number.isFinite(Date.parse(stamp))) invalid();
  return { revision: stamp };
}
export function put<T extends Entity>(map: Map<string, T>, item: T) {
  const existing = map.get(item.id);
  if (existing && JSON.stringify(existing) !== JSON.stringify(item))
    throw new Error('Conflicting Paperclip rows; retry the snapshot.');
  map.set(item.id, item);
}
export function mapIssue(
  row: Record<string, unknown>,
  project: string,
  company: string,
  link: SourceLink,
  loss: Losses,
): Task | undefined {
  if (row.companyId !== company) invalid();
  if (row.projectId === null) {
    loss.unassignedIssues++;
    return;
  }
  if (row.projectId !== project) {
    loss.outOfScopeIssues++;
    return;
  }
  const id = segment(row.id),
    state = status(taskStates, row.status);
  if (state === 'unknown') loss.unknownTaskStatuses++;
  return {
    type: 'task',
    id,
    externalId: id,
    projectId: project,
    title: text(row.title),
    status: state,
    ...revision(row.updatedAt),
    sourceUrl: link('issues', id),
  };
}
export function mapRun(
  row: Record<string, unknown>,
  company: string,
  tasks: Map<string, Task>,
  link: SourceLink,
  loss: Losses,
): Run | undefined {
  if (row.redacted !== undefined && typeof row.redacted !== 'boolean') invalid();
  if (row.redacted === true) {
    loss.redactedRuns++;
    return;
  }
  if (row.companyId !== company) invalid();
  if (row.scopeKind !== 'issue' || typeof row.issueId !== 'string' || !tasks.has(row.issueId)) {
    loss.unmappedRuns++;
    return;
  }
  const id = segment(row.id),
    agent = segment(row.agentId),
    state = status(runStates, row.status);
  if (state === 'unknown') loss.unknownRunStatuses++;
  return {
    type: 'run',
    id,
    externalId: id,
    taskId: row.issueId,
    status: state,
    ...revision(row.updatedAt),
    sourceUrl: link('agents', agent, 'runs', id),
  };
}
interface Card {
  cardId: string;
  leadId: string | null;
  group: string;
  entity: AttentionRequest;
}
export function mapCard(
  row: Record<string, unknown>,
  company: string,
  projects: Set<string>,
  tasks: Map<string, Task>,
  link: SourceLink,
  loss: Losses,
): Card | undefined {
  if (row.companyId !== company) invalid();
  const subject = record(row.subject);
  if (subject.companyId !== company) invalid();
  const related = row.relatedIssue === null ? undefined : record(row.relatedIssue);
  if (related && (related.companyId !== company || related.kind !== 'issue')) invalid();
  const taskRef = related ?? (subject.kind === 'issue' ? subject : undefined);
  const task = taskRef ? tasks.get(text(taskRef.id)) : undefined;
  const projectRef = row.project === null ? undefined : text(record(row.project).id);
  if (
    (taskRef && !task) ||
    (projectRef && (!projects.has(projectRef) || (task && task.projectId !== projectRef)))
  ) {
    loss.unmappedCards++;
    return;
  }
  const projectId = task?.projectId ?? projectRef;
  if (!projectId) {
    loss.unmappedCards++;
    return;
  }
  const cardId = text(row.id),
    key = row.obligationKey === null ? null : text(row.obligationKey);
  const group = JSON.stringify(key ? ['obligation', key] : ['card', text(row.dedupKey)]);
  const leadId = row.obligationLeadId === null ? null : text(row.obligationLeadId);
  if (typeof row.required !== 'boolean') invalid();
  if (row.stale !== null) {
    record(row.stale);
    loss.staleCards++;
  }
  const audience = record(row.audience);
  const owner = audience.kind === 'user' && audience.userId !== null ? segment(audience.userId) : undefined;
  const kind = text(row.sourceKind, 80);
  const reason =
    kind === 'review'
      ? 'review'
      : ['approval', 'decision', 'issue_thread_interaction'].includes(kind) && owner
        ? 'human'
        : 'provider';
  const entity: AttentionRequest = {
    type: 'attention',
    id: group,
    externalId: cardId,
    projectId,
    ...(task ? { taskId: task.id } : {}),
    ...(owner ? { ownerId: owner } : {}),
    reason,
    blocking: row.required,
    resolved: false,
    ...revision(row.updatedAt),
    sourceUrl: task ? link('issues', task.id) : link('projects', projectId),
  };
  return { cardId, group, leadId, entity };
}
export function groupedCards(cards: Iterable<Card>): AttentionRequest[] {
  const groups = new Map<string, Card[]>();
  for (const c of cards) {
    const group = groups.get(c.group) ?? [];
    group.push(c);
    groups.set(c.group, group);
  }
  return Array.from(groups.values(), (members) => {
    members.sort(
      (a, b) =>
        Number(b.cardId === b.leadId) - Number(a.cardId === a.leadId) ||
        (a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0),
    );
    const lead = members[0];
    if (!lead) invalid();
    if (members.some((c) => c.entity.projectId !== lead.entity.projectId)) invalid();
    return { ...lead.entity, blocking: members.some((c) => c.entity.blocking) };
  });
}
