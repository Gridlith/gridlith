// SPDX-License-Identifier: Apache-2.0
const $ = (id) => document.getElementById(id);
let state,
  lastRender,
  busy = false;
const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
function button(label, action, disabled = false, pressed) {
  const el = node('button', label);
  el.type = 'button';
  el.disabled = disabled;
  if (pressed !== undefined) el.setAttribute('aria-pressed', String(pressed));
  el.dataset.action = JSON.stringify(action);
  // Each click refers to the frame actually rendered with this control.
  const event = { ...action, frameKey: state.frameKey };
  el.onclick = async () => {
    if (busy) return;
    busy = true;
    try {
      const reply = await fetch('/act', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(event),
      });
      if (!reply.ok) $('connection').textContent = 'Session unavailable. Reopen the matrix from Gridlith.';
    } catch {
      $('connection').textContent = 'Connection lost.';
    } finally {
      busy = false;
    }
  };
  return el;
}
function render(frame) {
  const key = JSON.stringify(frame);
  if (key === lastRender) return;
  const focused = document.activeElement?.dataset.action;
  state = frame;
  lastRender = key;
  const { cells, items, pending, receipt } = state;
  $('connection').textContent = state.handsfreeStatus || state.notice;
  const controls = $('controls');
  controls.replaceChildren(
    button('Attention only', { type: 'attention' }, false, state.attentionOnly),
    button('Next question', { type: 'next' }, state.canNext === false),
  );
  $('bank-position').textContent = `Tasks ${state.bank + 1} / ${state.banks}`;
  $('page-position').textContent = `Projects ${state.page + 1} / ${state.pages}`;
  const directions = [
    ['up', '▲', 'Previous projects', 'page', -1, state.page === 0],
    ['left', '◀', 'Previous tasks', 'bank', -1, state.bank === 0],
    ['right', '▶', 'Next tasks', 'bank', 1, state.bank + 1 >= state.banks],
    ['down', '▼', 'Next projects', 'page', 1, state.page + 1 >= state.pages],
  ];
  $('directions').replaceChildren(
    ...directions.map(([side, arrow, label, type, delta, disabled]) => {
      const control = button(arrow, { type, delta }, disabled);
      control.className = side;
      control.title = label;
      control.setAttribute('aria-label', label);
      return control;
    }),
  );
  const grid = $('grid');
  grid.replaceChildren();
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 8; column++) {
      const cell = cells.find((c) => c.row === row && c.column === column);
      if (!cell) {
        grid.append(node('span', ''));
        continue;
      }
      if (cell.completing) {
        const pulse = node('span', '');
        pulse.className = cell.completionPhase % 2 === 0 ? 'completion on' : 'completion';
        pulse.title = 'Task completed';
        pulse.setAttribute('aria-label', 'Task completed');
        grid.append(pulse);
        continue;
      }
      const item = items.find((i) => i.id === cell.id);
      const pad = button(item.title, { type: 'pad', row, column }, false, cell.id === state.selectedId);
      pad.dataset.status = cell.status;
      pad.title = `${item.project} · ${item.title} · ${cell.status}`;
      if (cell.attention === 'human') {
        pad.dataset.attention = cell.unread ? 'unread' : 'read';
        pad.dataset.priority = cell.priority === 'high' ? 'high' : 'regular';
        const label = `${cell.unread ? 'Unread' : 'Read'} question, ${pad.dataset.priority} priority`;
        pad.title += ` · ${label}`;
        pad.setAttribute('aria-label', `${item.title}, ${label}`);
      }
      if (!pad.hasAttribute('aria-label')) pad.setAttribute('aria-label', `${item.title}, ${cell.status}`);
      grid.append(pad);
    }
    const project = state.rows?.find((project) => project.row === row);
    if (project) {
      const scene = button(
        project.name,
        { type: 'project', row },
        false,
        state.focusedProjectId === project.id,
      );
      scene.className = 'project-row';
      scene.title = `Focus project · ${project.name}`;
      scene.setAttribute('aria-label', scene.title);
      grid.append(scene);
    } else grid.append(node('span', ''));
  }
  const detail = $('detail');
  detail.replaceChildren();
  const item = items.find((i) => i.id === state.selectedId);
  if (item) {
    const body = node('div', '');
    body.className = 'question';
    const title = node('h2', item.title.endsWith(':') ? item.title : `${item.title}:`);
    body.append(title, ` ${item.text}`);
    if (state.draft) body.append(`\nReply draft · ${state.draft.url}\n${state.draft.text}`);
    if (pending) body.append(`\nSelected answer: ${pending.label}`);
    detail.append(node('small', item.project), body);
    body.scrollTop = state.scroll * parseFloat(getComputedStyle(body).lineHeight);
    const nav = node('aside', '');
    nav.append(
      button('Scroll up', { type: 'scroll', delta: -1 }),
      button('Scroll down', { type: 'scroll', delta: 1 }),
      button('Focus source', { type: 'focus' }, !item.canFocus),
      button('Open document', { type: 'docs' }, !item.canDocs),
    );
    detail.append(nav);
    if (item.options.length) {
      const choices = node('aside', '');
      item.options.slice(state.optionPage * 6, state.optionPage * 6 + 6).forEach((option, index) => {
        choices.append(
          button(option.label, { type: 'option', index }, state.submitting, option.id === pending?.optionId),
        );
      });
      detail.append(choices);
      if (item.options.length > 6)
        detail.append(
          button('Previous choices', { type: 'options', delta: -1 }, state.optionPage === 0),
          button(
            'More choices',
            { type: 'options', delta: 1 },
            (state.optionPage + 1) * 6 >= item.options.length,
          ),
        );
      detail.append(
        button('Confirm answer', { type: 'confirm', nonce: pending?.nonce }, !pending || state.submitting),
      );
    }
  } else detail.append(node('p', 'Select a task to read its latest update.'));
  $('result').textContent = receipt
    ? `Last recorded answer · ${receipt.title} · ${receipt.label}${receipt.acceptedAt ? ` · ${receipt.acceptedAt}` : ''}`
    : '';
  if (focused)
    [...document.querySelectorAll('button')]
      .find((b) => b.dataset.action === focused && !b.disabled)
      ?.focus({ preventScroll: true });
}
const ticket = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
if (ticket)
  await fetch('/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket }),
  });
const stream = new EventSource('/events');
stream.onmessage = (event) => render(JSON.parse(event.data));
stream.onerror = () => {
  lastRender = undefined;
  $('connection').textContent = 'Disconnected. Reopen Session matrix from the Gridlith app.';
  $('controls').replaceChildren();
  $('directions').replaceChildren();
  $('bank-position').textContent = '';
  $('page-position').textContent = '';
  $('grid').replaceChildren();
  $('detail').replaceChildren();
  $('result').textContent = '';
};
