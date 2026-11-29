// SPDX-License-Identifier: Apache-2.0
const statuses = ['queued', 'running', 'blocked', 'review', 'done', 'cancelled', 'failed', 'unknown'];
const reasons = ['none', 'human', 'review', 'collaboration', 'provider'];
const freshness = ['unseen', 'fresh', 'stale', 'disconnected', 'resync-required'];
const bounded = (n, max) => Number.isSafeInteger(n) && n >= 0 && n < max;
const text = (s) => typeof s === 'string' && s.length > 0 && s.length <= 256;
export function readViewport(input) {
  if (
    input?.v !== 1 ||
    input.op !== 'viewport' ||
    !bounded(input.bank, 65536) ||
    !bounded(input.page, 65536) ||
    !(input.selectedId === null || text(input.selectedId)) ||
    !freshness.includes(input.freshness) ||
    !(input.sequence === null || (Number.isSafeInteger(input.sequence) && input.sequence >= 0)) ||
    !Array.isArray(input.cells) ||
    input.cells.length > 64
  )
    throw new Error('Invalid bridge viewport');
  const positions = new Set();
  for (const c of input.cells) {
    if (
      !c ||
      !bounded(c.row, 8) ||
      !bounded(c.column, 8) ||
      !text(c.taskId) ||
      !text(c.projectId) ||
      !text(c.label) ||
      !statuses.includes(c.status) ||
      !reasons.includes(c.attention) ||
      positions.has(c.row * 8 + c.column)
    )
      throw new Error('Invalid bridge cell');
    positions.add(c.row * 8 + c.column);
  }
  return input;
}
export function noteFor(row, column) {
  return 36 + (7 - row) * 8 + column;
}
export function cellForNote(frame, note) {
  if (frame?.freshness !== 'fresh' || !Number.isInteger(note) || note < 36 || note > 99) return null;
  return frame.cells.find((c) => noteFor(c.row, c.column) === note) ?? null;
}
export function padColors(frame) {
  const colors = Array(64).fill(0);
  for (const cell of frame?.cells ?? []) {
    const normal = {
      queued: 124,
      running: 125,
      review: 123,
      done: 126,
      blocked: 127,
      failed: 127,
      cancelled: 124,
      unknown: 124,
    };
    const attention = {
      human: 127,
      review: 123,
      collaboration: 125,
      provider: 124,
      none: normal[cell.status],
    };
    colors[noteFor(cell.row, cell.column) - 36] =
      frame.freshness !== 'fresh' ? 124 : cell.taskId === frame.selectedId ? 122 : attention[cell.attention];
  }
  return colors;
}
export function terminalView(frame, cursor) {
  if (!frame) return 'Waiting for a confirmed viewport…';
  const rows = Array.from({ length: 8 }, () => Array(8).fill('·'.padEnd(11)));
  for (const cell of frame.cells) {
    // Terminal output accepts printable labels only. Raw identifiers stay inside the protocol.
    const title = cell.label.replace(/[^\p{L}\p{N} ._-]/gu, ' ').slice(0, 9);
    rows[cell.row][cell.column] = ((cell.taskId === frame.selectedId ? '*' : ' ') + title).padEnd(11);
  }
  const hovered = cursor && frame.cells.find((c) => c.row === cursor.row && c.column === cursor.column);
  const detail = hovered
    ? ' · ' +
      hovered.label.replace(/[^\p{L}\p{N} ._-]/gu, ' ').slice(0, 60) +
      ' · ' +
      hovered.status +
      ' · attention ' +
      hovered.attention
    : '';
  return [
    `Bank ${frame.bank + 1} · page ${frame.page + 1} · ${frame.freshness}${detail}`,
    ...rows.map((r) => r.join(' ')),
  ].join('\n');
}
