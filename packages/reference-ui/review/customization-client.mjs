// SPDX-License-Identifier: Apache-2.0
import { palette } from './pad-palette.mjs';

const dialog = document.getElementById('color-picker');
const dismissedPanel = document.getElementById('dismissed-panel');
const dismissedRows = document.getElementById('dismissed-list');
let target;
function localButton(label, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.onclick = action;
  return button;
}
export function customizationEntry(frame, kind, id) {
  if (kind === 'project') return frame.rows?.find((row) => row.id === id);
  const cell = frame.cells?.find((c) => c.id === id);
  if (cell) return cell.completing ? undefined : cell;
  if (frame.selectedId === id) return frame.items?.find((item) => item.id === id);
}
export function setBaseColor(button, token) {
  if (!Number.isInteger(token) || !palette[token]) return;
  const [, hex] = palette[token];
  button.style.setProperty('--base-color', hex);
  const rgb = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  button.style.setProperty(
    '--base-ink',
    rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722 > 0.179 ? '#101010' : '#fff',
  );
  button.dataset.baseColor = String(token);
}
export function attachCustomization(getFrame, send) {
  function act(type, fields) {
    const frame = getFrame();
    if (frame && !frame.pending && !frame.draft && !frame.submitting)
      send({ type, ...fields, frameKey: frame.frameKey });
  }
  function choose(color) {
    if (!target) return;
    act('setColor', { target: target.kind, id: target.id, color });
    dialog.close();
  }
  const ring = document.getElementById('color-ring');
  for (const [index, [name]] of palette.entries()) {
    const swatch = localButton('', () => choose(index));
    swatch.title = name;
    swatch.setAttribute('aria-label', name);
    let row, col;
    if (index < 8) {
      row = 0;
      col = index;
    } else if (index < 15) {
      row = index - 7;
      col = 7;
    } else if (index < 22) {
      row = 7;
      col = 21 - index;
    } else {
      row = 28 - index;
      col = 0;
    }
    swatch.style.gridRow = String(row + 1);
    swatch.style.gridColumn = String(col + 1);
    setBaseColor(swatch, index);
    ring.append(swatch);
  }
  document.getElementById('reset-color').onclick = () => choose(null);
  document.getElementById('cancel-color').onclick = () => dialog.close();
  const dismissTarget = document.getElementById('dismiss-target');
  dismissTarget.onclick = () => {
    if (target) act('dismiss', { target: target.kind, id: target.id });
    dialog.close();
  };
  dialog.addEventListener('close', () => {
    target = undefined;
  });
  function open(kind, id, label) {
    if (getFrame()?.pending || getFrame()?.draft || getFrame()?.submitting) return;
    target = { kind, id };
    document.getElementById('color-title').textContent = label;
    dismissTarget.textContent = kind === 'project' ? 'Dismiss row' : 'Dismiss cell';
    document.getElementById('reset-color').textContent =
      kind === 'project' ? 'Default row color' : 'Use row color';
    const frame = getFrame();
    const entry = customizationEntry(frame, kind, id);
    if (!entry) return;
    for (const [i, swatch] of Array.from(ring.children).entries()) {
      swatch.setAttribute('aria-pressed', String(entry?.color === i));
    }
    if (!dialog.open) dialog.showModal();
  }
  return {
    trigger(label, kind, id, title) {
      const button = localButton(label, () => open(kind, id, title));
      const frame = getFrame();
      button.disabled = Boolean(frame?.submitting || frame?.pending || frame?.draft);
      return button;
    },
    bind(button, kind, id, title) {
      button.addEventListener(
        'click',
        (e) => {
          if (!e.shiftKey) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          open(kind, id, title);
        },
        true,
      );
    },
    update(frame) {
      if (
        dialog.open &&
        (frame.pending ||
          frame.draft ||
          frame.submitting ||
          !target ||
          !customizationEntry(frame, target.kind, target.id))
      )
        dialog.close();
      const entries = frame.dismissed || [];
      dismissedPanel.hidden = !entries.length;
      if (!entries.length) dismissedPanel.open = false;
      const previous = document.activeElement?.dataset.restore;
      dismissedRows.replaceChildren(
        ...entries.map(({ target: kind, id, label }) => {
          const button = localButton('Restore', () => act('restore', { target: kind, id }));
          button.dataset.restore = JSON.stringify([kind, id]);
          button.setAttribute('aria-label', `Restore ${label}`);
          const row = document.createElement('li');
          row.append(document.createTextNode(`${label} · ${kind === 'project' ? 'Row' : 'Cell'} `), button);
          return row;
        }),
      );
      if (previous)
        Array.from(dismissedRows.querySelectorAll('button'))
          .find((x) => x.dataset.restore === previous)
          ?.focus({ preventScroll: true });
    },
    disconnect() {
      if (dialog.open) dialog.close();
      dismissedPanel.hidden = true;
      dismissedRows.replaceChildren();
    },
  };
}
