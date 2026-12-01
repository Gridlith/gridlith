// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';

// Keep the relative order of surviving IDs and append arrivals. A source sort change
// must never move the task underneath a held control.
export function reconcileQueue(previous, incoming, completedIds, now) {
  const arrivals = new Map(incoming.map((item) => [item.id, item]));
  const slots = [];
  for (const prior of previous) {
    const live = arrivals.get(prior.id);
    if (live) {
      arrivals.delete(prior.id);
      slots.push(live);
    } else if (completedIds.has(prior.id)) {
      if (prior.completing) {
        if (now - prior.started < 900) slots.push(prior);
      } else {
        slots.push({
          id: prior.id,
          projectId: prior.projectId,
          projectName: prior.projectName,
          title: 'Completed',
          revision: prior.revision,
          status: 'done',
          options: [],
          text: '',
          completing: true,
          started: now,
          completionId: randomUUID(),
        });
      }
    }
  }
  return slots.concat([...arrivals.values()]);
}
