// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';

export function authoredPrTarget(item) {
  const raw = item?.primaryUrl;
  if (typeof raw !== 'string' || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9][0-9]*$/.test(raw))
    return undefined;
  return new URL(raw).href === raw ? raw : undefined;
}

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
    } else if (completedIds.has(prior.id) || (prior.projectId === 'github:authored' && prior.completing)) {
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
  const result = slots.concat([...arrivals.values()]);
  // Authored PRs follow the current GitHub triage order. Leave completion pulses
  // in their physical slots and preserve every other project’s queue discipline.
  const ranked = incoming.filter((item) => item.sourceKind === 'github-authored-pr');
  if (!ranked.length) return result;
  let position = 0;
  return result.map((item) =>
    item.sourceKind === 'github-authored-pr' && !item.completing ? ranked[position++] : item,
  );
}
