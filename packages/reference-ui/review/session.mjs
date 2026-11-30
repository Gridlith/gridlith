// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';

export function createSession(
  source,
  { openLink, changed = () => {}, viewed = new Set(), onViewed = () => {} },
) {
  let records = [],
    selectedId = null,
    pending = null,
    receipt = null;
  let bank = 0,
    page = 0,
    scroll = 0,
    optionPage = 0,
    attentionOnly = false;
  let loaded = false;
  let notice = 'Loading questions…',
    freshUntil = 0,
    refreshing,
    submitting = false;
  const settled = new Set();
  let unresolved = null;
  function accepted(intent, recorded) {
    settled.add(intent.fingerprint);
    receipt = {
      title: intent.title,
      label: intent.label,
      acceptedAt: recorded?.acceptedAt,
      receiptId: recorded?.receiptId,
    };
    notice = `Answer recorded: ${intent.label}`;
  }
  const selected = () => records.find((item) => item.id === selectedId);
  const identity = (item) => JSON.stringify([item?.id, item?.revision, item?.options]);
  const viewKey = (item) =>
    createHash('sha256')
      .update(JSON.stringify([item.id, item.revision]))
      .digest('hex');
  function markViewed(item) {
    if (!item?.options.length || selected()?.revision !== item.revision || selectedId !== item.id) return;
    if (!layout().cells.some((cell) => cell.id === item.id)) return;
    const key = viewKey(item);
    if (!viewed.has(key)) {
      viewed.add(key);
      onViewed(key);
    }
  }
  function select(id) {
    selectedId = id;
    pending = null;
    scroll = optionPage = 0;
  }
  function layout() {
    const projects = new Map();
    for (const item of records) {
      const project = item.projectId || 'questions';
      if (!projects.has(project)) projects.set(project, []);
      projects.get(project).push(item);
    }
    const groups = [...projects.values()];
    bank = Math.min(bank, Math.max(0, Math.ceil(groups.length / 8) - 1));
    const columns = groups.slice(bank * 8, bank * 8 + 8);
    const pages = Math.max(1, ...columns.map((group) => Math.ceil(group.length / 8)));
    page = Math.min(page, pages - 1);
    const cells = columns.flatMap((items, column) =>
      items.slice(page * 8, page * 8 + 8).flatMap((item, row) => {
        if (attentionOnly && !item.options.length) return [];
        return [
          {
            row,
            column,
            id: item.id,
            status: item.status || 'review',
            attention: item.options.length ? 'human' : 'none',
            priority: item.blocking === true || item.priority === 'high' ? 'high' : 'regular',
            unread: !!item.options.length && !viewed.has(viewKey(item)),
          },
        ];
      }),
    );
    return { cells, pages, banks: Math.max(1, Math.ceil(groups.length / 8)) };
  }
  function frame() {
    const grid = layout();
    const ids = new Set([...grid.cells.map((cell) => cell.id), selectedId]);
    const items = records
      .filter((item) => ids.has(item.id))
      .map((item) => ({
        id: item.id,
        title: item.title,
        text: item.text,
        revision: item.revision,
        options: item.options,
        project: item.projectName || item.projectId || 'Questions',
        canFocus: !!item.sourceUrl,
        canDocs: !!item.docsUrl,
      }));
    const key = JSON.stringify([
      bank,
      page,
      grid.cells,
      items.map((item) => item.revision),
      selectedId,
      identity(selected()),
      optionPage,
      pending?.nonce,
      attentionOnly,
    ]);
    return {
      ...grid,
      canNext: records.some((item) => item.options.length > 0),
      items,
      selectedId,
      scroll,
      optionPage,
      pending,
      notice,
      receipt,
      bank,
      page,
      attentionOnly,
      submitting,
      frameKey: createHash('sha256').update(key).digest('hex').slice(0, 24),
    };
  }
  async function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const latest = await source.list();
        let recoveryMessage;
        if (unresolved) {
          try {
            const verified = await source.readReceipt(unresolved);
            if (verified) accepted(unresolved, verified);
            else recoveryMessage = 'The question is still open. Review it again before confirming.';
            unresolved = null;
          } catch (error) {
            if (error?.code === 'ANSWER_NO_LONGER_CURRENT') {
              unresolved = null;
              recoveryMessage = 'The original question changed or closed without a matching receipt.';
            } else {
              recoveryMessage = 'Previous answer unverified. Check its source; no answer will be resent.';
            }
          }
        }
        const before = identity(selected());
        records = latest.filter((item) => !settled.has(identity(item)));
        if (!loaded || (selectedId && (!selected() || identity(selected()) !== before)))
          select(selected()?.id || records[0]?.id || null);
        loaded = true;
        freshUntil = Date.now() + 30000;
        if (recoveryMessage) notice = recoveryMessage;
        else if (!records.length)
          notice = receipt
            ? `Recorded: ${receipt.label}. No open questions.`
            : 'No open questions for this viewer.';
        else if (!pending && !receipt) notice = 'Choose a pad to inspect its task.';
      } catch {
        records = [];
        loaded = false;
        select(null);
        receipt = null;
        freshUntil = 0;
        notice = unresolved
          ? 'Checking the previous submission. No answer will be resent.'
          : 'Source unavailable. Check the viewer and connection.';
      }
      changed();
    })().finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  }
  async function act(event) {
    if (submitting || !event || event.frameKey !== frame().frameKey) return;
    if (Date.now() >= freshUntil) {
      await refresh();
      return;
    }
    const item = selected(),
      delta = Math.sign(Number(event.delta)) || 0;
    switch (event.type) {
      case 'pad': {
        const cell = layout().cells.find((c) => c.column === event.column && c.row === event.row);
        if (cell) {
          select(cell.id);
          markViewed(selected());
        }
        break;
      }
      case 'scroll': {
        if (delta) markViewed(item);
        const length =
          (item ? item.title.length + 2 + item.text.length : 0) +
          (pending ? `\nSelected answer: ${pending.label}`.length : 0);
        scroll = Math.max(0, Math.min(length, scroll + delta));
        break;
      }
      case 'attention':
        attentionOnly = !attentionOnly;
        select(null);
        break;
      case 'bank':
        bank = Math.max(0, Math.min(layout().banks - 1, bank + delta));
        page = 0;
        select(null);
        break;
      case 'page':
        page = Math.max(0, Math.min(layout().pages - 1, page + delta));
        select(null);
        break;
      case 'next': {
        const tasks = records.filter((record) => record.options.length);
        const next = tasks[(tasks.findIndex((r) => r.id === selectedId) + 1) % tasks.length];
        if (next) {
          const projects = [...new Set(records.map((r) => r.projectId || 'questions'))];
          bank = Math.floor(projects.indexOf(next.projectId || 'questions') / 8);
          page = Math.floor(
            records
              .filter((r) => (r.projectId || 'questions') === (next.projectId || 'questions'))
              .findIndex((r) => r.id === next.id) / 8,
          );
          select(next.id);
          markViewed(next);
        }
        break;
      }
      case 'options':
        optionPage = Math.max(
          0,
          Math.min(Math.ceil((item?.options.length || 0) / 6) - 1, optionPage + delta),
        );
        break;
      case 'option': {
        if (!Number.isInteger(event.index) || event.index < 0 || event.index >= 6) return;
        const opt = item?.options[optionPage * 6 + event.index];
        if (opt && pending?.optionId !== opt.id) {
          markViewed(item);
          scroll = 0;
          pending = {
            id: item.id,
            revision: item.revision,
            optionId: opt.id,
            label: opt.label,
            nonce: randomUUID(),
          };
        }
        break;
      }
      case 'cancel':
        scroll = 0;
        pending = null;
        break;
      case 'focus':
      case 'docs':
        if (item) {
          await openLink(item, event.type);
          if (event.type === 'focus' && item.sourceUrl) markViewed(item);
        }
        break;
      case 'confirm': {
        if (!item || !pending || event.nonce !== pending.nonce) return;
        const fingerprint = identity(item);
        const intent = { ...pending, title: item.title, fingerprint };
        submitting = true;
        pending = null;
        notice = 'Checking the current question…';
        changed();
        try {
          await refresh();
          if (unresolved) break;
          if (identity(selected()) !== fingerprint) {
            notice = 'Question changed. Review it again.';
            break;
          }
          const recorded = await source.answer({
            id: intent.id,
            revision: intent.revision,
            optionId: intent.optionId,
            confirmed: true,
          });
          accepted(intent, recorded);
          await refresh();
        } catch (error) {
          const uncertain = error?.code === 'ANSWER_OUTCOME_UNKNOWN';
          if (uncertain && source.readReceipt) unresolved = intent;
          await refresh();
          if (!uncertain) notice = 'Answer not submitted. Review the current question and your access.';
          else if (!source.readReceipt)
            notice = 'Submission could not be confirmed. Check the source before trying again.';
        } finally {
          submitting = false;
          changed();
        }
        break;
      }
      default:
        return;
    }
    changed();
  }
  return { frame, refresh, act };
}
