// SPDX-License-Identifier: Apache-2.0
// Each source independently establishes whether an item is open. A complete
// observation may retire its own evidence, never another source's evidence.
const key = (id, evidence) => JSON.stringify([id, evidence]);
function metadata(item, evidence, observedAt) {
  const { id, chatId, inventorySource, title, projectId, projectName, updatedAt } = item;
  return {
    id,
    chatId,
    inventorySource,
    title,
    projectId,
    projectName,
    updatedAt,
    observedAt,
    evidence,
    sourceKind: 'chat-inventory',
  };
}
export function staleChat(row) {
  return {
    id: row.id,
    chatId: row.chatId,
    inventorySource: row.inventorySource,
    title: row.title,
    projectId: row.projectId,
    projectName: row.projectName,
    updatedAt: row.updatedAt,
    updatedMs: Date.parse(row.updatedAt),
    sourceKind: 'chat-inventory',
    cachedOnly: true,
    open: true,
    revision: `restored:${row.observedAt}`,
    status: 'stale',
    text: `Last observed open ${row.observedAt}. Current activity unavailable.`,
    options: [],
  };
}
export function restoreRows(rows) {
  const items = new Map();
  for (const row of rows) {
    const previous = items.get(row.id);
    if (!previous || Date.parse(row.observedAt) > Date.parse(previous.observedAt)) items.set(row.id, row);
  }
  return [...items.values()].map(staleChat);
}
export function reconcileRestartChats(snapshot, prior, launch) {
  // A recently written file may still describe the previous process's view.
  const afterLaunch = (id, observedAt) => !launch?.ids.has(id) || Date.parse(observedAt) > launch.time;
  const rows = new Map(prior.map((row) => [key(row.id, row.evidence), row]));
  const present = new Map(snapshot.items.map((item) => [item.id, item]));
  for (const [k, row] of rows) {
    const current = present.get(row.id);
    if (current && current.sourceKind !== 'chat-inventory') {
      rows.delete(k);
      continue;
    }
    const signal = current?.chatEvidence?.[row.evidence];
    const complete = snapshot.completeChatSources?.[row.inventorySource]?.[row.evidence];
    if (
      afterLaunch(row.id, signal?.observedAt ?? complete) &&
      ((signal?.open === false && Date.parse(signal.observedAt) >= Date.parse(row.observedAt)) ||
        (!signal && Date.parse(complete) >= Date.parse(row.observedAt)))
    )
      rows.delete(k);
  }
  for (const item of snapshot.items) {
    if (item.sourceKind !== 'chat-inventory') continue;
    for (const [evidence, signal] of Object.entries(item.chatEvidence || {})) {
      const k = key(item.id, evidence);
      if (
        signal.open === true &&
        afterLaunch(item.id, signal.observedAt) &&
        (!rows.has(k) || Date.parse(signal.observedAt) >= Date.parse(rows.get(k).observedAt))
      )
        rows.set(k, metadata(item, evidence, signal.observedAt));
    }
  }
  const stored = [...rows.values()];
  for (const restored of restoreRows(stored)) {
    const item = present.get(restored.id);
    if (!item) {
      present.set(restored.id, restored);
      continue;
    }
    if (!launch?.ids.has(item.id) || launch.verified.has(item.id)) {
      present.set(item.id, { ...item, open: true });
      continue;
    }
    const verified = Object.entries(item?.chatEvidence || {}).some(([channel, signal]) => {
      const last = rows.get(key(restored.id, channel));
      return (
        signal.open === true &&
        signal.verified !== false &&
        afterLaunch(restored.id, signal.observedAt) &&
        last &&
        Date.parse(signal.observedAt) >= Date.parse(last.observedAt)
      );
    });
    if (verified) launch.verified.add(item.id);
    else present.set(restored.id, restored);
  }
  return { items: [...present.values()], stored };
}
