// SPDX-License-Identifier: Apache-2.0
import { getEntities, getViewport, initialState, projectMatrix, reduce, selectAt } from './core/index.js';

const live = location.pathname === '/paperclip';
const fixture = live ? null : await import('./fixture.mjs');
const emptyScope = { workspaceId: 'unpaired', providerInstanceId: 'none' };
let scope = fixture?.scope ?? emptyScope;
let sourceOrigin,
  refreshLive,
  liveStatus = 'Checking Paperclip access…';

const seed = fixture?.snapshot();
let state = seed ? reduce(initialState(), seed) : initialState();
let now = seed?.observedAt ?? Date.now();
let sequence = seed?.sequence ?? 0;
let connected = true;
let matrix;
let viewport;
let selected;
let bank = 0,
  page = 0;
const folded = new Set();
const el = (id) => document.getElementById(id);
const make = (tag, text) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
};
const entities = () => getEntities(state, scope);
let groups = [],
  projects = [];
el('signal').textContent = live ? 'Paperclip' : 'Simulator';
el('workspace').textContent = live ? 'Paperclip workspace' : 'Studio workspace';
el('provider-label').textContent = live ? 'Paperclip' : 'Synthetic provider';
function rebuildControls() {
  const focus = el('focus').value;
  el('focus').replaceChildren(new Option('All projects', ''));
  el('groups').replaceChildren();
  groups = entities().filter((item) => item.type === 'workstream');
  projects = entities().filter((item) => item.type === 'project');
  for (const project of projects) {
    const option = make('option', project.name);
    option.value = project.id;
    el('focus').append(option);
  }
  for (const group of groups) {
    const button = make('button');
    button.addEventListener('click', () => {
      if (folded.has(group.id)) folded.delete(group.id);
      else folded.add(group.id);
      el('focus').value = '';
      render();
    });
    button.dataset.group = group.id;
    el('groups').append(button);
  }
  if (projects.some((p) => p.id === focus)) el('focus').value = focus;
}
rebuildControls();
function setMode(attention) {
  el('attention').setAttribute('aria-pressed', String(attention));
  el('portfolio').setAttribute('aria-pressed', String(!attention));
  el('focus').value = '';
  bank = 0;
  page = 0;
  render();
}
el('attention').addEventListener('click', () => setMode(true));
el('portfolio').addEventListener('click', () => setMode(false));
el('focus').addEventListener('change', () => {
  bank = 0;
  page = 0;
  render();
});
for (const [id, change] of [
  ['prev-bank', () => bank--],
  ['next-bank', () => bank++],
  ['prev-page', () => page--],
  ['next-page', () => page++],
]) {
  el(id).addEventListener('click', () => {
    change();
    render();
  });
}
el('connection').addEventListener('click', () => {
  if (live) {
    void refreshLive?.();
    return;
  }
  connected = !connected;
  now++;
  state = reduce(
    state,
    connected
      ? { ...seed, sequence: ++sequence, observedAt: now }
      : { type: 'connection', scope, schemaVersion: 1, connected: false, observedAt: now },
  );
  render();
});
function showInspector() {
  const pane = el('inspector');
  pane.replaceChildren();
  const items = entities();
  const task = items.find((item) => item.type === 'task' && item.id === selected?.taskId);
  if (!task) {
    pane.append(make('p', 'Select a task to inspect its run and evidence.'));
    return;
  }
  const project = projects.find((item) => item.id === task.projectId);
  pane.append(make('h2', task.title), make('p', project.name));
  const rows = make('dl');
  const runs = items.filter((item) => item.type === 'run' && item.taskId === task.id);
  const artifacts = items.filter(
    (item) => item.type === 'artifact' && item.taskId === task.id && item.projectId === task.projectId,
  );
  const requests = items.filter(
    (item) =>
      item.type === 'attention' &&
      item.taskId === task.id &&
      item.projectId === task.projectId &&
      !item.resolved,
  );
  for (const [label, value] of [
    ['Lifecycle', task.status],
    ['Attention', requests.map((item) => item.reason).join(', ') || 'None'],
    ['Runs', runs.map((item) => `${item.id} · ${item.status}`).join(', ') || 'None'],
    ['Artifacts', artifacts.map((item) => `${item.id} · ${item.state}`).join(', ') || 'None'],
    ['Revision', task.revision ?? 'Unknown'],
    ['Provider', matrix.freshness],
  ])
    rows.append(make('dt', label), make('dd', value));
  pane.append(rows);
  if (task.sourceUrl) {
    try {
      const url = new URL(task.sourceUrl);
      if (
        ['https:', 'http:'].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        (!live ||
          (url.origin === sourceOrigin &&
            !url.search &&
            !url.hash &&
            /^\/[A-Za-z0-9][A-Za-z0-9_-]*\/issues\/[A-Za-z0-9][A-Za-z0-9_-]*$/.test(url.pathname) &&
            url.pathname.split('/').at(-1) === task.id))
      ) {
        const a = make('a', 'Open source');
        a.href = url.href;
        a.rel = 'noopener noreferrer';
        a.target = '_blank';
        pane.append(a);
      }
    } catch {
      /* A malformed source location cannot be opened. */
    }
  }
  if (live) return;
  const details = make('details');
  details.append(make('summary', 'View fixture source'), make('pre', JSON.stringify(task, null, 2)));
  pane.append(details);
}
function choose(button, open = false) {
  selected = selectAt(viewport, Number(button.dataset.x), Number(button.dataset.y));
  if (!selected) return;
  for (const clip of document.querySelectorAll('.clip'))
    clip.setAttribute('aria-pressed', String(clip === button));
  showInspector();
  if (open) {
    const source = el('inspector').querySelector('a');
    if (source) source.click();
    else if (!live) el('inspector').querySelector('details').open = true;
  }
}
function render() {
  const attentionOnly = el('attention').getAttribute('aria-pressed') === 'true';
  matrix = projectMatrix(
    state,
    scope,
    {
      nowMs: live ? Date.now() : now,
      ttlMs: live ? 15000 : 20,
      attentionOnly,
      focusProjectId: el('focus').value || undefined,
      foldedWorkstreamIds: [...folded],
    },
    matrix?.slots,
  );
  viewport = getViewport(matrix, bank, page);
  bank = viewport.columnBank;
  page = viewport.rowPage;
  el('bank').textContent = `Bank ${bank + 1} / ${viewport.columnBanks}`;
  el('page').textContent = `Page ${page + 1} / ${viewport.rowPages}`;
  for (const [id, disabled] of [
    ['prev-bank', bank === 0],
    ['next-bank', bank + 1 === viewport.columnBanks],
    ['prev-page', page === 0],
    ['next-page', page + 1 === viewport.rowPages],
  ])
    el(id).disabled = disabled;
  for (const button of el('groups').children) {
    const group = groups.find((item) => item.id === button.dataset.group);
    const open = !folded.has(group.id) || Boolean(el('focus').value);
    button.setAttribute('aria-expanded', String(open));
    button.textContent = (open ? '− ' : '+ ') + group.name;
  }
  const head = make('tr');
  const body = el('slots');
  body.replaceChildren();
  for (const column of viewport.columns) {
    const th = make('th', column.label);
    th.scope = 'col';
    const summary = column.projects
      .map((s) => `${s.project.name} · ${s.taskCount} tasks · ${s.attentionCount} requests`)
      .join(' / ');
    th.append(make('small', column.kind === 'group' ? summary : column.workstreamName));
    for (const project of column.projects) {
      const requests = project.projectAttention ?? [];
      if (!requests.length) continue;
      const detail = make('details');
      detail.append(
        make(
          'summary',
          `${project.project.name} · ${requests.length} project ${requests.length === 1 ? 'request' : 'requests'}`,
        ),
      );
      const list = make('ul');
      for (const request of requests) {
        list.append(
          make(
            'li',
            `${request.reason}${request.blocking ? ' · blocking' : ''} · ${request.ownerId ?? 'Unassigned'}`,
          ),
        );
      }
      detail.append(list);
      th.append(detail);
    }
    head.append(th);
  }
  el('track-head').replaceChildren(head);
  for (let y = 0; y < viewport.height; y++) {
    const row = make('tr');
    for (const [x, col] of viewport.columns.entries()) {
      const td = make('td');
      const cell = col.cells[y];
      if (!cell) {
        const blank = make('div');
        blank.className = 'empty';
        blank.setAttribute('aria-label', 'Empty slot');
        td.append(blank);
      } else {
        const b = make('button', cell.task.title);
        b.className = `clip ${cell.attention?.reason ?? cell.task.status}`;
        b.setAttribute('aria-pressed', String(selected?.taskId === cell.task.id));
        b.dataset.x = String(x);
        b.dataset.y = String(y);
        b.dataset.task = cell.task.id;
        b.tabIndex = -1;
        const signal =
          cell.attention && cell.attention.reason !== cell.task.status
            ? `${cell.attention.reason} · ${cell.task.status}`
            : cell.task.status;
        b.append(make('small', signal));
        b.setAttribute(
          'aria-label',
          col.label +
            ', slot ' +
            (page * viewport.height + y + 1) +
            ', ' +
            cell.task.title +
            ', ' +
            signal +
            ', ' +
            matrix.freshness,
        );
        b.addEventListener('click', () => choose(b));
        b.addEventListener('dblclick', () => choose(b, true));
        td.append(b);
      }
      row.append(td);
    }
    body.append(row);
  }
  const tabStop = body.querySelector('button[aria-pressed=true]') ?? body.querySelector('button');
  if (tabStop) tabStop.tabIndex = 0;
  el('summary').textContent =
    `${projects.length} projects · ${entities().filter((e) => e.type === 'task').length} tasks`;
  el('connection').textContent = live
    ? 'Refresh Paperclip'
    : connected
      ? 'Simulate disconnect'
      : 'Reconnect simulator';
  el('health').textContent = live
    ? liveStatus || `Paperclip ${matrix.freshness}`
    : `Provider ${matrix.freshness}`;
  document.body.classList.toggle('stale', matrix.freshness !== 'fresh');
  showInspector();
}
el('slots').addEventListener('focusin', (event) => {
  const current = event.target.closest('.clip');
  if (!current) return;
  for (const cell of el('slots').querySelectorAll('button')) cell.tabIndex = cell === current ? 0 : -1;
});
el('slots').addEventListener('keydown', (event) => {
  const button = event.target.closest('.clip');
  if (!button) return;
  const moves = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  if (event.key === 'PageDown' || event.key === 'PageUp') {
    event.preventDefault();
    const delta = event.key === 'PageDown' ? 1 : -1;
    page = Math.max(0, Math.min(viewport.rowPages - 1, page + delta));
    render();
    el('slots').querySelector('button')?.focus();
    return;
  }
  if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    const cells = [...el('slots').querySelectorAll('button')];
    cells.at(event.key === 'Home' ? 0 : -1)?.focus();
    return;
  }
  const move = moves[event.key];
  if (!move) return;
  event.preventDefault();
  let x = Number(button.dataset.x),
    y = Number(button.dataset.y);
  for (;;) {
    x += move[0];
    y += move[1];
    if (x < 0 || y < 0 || x >= viewport.width || y >= viewport.height) return;
    const next = el('slots').querySelector(`button[data-x="${x}"][data-y="${y}"]`);
    if (next) {
      next.focus();
      return;
    }
  }
});
render();

if (live) {
  const { connectLiveView } = await import('./live-view.mjs');
  refreshLive = connectLiveView({
    show(snapshot, origin) {
      const checked = new URL(origin);
      if (
        checked.origin !== origin ||
        (checked.protocol !== 'https:' &&
          !(checked.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(checked.hostname)))
      )
        throw new Error();
      if (snapshot.type !== 'snapshot' || snapshot.complete !== true) throw new Error();
      const next = reduce(initialState(), snapshot);
      sourceOrigin = origin;
      state = next;
      scope = snapshot.scope;
      liveStatus = '';
      rebuildControls();
      render();
    },
    clear(message) {
      state = initialState();
      scope = emptyScope;
      selected = undefined;
      matrix = undefined;
      sourceOrigin = undefined;
      folded.clear();
      bank = 0;
      page = 0;
      liveStatus = message;
      rebuildControls();
      render();
    },
  });
}
