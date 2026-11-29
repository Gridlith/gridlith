// SPDX-License-Identifier: Apache-2.0
import { type AttentionRequest, type Project, type Scope, scopeKey, type Task } from './domain.js';
import { type ExecutionState, type Freshness, getEntities, getFreshness } from './reducer.js';

export interface MatrixSlots {
  readonly scopeKey: string;
  readonly tasksByProject: ReadonlyMap<string, readonly string[]>;
}
export interface MatrixOptions {
  readonly nowMs: number;
  readonly ttlMs: number;
  readonly attentionOnly?: boolean;
  readonly focusProjectId?: string;
  readonly foldedWorkstreamIds?: readonly string[];
  readonly acknowledgedClosedIds?: readonly string[];
}
export interface TaskSelection {
  readonly scope: Scope;
  readonly taskId: string;
}
export interface MatrixCell {
  readonly task: Task;
  readonly selection: TaskSelection;
  readonly attention: AttentionRequest | null;
}
export interface ProjectSummary {
  readonly project: Project;
  readonly taskCount: number;
  readonly attentionCount: number;
  readonly projectAttention?: readonly AttentionRequest[];
}
export interface MatrixColumn {
  readonly kind: 'project' | 'group';
  readonly id: string;
  readonly label: string;
  readonly workstreamId: string;
  readonly workstreamName: string;
  readonly projects: readonly ProjectSummary[];
  readonly cells: readonly (MatrixCell | null)[];
}
export interface SessionMatrix {
  readonly slots: MatrixSlots;
  readonly freshness: Freshness;
  readonly columns: readonly MatrixColumn[];
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
function priority(attention: AttentionRequest) {
  if (attention.blocking && attention.reason === 'human') return 0;
  if (attention.blocking) return 1;
  return { human: 2, review: 3, collaboration: 4, provider: 5 }[attention.reason];
}

/** Pass the preceding projection's slots to preserve holes and append new tasks during reconciliation. */
export function projectMatrix(
  state: ExecutionState,
  scope: Scope,
  options: MatrixOptions,
  previous?: MatrixSlots,
): SessionMatrix {
  const key = scopeKey(scope);
  const slots = new Map(key === previous?.scopeKey ? previous.tasksByProject : []);
  const entities = getEntities(state, scope);
  const tasks = entities.filter((entity) => entity.type === 'task');
  const projects = entities.filter((entity) => entity.type === 'project');
  const requests = entities.filter(
    (entity) => entity.type === 'attention' && !entity.resolved,
  ) as AttentionRequest[];
  requests.sort((a, b) => priority(a) - priority(b) || compare(a.id, b.id));
  const columns: MatrixColumn[] = [];
  const groups = entities
    .filter((entity) => entity.type === 'workstream')
    .sort((a, b) => compare(a.id, b.id));
  for (const group of groups) {
    const tracks: MatrixColumn[] = [];
    const members = projects
      .filter((project) => project.workstreamId === group.id)
      .sort((a, b) => compare(a.id, b.id));
    for (const project of members) {
      const clips = new Map(
        tasks.filter((task) => task.projectId === project.id).map((task) => [task.id, task]),
      );
      const known = new Set(slots.get(project.id));
      for (const id of [...clips.keys()].sort()) known.add(id);
      const order = [...known];
      slots.set(project.id, order);
      if (
        project.lifecycle === 'archived' ||
        (project.lifecycle === 'closed' && options.acknowledgedClosedIds?.includes(project.id))
      )
        continue;
      if (options.focusProjectId !== undefined && options.focusProjectId !== project.id) continue;
      const open = requests.filter((request) => request.projectId === project.id);
      if (options.attentionOnly && !open.length) continue;
      const cells = order.map((id) => {
        const task = clips.get(id);
        const attention = open.find((request) => request.taskId === id) ?? null;
        if (!task || (options.attentionOnly && !attention)) return null;
        return { task, selection: { scope, taskId: id }, attention };
      });
      tracks.push({
        kind: 'project',
        id: project.id,
        label: project.name,
        workstreamId: group.id,
        workstreamName: group.name,
        projects: [
          {
            project,
            taskCount: clips.size,
            attentionCount: open.length,
            projectAttention: open.filter((request) => request.taskId === undefined),
          },
        ],
        cells,
      });
    }
    if (!options.focusProjectId && options.foldedWorkstreamIds?.includes(group.id) && tracks.length) {
      columns.push({
        kind: 'group',
        id: group.id,
        label: group.name,
        workstreamId: group.id,
        workstreamName: group.name,
        projects: tracks.flatMap((track) => track.projects),
        cells: [],
      });
    } else columns.push(...tracks);
  }
  return {
    slots: { scopeKey: key, tasksByProject: slots },
    freshness: getFreshness(state, scope, options.nowMs, options.ttlMs),
    columns,
  };
}

export interface MatrixViewport {
  readonly columnBank: number;
  readonly rowPage: number;
  readonly columnBanks: number;
  readonly rowPages: number;
  readonly width: number;
  readonly height: number;
  readonly columns: readonly MatrixColumn[];
}
/** Bank numbers are zero-based. Cells retain their row even if a neighboring track has fewer clips. */
export function getViewport(
  matrix: SessionMatrix,
  columnBank = 0,
  rowPage = 0,
  width = 8,
  height = 8,
): MatrixViewport {
  if (
    ![width, height].every((n) => Number.isSafeInteger(n) && n > 0) ||
    ![columnBank, rowPage].every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    throw new RangeError('Invalid viewport bounds');
  const columnBanks = Math.max(1, Math.ceil(matrix.columns.length / width));
  const rowPages = Math.max(
    1,
    Math.ceil(matrix.columns.reduce((max, column) => Math.max(max, column.cells.length), 0) / height),
  );
  const bank = Math.min(columnBank, columnBanks - 1);
  const page = Math.min(rowPage, rowPages - 1);
  const columns = matrix.columns.slice(bank * width, (bank + 1) * width).map((column) => ({
    ...column,
    cells: column.cells.slice(page * height, (page + 1) * height),
  }));
  return { columnBank: bank, rowPage: page, columnBanks, rowPages, width, height, columns };
}
export function selectAt(viewport: MatrixViewport, x: number, y: number): TaskSelection | null {
  return viewport.columns[x]?.cells[y]?.selection ?? null;
}
