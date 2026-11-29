// SPDX-License-Identifier: Apache-2.0
import { getViewport, type MatrixSlots, projectMatrix } from '@gridlith/core';
import type { ProjectViewport } from './server.js';

/** Project the browser's stable task slots onto a single paired client's 8 by 8 viewport. */
export function createSessionProjector(now: () => number = Date.now): ProjectViewport {
  let slots: MatrixSlots | undefined;
  return (state, scope, view) => {
    if (!state.size) slots = undefined;
    const matrix = projectMatrix(state, scope, { nowMs: now(), ttlMs: 30000 }, slots);
    slots = matrix.slots;
    const viewport = getViewport(matrix, view.bank, view.page);
    if (viewport.columnBank !== view.bank || viewport.rowPage !== view.page) return [];
    return viewport.columns.flatMap((track, column) =>
      track.cells.flatMap((cell, row) =>
        cell
          ? [
              {
                row,
                column,
                taskId: cell.task.id,
                projectId: cell.task.projectId,
                label: cell.task.title.slice(0, 256),
                status: cell.task.status,
                attention: cell.attention?.reason ?? 'none',
              },
            ]
          : [],
      ),
    );
  };
}
