// SPDX-License-Identifier: Apache-2.0
import { getEntities, initialState, projectMatrix, reduce, scopeKey } from './core/index.js';
import { connectLiveView, pairingCode, pairTab } from './live-view.mjs';

const select = document.getElementById('providers');
const list = document.getElementById('sources');
const pairing = document.getElementById('pair-status');
const sources = new Map();
function node(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
}
function projectContent(matrix, entities) {
  const runsByTask = new Map();
  for (const entity of entities) {
    if (entity.type !== 'run') continue;
    const statuses = runsByTask.get(entity.taskId) ?? [];
    statuses.push(entity.status);
    runsByTask.set(entity.taskId, statuses);
  }
  const fragment = document.createDocumentFragment();
  for (const column of matrix.columns) {
    const project = column.projects[0];
    const track = node('details');
    track.dataset.project = project.project.id;
    track.append(
      node(
        'summary',
        `${project.project.name} · ${project.taskCount} tasks · ${project.attentionCount} attention requests`,
      ),
    );
    track.append(node('p', column.workstreamName));
    for (const request of project.projectAttention ?? [])
      track.append(node('p', `Project attention · ${request.reason}`));
    const tasks = node('ul');
    for (const cell of column.cells) {
      if (!cell) continue;
      const attention = cell.attention ? ` · ${cell.attention.reason} attention` : '';
      const runs = runsByTask.get(cell.task.id);
      const attempts = runs ? ` · recent runs: ${runs.join(', ')}` : '';
      tasks.append(node('li', `${cell.task.title} · ${cell.task.status}${attention}${attempts}`));
    }
    track.append(tasks);
    fragment.append(track);
  }
  if (!matrix.columns.length) fragment.append(node('p', 'No visible project tracks.'));
  return fragment;
}
function install({ id, label, kind }, credential) {
  const section = node('section');
  section.setAttribute('aria-labelledby', `heading-${id}`);
  const heading = node('h2', label);
  heading.id = `heading-${id}`;
  const status = node('p', 'Checking access…');
  status.setAttribute('role', 'status');
  const content = node('div');
  section.append(heading, status, content);
  list.append(section);
  select.append(new Option(label, id));
  const providerName = kind === 'paperclip' ? 'Paperclip' : 'Paradev';
  let slots, identity;
  const refresh = connectLiveView({
    credential,
    path: `/session/source/${id}`,
    source: providerName,
    interactionRoot: section,
    show(snapshot, _origin, data) {
      if (kind === 'paradev') {
        if (typeof data.workspaceName !== 'string' || !data.workspaceName.trim()) throw new Error();
        content.replaceChildren(node('p', `Workspace: ${data.workspaceName}`));
        status.textContent = 'Paradev · workspace observed. Project, task, run and closure data unavailable.';
        return;
      }
      if (snapshot?.type !== 'snapshot' || snapshot.complete !== true) throw new Error();
      const key = scopeKey(snapshot.scope);
      if (identity !== undefined && key !== identity) throw new Error();
      const state = reduce(initialState(), snapshot);
      const matrix = projectMatrix(state, snapshot.scope, { nowMs: Date.now(), ttlMs: 15000 }, slots);
      if (matrix.freshness !== 'fresh') throw new Error();
      const opened = new Set(
        [...content.querySelectorAll('details[open]')].map((track) => track.dataset.project),
      );
      const focused = content.contains(document.activeElement)
        ? document.activeElement.closest('details')?.dataset.project
        : undefined;
      content.replaceChildren(projectContent(matrix, getEntities(state, snapshot.scope)));
      for (const track of content.querySelectorAll('details')) {
        track.open = opened.has(track.dataset.project);
        if (track.dataset.project === focused) track.querySelector('summary').focus({ preventScroll: true });
      }
      slots = matrix.slots;
      identity = key;
      status.textContent = 'Paperclip · configured projects, tasks, recent runs and personal attention.';
    },
    clear(message) {
      slots = undefined;
      content.replaceChildren();
      status.textContent = message;
    },
  });
  sources.set(id, { section, refresh });
}
select.addEventListener('change', () => {
  for (const [key, source] of sources) source.section.hidden = Boolean(select.value && key !== select.value);
});
document.getElementById('refresh').addEventListener('click', () => {
  for (const source of sources.values()) if (!source.section.hidden) void source.refresh();
});
try {
  const result = await pairTab(pairingCode(), AbortSignal.timeout(10000));
  if (!result || !Array.isArray(result.sources) || result.sources.length < 1 || result.sources.length > 8)
    throw new Error();
  const ids = new Set();
  for (const source of result.sources) {
    if (
      !source ||
      !['paperclip', 'paradev'].includes(source.kind) ||
      typeof source.id !== 'string' ||
      !/^[a-z][a-z0-9-]{0,31}$/.test(source.id) ||
      ids.has(source.id) ||
      typeof source.label !== 'string' ||
      !source.label.trim() ||
      source.label.length > 80
    )
      throw new Error();
    ids.add(source.id);
  }
  for (const source of result.sources) install(source, result.token);
  pairing.hidden = true;
} catch {
  pairing.textContent = 'Open a new pairing link from the local operator.';
}
