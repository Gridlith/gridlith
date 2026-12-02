// SPDX-License-Identifier: Apache-2.0
import { attachCustomization, setBaseColor } from './customization-client.mjs';
import { refreshLabel, sourceLabel } from './observation-labels.mjs';
import { showRowManager } from './portfolio-client.mjs';

const prLabels = new Map([
  ['action', 'My queue · Needs attention'],
  ['draft', 'My queue · Draft'],
  ['request', 'My queue · Request review'],
  ['merge', 'My queue · Ready to merge'],
  ['waiting', 'Other’s queue · Awaiting review'],
  ['running', 'Checks running'],
  ['stale', 'Pull request status unavailable'],
]);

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
  el.onclick = () => send(event);
  return el;
}

async function send(event) {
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
}

// The edit field stays mounted while live frames update. Only Preview promotes its text
// to a confirmable shared draft; subsequent typing immediately disables browser confirmation.
let editorTask, previewText;
function renderComposer(frame, item) {
  const panel = $('composer'),
    editor = $('draft-text'),
    controls = $('draft-actions');
  panel.hidden = !item?.canDraft;
  const draft = frame.draft?.id === item?.id ? frame.draft : undefined;
  const text = draft?.text ?? '';
  const selected = panel.hidden ? undefined : item.id;
  if (editor.value !== text && (selected !== editorTask || editor.value === previewText)) editor.value = text;
  editorTask = selected;
  previewText = text;
  controls.replaceChildren();
  $('draft-confirm').replaceChildren();
  if (panel.hidden) return;
  const dirty = editor.value !== text;
  const editable = !frame.submitting && draft?.status !== 'sending';
  editor.disabled = !editable;
  const oversized = new TextEncoder().encode(editor.value).length > 12 * 1024;
  $('draft-error').textContent = oversized ? 'Shorten the message to 12 KiB before previewing.' : '';
  const preview = button(
    'Preview on Push and matrix',
    { type: 'draftEdit' },
    !editable || !dirty || !editor.value.trim() || oversized,
  );
  preview.onclick = () => send({ type: 'draftEdit', text: editor.value, frameKey: frame.frameKey });
  controls.append(preview);
  if (draft) {
    if (draft.mode !== 'thread')
      for (const [mode, label] of [
        ['agent', 'Ask agent'],
        ['comment', 'Post comment'],
      ]) {
        controls.append(
          button(label, { type: 'draftMode', mode }, dirty || !draft.canChangeMode, draft.mode === mode),
        );
      }
    $('draft-confirm').append(
      button(
        'Confirm',
        { type: 'draftConfirm', nonce: draft.nonce },
        dirty || !draft.canConfirm || !draft.nonce || !draft.destination || !editable,
      ),
    );
  }
  editor.oninput = () => renderComposer(frame, item);
}
const customization = attachCustomization(() => state, send);
function render(frame) {
  const key = JSON.stringify(frame);
  if (key === lastRender) return;
  const focused = document.activeElement?.dataset.action;
  state = frame;
  showRowManager(frame.canManageRows);
  customization.update(frame);
  lastRender = key;
  const { cells, items, pending, receipt } = state;
  $('pr-key').hidden = !state.rows?.some((row) => row.id === 'github:authored');
  $('connection').textContent = state.handsfreeStatus || state.notice;
  $('refresh-time').textContent = refreshLabel(state.lastRefreshAt);
  const controls = $('controls');
  controls.replaceChildren(
    button('Attention only', { type: 'attention' }, false, state.attentionOnly),
    button('Next question', { type: 'next' }, state.canNext === false),
  );
  controls.append(
    button('Undo', { type: 'undo' }, !state.canUndo || state.submitting || !!state.pending || !!state.draft),
  );
  if (typeof state.activeChatsOnly === 'boolean') {
    const view = button(
      state.activeChatsOnly ? 'Active chats' : 'All chats',
      { type: 'toggleChatView' },
      state.submitting,
      state.activeChatsOnly,
    );
    view.title = state.activeChatsOnly ? 'Switch to all chats' : 'Switch to active chats';
    const summary = node(
      'span',
      `${state.activeChatCount} active${state.chatgptActivityUnavailable ? ' · ChatGPT activity unavailable' : ''}`,
    );
    summary.className = 'chat-view-status';
    controls.prepend(view, summary);
  }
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
      const prLabel = prLabels.get(cell.prState);
      if (prLabel) pad.dataset.prState = cell.prState;
      const statusLabel = prLabel || cell.status;
      pad.title = `${item.project} · ${item.title} · ${statusLabel}`;
      if (cell.attention === 'human') {
        pad.dataset.attention = cell.unread ? 'unread' : 'read';
        pad.dataset.priority = cell.priority === 'high' ? 'high' : 'regular';
        const label = `${cell.unread ? 'Unread' : 'Read'} ${prLabel || 'question'}, ${pad.dataset.priority} priority`;
        pad.title = `${item.project} · ${item.title} · ${label}`;
        pad.setAttribute('aria-label', `${item.title}, ${label}`);
      }
      if (!pad.hasAttribute('aria-label')) pad.setAttribute('aria-label', `${item.title}, ${statusLabel}`);
      if (
        !prLabel &&
        cell.attention !== 'human' &&
        !['running', 'blocked', 'failed', 'done'].includes(cell.status)
      )
        setBaseColor(pad, cell.color);
      customization.bind(pad, 'item', cell.id, item.title);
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
      setBaseColor(scene, project.color);
      customization.bind(scene, 'project', project.id, project.name);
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
    if (state.draft) {
      const { mode, destination, text, url } = state.draft;
      body.replaceChildren(
        node('h2', { thread: 'Reply to thread', comment: 'Post comment', agent: 'Ask agent' }[mode]),
      );
      body.append(
        `\n${destination || (mode === 'agent' ? 'An assigned Paperclip agent is required.' : 'Destination unavailable')}`,
      );
      if (destination !== url) body.append(`\n${url}`);
      body.append(`\n${text}`);
    }
    if (item.deliveryStatus) detail.append(node('p', item.deliveryStatus));
    if (pending && !state.draft) body.append(`\nSelected answer: ${pending.label}`);
    const cell = cells.find((c) => c.id === item.id);
    const status = item.status || cell?.status;
    const metadata = [item.project];
    const prLabel = prLabels.get(item.prState || cell?.prState);
    if (prLabel) metadata.push(prLabel);
    else if (status) metadata.push(`Status: ${status === 'running' ? 'working' : status}`);
    if ((item.attention || cell?.attention) === 'human')
      metadata.push(`${(item.priority || cell?.priority) === 'high' ? 'High' : 'Regular'} priority request`);
    const observation = sourceLabel(state.sourceObservations, item);
    if (observation) metadata.push(observation);
    detail.append(node('small', metadata.join(' · ')), body);
    body.scrollTop = state.scroll * parseFloat(getComputedStyle(body).lineHeight);
    const nav = node('aside', '');
    nav.append(
      button('Scroll up', { type: 'scroll', delta: -1 }),
      button('Scroll down', { type: 'scroll', delta: 1 }),
      button('Focus source', { type: 'focus' }, !item.canFocus),
      button(
        item.sourceKind === 'codex-thread' || item.inventorySource === 'codex' ? 'Close window' : 'Close tab',
        { type: 'closeTab' },
        !item.canCloseTab || state.submitting,
      ),
      button('Open document', { type: 'docs' }, !item.canDocs),
    );
    const activeCell = cells.find((c) => c.id === item.id && !c.completing);
    if (activeCell) {
      nav.append(
        button(
          'Dismiss',
          { type: 'dismiss', target: 'item', id: item.id },
          state.submitting || !!state.pending || !!state.draft,
        ),
        customization.trigger('Cell color', 'item', item.id, item.title),
      );
      const row = state.rows.find((r) => r.row === activeCell.row);
      if (row) nav.append(customization.trigger('Row options', 'project', row.id, row.name));
    }
    detail.append(nav);
    if (item.options.length && !state.draft) {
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
  renderComposer(state, item);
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
  customization.disconnect();
  $('composer').hidden = true;
  $('controls').replaceChildren();
  $('directions').replaceChildren();
  $('bank-position').textContent = '';
  $('page-position').textContent = '';
  $('grid').replaceChildren();
  $('detail').replaceChildren();
  $('result').textContent = '';
};
