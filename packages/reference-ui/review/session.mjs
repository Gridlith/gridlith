// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';

import { openBoardPreferences } from './board-preferences.mjs';
import { inventoryActivityRevision, inventoryChatUrl, orderInventorySlots } from './chat-inventory.mjs';
import { authoredPrTarget, reconcileQueue } from './queue.mjs';
import { reconcileRestartChats, restoreRows } from './restart-chats.mjs';

export function createSession(
  source,
  {
    openLink,
    macControl,
    dispatchDraft,
    changed = () => {},
    viewed = new Set(),
    preferences = openBoardPreferences(),
    restartStore,
    onViewed = () => {},
    onAttentionCleared = () => {},
  },
) {
  const initial = restartStore?.read();
  let restartItems = initial?.items || [];
  const restartBoundary = {
    time: Date.now(),
    ids: new Set(restartItems.map((row) => row.id)),
    verified: new Set(),
  };
  const restored = restoreRows(restartItems);
  let draftTarget, heldFrame, draft;
  let slots = restored,
    projects = [
      ...new Map(
        restored.map((item) => [
          item.projectId,
          { id: item.projectId, name: item.projectName, inventoryGroup: true },
        ]),
      ).values(),
    ],
    focusedProjectId = null,
    pulseTimer,
    freshnessTimer,
    records = restored,
    selectedId = null,
    pending = null,
    receipt = null;
  let bank = 0,
    page = 0,
    scroll = 0,
    optionPage = 0,
    attentionOnly = false;
  let activeChatsOnly = initial?.activeChatsOnly ?? true,
    chatViewRevision = 0,
    retainedIdleId = null,
    activeChatCount = 0,
    lastRefreshAt = null,
    sourceObservations = {},
    chatgptActivityUnavailable = true;
  let loaded = false,
    resumeId = null;
  const choosePad = 'Choose a pad to inspect its task.';
  let notice = 'Loading questions…',
    freshUntil = 0,
    refreshing,
    queuedWakeRefresh,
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
  const directThread = (item) => item?.sourceKind === 'codex-thread' || item?.sourceKind === 'claude-thread';
  const threadUrl = (item) =>
    typeof item.sourceUrl === 'string' &&
    item.sourceUrl.length === 'codex://threads/'.length + 36 &&
    /^codex:\/\/threads\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(item.sourceUrl)
      ? item.sourceUrl
      : undefined;
  const focusTarget = (item) => {
    if (item?.cachedOnly || item?.sourceKind === 'claude-thread') return undefined;
    if (item?.sourceKind === 'github-authored-pr') return authoredPrTarget(item);
    if (item?.sourceKind === 'chat-inventory') return macControl ? inventoryChatUrl(item) : undefined;
    return directThread(item) ? threadUrl(item) : item?.primaryUrl || item?.sourceUrl;
  };
  function claudeIdentityUrl(item) {
    const id = item.threadId;
    if (
      typeof id !== 'string' ||
      id.length !== 36 ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
    )
      return undefined;
    return item.id === `claude-code:${id}` ? `claude-code://sessions/${id}` : undefined;
  }
  const deliveryUrl = (item) =>
    item?.sourceKind === 'claude-thread'
      ? claudeIdentityUrl(item)
      : item?.sourceKind === 'github-authored-pr'
        ? undefined
        : directThread(item)
          ? threadUrl(item)
          : item?.primaryUrl;
  const draftTargetUrl = (item) =>
    (directThread(item) && item.awaitingReply) ||
    (item?.sourceKind === 'claude-thread' && item.draftUrl !== deliveryUrl(item))
      ? undefined
      : deliveryUrl(item);
  const canCloseTab = (item) => !!macControl && !!focusTarget(item);
  const selected = () => records.find((item) => item.id === selectedId);
  const identity = (item) => JSON.stringify([item?.id, item?.revision, item?.options]);
  const viewKey = (item, revision = item.revision) =>
    createHash('sha256')
      .update(JSON.stringify([item.id, revision]))
      .digest('hex');
  const needsAttention = (item) => !!item && (item.needsAttention === true || item.options.length > 0);
  function markViewed(item) {
    if (!needsAttention(item) || selected()?.revision !== item.revision || selectedId !== item.id) return;
    if (!layout().cells.some((cell) => cell.id === item.id)) return;
    const key = viewKey(item);
    if (!viewed.has(key)) {
      viewed.add(key);
      onViewed(key);
    }
  }
  const deliveryStatus = new Map();
  const delivered = new Map();
  const deliveryKey = (item) => JSON.stringify([item.id, deliveryUrl(item)]);
  const destinationOf = (item, mode) => {
    if (mode === 'thread') return item.threadDestination || item.agentDestination || '';
    return mode === 'comment' ? item.primaryUrl : item.agentDestination || '';
  };
  const threadMessages = {
    queued: 'Queued for thread',
    accepted: 'Delivered to thread',
    replied: 'Thread replied',
    'not-sent': 'Message was not sent. Review the destination and confirm again.',
    unknown: 'Thread delivery unverified. Check the conversation before sending another message.',
  };
  function threadReceipt(item) {
    const receipt = item.deliveryReceipt;
    if (
      directThread(item) &&
      typeof receipt?.requestId === 'string' &&
      Object.hasOwn(threadMessages, receipt.status) &&
      (receipt.status !== 'replied' || (typeof receipt.replyText === 'string' && receipt.replyText.trim()))
    )
      return {
        requestId: receipt.requestId,
        status: receipt.status,
        message: threadMessages[receipt.status],
        ...(receipt.status === 'replied' && { replyText: receipt.replyText }),
      };
  }
  function reconcileThreadReceipt(item) {
    const receipt = threadReceipt(item);
    if (!receipt) return;
    const key = deliveryKey(item);
    const local = deliveryStatus.get(key);
    if (local && local.requestId !== receipt.requestId) return;
    if (local?.status === 'replied') {
      if (draft?.id === item.id && draft.status === 'replied' && draft.replyRevision !== item.revision)
        draft = undefined;
      return;
    }
    if (local?.status === 'sent' && receipt.status !== 'replied') return;
    const status = { accepted: 'sent', 'not-sent': 'failed' }[receipt.status] || receipt.status;
    if (local?.status === 'unknown' && status === 'queued') return;
    // A staged edit or a newer intent can coexist with an earlier provider receipt.
    if (local) deliveryStatus.set(key, { ...local, status, message: receipt.message });
    if (draft?.id === item.id && draft.url === deliveryUrl(item) && draft.requestId === receipt.requestId) {
      if (status === 'replied') scroll = 0;
      draft = { ...draft, status, replyText: receipt.replyText, replyRevision: item.revision };
      if (status === 'failed') {
        delivered.delete(draftKey(draft));
        draft.canConfirm = !!draftTargetUrl(item) && draft.revision === item.revision;
      } else delivered.set(draftKey(draft), status);
    }
  }
  const draftKey = (value) =>
    createHash('sha256')
      .update(
        JSON.stringify([
          value.id,
          value.url,
          value.mode,
          value.destination,
          value.text,
          value.mode === 'thread' ? value.revision : null,
        ]),
      )
      .digest('hex');
  function cancelRecording(clearDraft = false) {
    if (draftTarget)
      macControl({
        record: { ...draftTarget, pressed: false, cancelled: true, ...(clearDraft && { clearDraft }) },
      });
    draftTarget = heldFrame = undefined;
  }
  function discardDraft() {
    cancelRecording();
    draft = undefined;
  }
  const canChangeDraftMode = () =>
    !submitting && draft?.mode !== 'thread' && ['editing', 'failed'].includes(draft?.status);
  function editDraft(item, text, mode = directThread(item) ? 'thread' : draft?.mode || 'agent') {
    if (!draftTargetUrl(item) || typeof text !== 'string' || Buffer.byteLength(text) > 12288) return;
    const destination = destinationOf(item, mode);
    if (
      draft?.text === text &&
      draft.mode === mode &&
      draft.destination === destination &&
      draft.revision === item.revision
    )
      return;
    const value = {
      id: item.id,
      revision: item.revision,
      url: draftTargetUrl(item),
      text,
      mode,
      destination,
    };
    const status = delivered.get(draftKey(value)) || 'editing';
    draft = {
      ...value,
      status,
      nonce: randomUUID(),
      canConfirm: status === 'editing' && !!dispatchDraft && !!destination && !!text.trim(),
    };
    pending = null;
  }
  function updateDraft(input) {
    if (
      !draftTarget ||
      input?.key !== draftTarget.key ||
      input.id !== selectedId ||
      input.url !== draftTargetUrl(selected()) ||
      submitting ||
      Date.now() >= freshUntil
    )
      return;
    editDraft(selected(), input.text);
    changed();
  }
  async function confirmDraft(event) {
    if (!draft?.canConfirm || event.nonce !== draft.nonce) return;
    const intent = draft;
    submitting = true;
    changed();
    try {
      await refresh();
      const item = selected();
      if (
        !item ||
        draft?.nonce !== intent.nonce ||
        item.id !== intent.id ||
        draftTargetUrl(item) !== intent.url ||
        item.revision !== intent.revision ||
        destinationOf(item, intent.mode) !== intent.destination
      ) {
        notice = 'The task changed. Review the current destination and wording.';
        return;
      }
      // From dispatch onward the displayed receipt belongs to this exact confirmed intent.
      draft = { ...intent, status: 'sending', canConfirm: false };
      changed();
      let status, message;
      try {
        const result = await dispatchDraft({
          mode: intent.mode,
          item,
          text: intent.text,
          requestId: intent.nonce,
        });
        if (intent.mode === 'thread') {
          if (!['queued', 'accepted'].includes(result?.status)) throw Error('Unrecognized thread receipt.');
          status = result.status === 'queued' ? 'queued' : 'sent';
          message = threadMessages[result.status];
        } else {
          status = 'sent';
          message = intent.mode === 'agent' ? 'Sent to agent' : 'Comment posted';
        }
      } catch (error) {
        if (error?.code === 'DRAFT_NOT_SENT') {
          status = 'failed';
          message =
            intent.mode === 'thread'
              ? 'Reply was not sent. Check the thread connection, then confirm again.'
              : 'Message was not sent. Check access or choose another destination, then confirm again.';
        } else {
          status = 'unknown';
          message = 'Delivery unverified. Check the destination before sending another message.';
        }
      }
      if (status !== 'failed') {
        delivered.set(draftKey(intent), status);
        deliveryStatus.set(deliveryKey(item), { requestId: intent.nonce, status, message });
      }
      if (draft?.nonce === intent.nonce) {
        if (status === 'sent' || status === 'queued') cancelRecording(true);
        draft = {
          ...intent,
          status,
          requestId: intent.nonce,
          nonce: randomUUID(),
          canConfirm: status === 'failed',
        };
        notice = message;
        if (directThread(item)) reconcileThreadReceipt(selected() || item);
      }
    } finally {
      submitting = false;
      changed();
    }
  }
  function updateThread(observation) {
    const prior = records.find((item) => item.id === observation.id && directThread(item));
    if (
      !prior ||
      !deliveryUrl(prior) ||
      prior.sourceKind !== observation.sourceKind ||
      prior.threadId !== observation.threadId ||
      deliveryUrl(observation) !== deliveryUrl(prior) ||
      observation.threadDestination !== prior.threadDestination
    )
      return;
    const item = { ...observation, projectId: prior.projectId, projectName: prior.projectName };
    records = records.map((entry) => (entry === prior ? item : entry));
    slots = slots.map((entry) => (entry === prior ? item : entry));
    activeChatCount += Number(isActiveChat(item)) - Number(isActiveChat(prior));
    reconcileThreadReceipt(item);
    const latestReceipt = threadReceipt(item);
    if (selectedId === item.id && latestReceipt && Object.values(threadMessages).includes(notice))
      notice = latestReceipt.message;
    if (
      selectedId === item.id &&
      ['editing', 'failed'].includes(draft?.status) &&
      (!draftTargetUrl(item) || item.revision !== draft.revision)
    )
      discardDraft();
    changed();
  }
  function resetQuestion() {
    pending = null;
    scroll = optionPage = 0;
  }
  function select(id) {
    if (id === selectedId) return;
    discardDraft();
    retainedIdleId = null;
    selectedId = id;
    resetQuestion();
  }
  const projectOf = (item) => item.projectId || 'questions';
  let prefs = preferences.read();
  const hidden = (item) =>
    !!item && (prefs.item.get(item.id)?.label != null || prefs.project.get(projectOf(item))?.label != null);
  function syncPreferences() {
    const current = preferences.read();
    if (current.rev === prefs.rev) return;
    prefs = current;
    if (hidden(selected())) select(null);
    restoreProjectView();
  }
  function colorOf(item) {
    if (item.cachedOnly) return {};
    const color = prefs.item.get(item.id)?.color ?? prefs.project.get(projectOf(item))?.color;
    return color == null ? {} : { color };
  }
  const isActiveChat = (item) =>
    (item?.sourceKind === 'chat-inventory' || directThread(item)) &&
    (item.status === 'running' || needsAttention(item));
  const inChatView = (item) =>
    !activeChatsOnly ||
    item.sourceKind !== 'chat-inventory' ||
    isActiveChat(item) ||
    item.open === true ||
    item.lastKnownActive === true ||
    item.id === retainedIdleId;
  function groups(focus = focusedProjectId) {
    const rows = new Map();
    const compact = new Set();
    for (const project of projects) {
      if (prefs.project.get(project.id)?.label != null) continue;
      if (!focus || project.id === focus) rows.set(project.id, { ...project, tasks: [] });
    }
    for (const item of slots) {
      if (hidden(item)) {
        compact.add(projectOf(item));
        continue;
      }
      if (inChatView(item) && (!attentionOnly || needsAttention(item) || item.completing))
        rows.get(projectOf(item))?.tasks.push(item);
    }
    return [...rows.values()].filter(
      (row) =>
        (!row.inventoryGroup && !compact.has(row.id) && !prefs.compactRows.has(row.id)) || row.tasks.length,
    );
  }
  function restoreProjectView() {
    if (focusedProjectId && !groups().length) focusedProjectId = null;
  }
  function followSelection() {
    const rows = groups();
    const row = rows.findIndex((p) => p.tasks.some((item) => item.id === selectedId));
    if (row < 0) return;
    page = Math.floor(row / 8);
    bank = Math.floor(rows[row].tasks.findIndex((item) => item.id === selectedId) / 8);
  }
  function animate() {
    clearTimeout(pulseTimer);
    const time = Date.now();
    slots = slots.filter((item) => !item.completing || time - item.started < 900);
    const remaining = slots.filter((item) => item.completing);
    if (remaining.length) {
      const delay = Math.min(...remaining.map((item) => 150 - ((time - item.started) % 150)));
      pulseTimer = setTimeout(() => {
        const followed = layout().cells.some((c) => c.id === selectedId);
        animate();
        if (followed) followSelection();
        changed();
      }, delay);
      pulseTimer.unref?.();
    }
  }
  function layout() {
    const groupsByProject = groups();
    const pages = Math.max(1, Math.ceil(groupsByProject.length / 8));
    page = Math.min(page, pages - 1);
    const visible = groupsByProject.slice(page * 8, page * 8 + 8);
    const banks = Math.max(1, ...visible.map((p) => Math.ceil(p.tasks.length / 8)));
    bank = Math.min(bank, banks - 1);
    const rows = visible.map(({ id, name }, row) => ({
      id,
      name,
      row,
      ...(prefs.project.get(id)?.color != null && { color: prefs.project.get(id).color }),
    }));
    const cells = visible.flatMap((project, row) =>
      project.tasks.slice(bank * 8, bank * 8 + 8).flatMap((item, column) => {
        return [
          {
            row,
            column,
            id: item.id,
            ...colorOf(item),
            ...(item.prState && { prState: item.prState }),
            ...(item.completing && {
              completing: true,
              completionId: item.completionId,
              completionPhase: Math.min(5, Math.floor((Date.now() - item.started) / 150)),
            }),
            status: item.status || 'review',
            attention: needsAttention(item) ? 'human' : 'none',
            priority: item.blocking === true || item.priority === 'high' ? 'high' : 'regular',
            unread: needsAttention(item) && !viewed.has(viewKey(item)),
          },
        ];
      }),
    );
    return { rows, cells, pages, banks };
  }
  function frame() {
    syncPreferences();
    const grid = layout();
    const ids = new Set([...grid.cells.map((cell) => cell.id), selectedId]);
    const items = slots
      .filter((item) => ids.has(item.id))
      .map((item) => ({
        id: item.id,
        title: item.title,
        text: draft?.id === item.id && draft.status === 'replied' ? draft.replyText : item.text,
        revision: item.revision,
        options: item.options,
        ...colorOf(item),
        projectId: projectOf(item),
        project: item.projectName || item.projectId || 'Questions',
        status: item.status || 'review',
        attention: needsAttention(item) ? 'human' : 'none',
        priority: item.blocking === true || item.priority === 'high' ? 'high' : 'regular',
        unread: needsAttention(item) && !viewed.has(viewKey(item)),
        ...(item.prState && { prState: item.prState }),
        canFocus: !!focusTarget(item),
        canCloseTab: canCloseTab(item),
        canRecord: !!macControl && !!draftTargetUrl(item),
        ...(item.sourceKind && { sourceKind: item.sourceKind }),
        ...(item.sourceKind === 'chat-inventory' && { inventorySource: item.inventorySource }),
        canDraft: !!draftTargetUrl(item),
        deliveryStatus: deliveryStatus.get(deliveryKey(item))?.message || threadReceipt(item)?.message,
        canDocs: !!item.docsUrl,
      }));
    const key = JSON.stringify([
      bank,
      page,
      grid.rows,
      grid.cells.map(({ completionPhase, ...cell }) => cell),
      focusedProjectId,
      items.map((item) => item.revision),
      selectedId,
      identity(selected()),
      focusTarget(selected()),
      optionPage,
      pending?.nonce,
      draft?.nonce,
      draft?.status,
      attentionOnly,
      chatViewRevision,
      prefs.rev,
    ]);
    return {
      ...grid,
      focusedProjectId,
      canNext: records.some((item) => !hidden(item) && needsAttention(item)),
      dismissed: prefs.dismissed,
      canUndo: prefs.canUndo,
      items,
      selectedId,
      scroll,
      optionPage,
      pending,
      notice:
        notice === choosePad && !grid.cells.some((cell) => !cell.completing)
          ? activeChatsOnly && !attentionOnly && !focusedProjectId
            ? 'No tasks in this view. Switch to All chats to see idle conversations.'
            : 'No tasks match this view.'
          : notice,
      receipt,
      draft:
        draft && draft.status !== 'replied'
          ? {
              ...draft,
              canConfirm: !submitting && draft.canConfirm,
              canChangeMode: canChangeDraftMode(),
            }
          : undefined,
      bank,
      page,
      attentionOnly,
      activeChatsOnly,
      activeChatCount: prefs.dismissed.length
        ? records.reduce((count, item) => count + Number(!hidden(item) && isActiveChat(item)), 0)
        : activeChatCount,
      lastRefreshAt,
      sourceObservations,
      chatgptActivityUnavailable,
      submitting,
      frameKey: createHash('sha256').update(key).digest('hex').slice(0, 24),
    };
  }
  function unavailable() {
    clearTimeout(pulseTimer);
    clearTimeout(freshnessTimer);
    slots = slots
      .filter(
        (item) =>
          item.sourceKind === 'chat-inventory' && (isActiveChat(item) || item.open || item.lastKnownActive),
      )
      .map((item) => ({
        ...item,
        status: 'stale',
        needsAttention: false,
        lastKnownActive: true,
        options: [],
        text: 'Source unavailable. Last observed open.',
      }));
    const retained = new Set(slots.map(projectOf));
    projects = projects.filter((project) => retained.has(project.id));
    records = slots;
    sourceObservations = Object.fromEntries(
      Object.entries(sourceObservations).map(([name, observation]) => [
        name,
        { ...observation, status: 'unavailable' },
      ]),
    );
    if (selectedId) resumeId = selectedId;
    activeChatCount = 0;
    chatgptActivityUnavailable = true;
    if (!selected()) select(null);
    // Every action preview expires, even if its read-only pad survives the outage.
    discardDraft();
    resetQuestion();
    receipt = null;
    freshUntil = 0;
    notice = unresolved
      ? 'Checking the previous submission. No answer will be resent.'
      : 'Source unavailable. Check the viewer and connection.';
  }
  async function refresh({ force = false } = {}) {
    if (refreshing) {
      if (!force) return refreshing;
      // The in-flight read may predate the wake collector's atomic publication.
      queuedWakeRefresh ??= refreshing.then(() => {
        queuedWakeRefresh = undefined;
        return refresh({ force: true });
      });
      return queuedWakeRefresh;
    }
    refreshing = (async () => {
      try {
        const snapshot = source.listSnapshot
          ? await source.listSnapshot({ force })
          : { items: await source.list() };
        const recovery = restartStore ? reconcileRestartChats(snapshot, restartItems, restartBoundary) : null;
        const latest = recovery?.items || snapshot.items;
        const followed = layout().cells.some((c) => c.id === selectedId);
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
        const wasActiveChat = isActiveChat(selected());
        const done = new Set(snapshot.completedIds || []);
        const active = latest.filter((item) => {
          if (item.status === 'done') done.add(item.id);
          return (
            !['done', 'cancelled', 'canceled', 'archived'].includes(item.status) &&
            (source.listSnapshot || !settled.has(identity(item)))
          );
        });
        // Both enrolled and imported chats can ask again without a new text or collector timestamp.
        // Only confirmed activity clears a prior read. An unavailable observation is inconclusive.
        for (const item of active) {
          const imported = item.sourceKind === 'chat-inventory';
          if (
            (directThread(item) || imported) &&
            !needsAttention(item) &&
            ['running', 'idle'].includes(item.status)
          ) {
            const key = viewKey(
              item,
              imported ? inventoryActivityRevision(item, 'attention') : item.revision,
            );
            if (viewed.delete(key)) onAttentionCleared(key);
          }
        }
        const previous = new Map(slots.map((item) => [item.id, item]));
        const visible = active.map((item) => {
          if (item.sourceKind !== 'chat-inventory' || item.status !== 'stale' || item.knownClosed)
            return item;
          const prior = previous.get(item.id);
          return prior &&
            !(prior.nativeOpen && item.nativeNotOpen) &&
            (isActiveChat(prior) || prior.lastKnownActive || prior.open)
            ? { ...item, lastKnownActive: true }
            : item;
        });
        slots = orderInventorySlots(reconcileQueue(slots, visible, done, Date.now()));
        records = slots.filter((item) => !item.completing);
        activeChatCount = records.reduce((count, item) => count + Number(isActiveChat(item)), 0);
        chatgptActivityUnavailable = snapshot.chatgptActivityUnavailable !== false;
        sourceObservations = snapshot.sourceObservations || {};
        const current = selected();
        if (
          activeChatsOnly &&
          current?.sourceKind === 'chat-inventory' &&
          current.status === 'idle' &&
          (wasActiveChat || current.id === retainedIdleId)
        )
          retainedIdleId = current.id;
        else retainedIdleId = null;
        for (const item of records) reconcileThreadReceipt(item);
        if (
          (draftTarget && draftTargetUrl(selected()) !== draftTarget.url) ||
          (draft &&
            (draft.status === 'editing' || draft.status === 'failed'
              ? draftTargetUrl(selected())
              : deliveryUrl(selected())) !== draft.url)
        )
          discardDraft();
        else if (
          ['editing', 'failed'].includes(draft?.status) &&
          (draft.revision !== selected().revision ||
            draft.destination !== destinationOf(selected(), draft.mode))
        ) {
          editDraft(selected(), draft.text, draft.mode);
        }
        const available = new Map((snapshot.projects || []).map((p) => [p.id, p]));
        for (const item of slots) {
          const id = projectOf(item);
          if (!available.has(id))
            available.set(id, {
              id,
              name: item.projectName || id,
              inventoryGroup: item.sourceKind === 'chat-inventory',
            });
        }
        // The restored preview contains only chat groups. On first contact use
        // the provider's enrolled row order before appending any cached groups.
        const previousOrder = !loaded && restartBoundary.ids.size ? [] : projects;
        projects = previousOrder
          .filter((p) => available.has(p.id))
          .map((p) => {
            const current = available.get(p.id);
            available.delete(p.id);
            return current;
          })
          .concat([...available.values()]);
        restoreProjectView();
        const selectable = (item) => !hidden(item) && inChatView(item);
        const resuming = !selectedId && resumeId;
        if (resuming) select(records.find((item) => item.id === resumeId && selectable(item))?.id || null);
        else if (!loaded && !selectedId) select(layout().cells.find((cell) => !cell.completing)?.id || null);
        else if (selectedId && (!current || !selectable(current))) select(null);
        else if (identity(selected()) !== before) resetQuestion();
        if (followed || resuming) followSelection();
        resumeId = null;
        animate();
        loaded = true;
        if (recovery && JSON.stringify(restartItems) !== JSON.stringify(recovery.stored)) {
          restartStore.setItems(recovery.stored);
          restartItems = recovery.stored;
        }
        lastRefreshAt = new Date().toISOString();
        freshUntil = Date.now() + 30000;
        clearTimeout(freshnessTimer);
        freshnessTimer = setTimeout(() => {
          unavailable();
          changed();
        }, 30000);
        freshnessTimer.unref?.();
        if (recoveryMessage) notice = recoveryMessage;
        else if (!records.length)
          notice = receipt
            ? `Recorded: ${receipt.label}. No open questions.`
            : 'No open tasks for this viewer.';
        else if (!pending && !receipt) notice = choosePad;
      } catch {
        unavailable();
      }
      changed();
    })().finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  }
  async function act(event, physical = false) {
    // A key-up belongs to the original press even when a refresh changed the frame.
    if (physical && event?.type === 'record' && event.pressed === false) {
      if (draftTarget && heldFrame !== undefined && heldFrame === event.frameKey) {
        heldFrame = undefined;
        if (event.cancelled) cancelRecording();
        else macControl({ record: { ...draftTarget, pressed: false } });
      }
      return;
    }
    if (submitting || !event || event.frameKey !== frame().frameKey) return;
    const localViewAction = [
      'toggleChatView',
      'setColor',
      'dismiss',
      'restore',
      'undo',
      'bank',
      'page',
      'project',
      'pad',
      'scroll',
      'attention',
    ].includes(event.type);
    const needsRefresh = Date.now() >= freshUntil;
    const offlineToggle = restartStore && event.type === 'toggleChatView';
    const cachedNavigation =
      restartStore && localViewAction && slots.length > 0 && slots.every((item) => item.cachedOnly);
    if (needsRefresh && !offlineToggle && !cachedNavigation) {
      await refresh();
      return;
    }
    const item = selected(),
      delta = Math.sign(Number(event.delta)) || 0;
    switch (event.type) {
      case 'setColor':
      case 'dismiss':
      case 'restore':
      case 'undo': {
        if (pending || draft) return;
        let label, parentRow;
        if (event.type === 'setColor' || event.type === 'dismiss') {
          const grid = layout();
          if (event.target === 'project') label = grid.rows.find((row) => row.id === event.id)?.name;
          else if (
            event.target === 'item' &&
            (selectedId === event.id || grid.cells.some((cell) => cell.id === event.id && !cell.completing))
          ) {
            const task = records.find((record) => record.id === event.id);
            if (task) {
              label = task.title;
              parentRow = projectOf(task);
            }
          }
          if (label === undefined) return;
        } else if (
          event.type === 'restore' &&
          !prefs.dismissed.some((row) => row.target === event.target && row.id === event.id)
        )
          return;
        const followed = layout().cells.some((cell) => cell.id === selectedId);
        if (!preferences.apply(event, prefs.rev, label, parentRow)) return;
        syncPreferences();
        if (followed && selected()) followSelection();
        break;
      }
      case 'pad': {
        const cell = layout().cells.find((c) => c.column === event.column && c.row === event.row);
        if (cell && !cell.completing) {
          select(cell.id);
          markViewed(selected());
        }
        break;
      }
      case 'scroll': {
        if (delta) markViewed(item);
        const length =
          (item ? item.title.length + 2 + item.text.length : 0) +
          (pending ? pending.label.length + 18 : 0) +
          (draft
            ? draft.url.length + draft.destination.length + (draft.replyText || draft.text).length + 128
            : 0);
        scroll = Math.max(0, Math.min(length, scroll + delta));
        break;
      }
      case 'project': {
        const row = layout().rows.find((r) => r.row === event.row);
        if (!row) return;
        focusedProjectId = focusedProjectId === row.id ? null : row.id;
        bank = page = 0;
        if (selected() && focusedProjectId && projectOf(selected()) !== focusedProjectId) select(null);
        if (selected()) followSelection();
        break;
      }
      case 'toggleChatView':
        restartStore?.setView(!activeChatsOnly);
        activeChatsOnly = !activeChatsOnly;
        chatViewRevision++;
        retainedIdleId = null;
        if (item && !inChatView(item)) select(null);
        restoreProjectView();
        if (selected()) followSelection();
        else bank = page = 0;
        if (needsRefresh && !slots.length) await refresh();
        break;
      case 'attention':
        attentionOnly = !attentionOnly;
        select(null);
        restoreProjectView();
        break;
      case 'bank':
        bank = Math.max(0, Math.min(layout().banks - 1, bank + delta));
        break;
      case 'page':
        page = Math.max(0, Math.min(layout().pages - 1, page + delta));
        bank = 0;
        break;
      case 'next': {
        const tasks = records.filter((item) => !hidden(item) && needsAttention(item));
        const next = tasks[(tasks.findIndex((r) => r.id === selectedId) + 1) % tasks.length];
        if (next) {
          if (focusedProjectId && projectOf(next) !== focusedProjectId) focusedProjectId = null;
          select(next.id);
          followSelection();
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
          discardDraft();
          markViewed(item);
          scroll = 0;
          pending = {
            id: item.id,
            revision: item.revision,
            optionId: opt.id,
            ...(item.interactionId && { interactionId: item.interactionId }),
            label: opt.label,
            nonce: randomUUID(),
          };
        }
        break;
      }
      case 'cancel':
        discardDraft();
        scroll = 0;
        pending = null;
        break;
      case 'draftEdit':
        if (!draftTargetUrl(item) || typeof event.text !== 'string' || Buffer.byteLength(event.text) > 12288)
          return;
        cancelRecording();
        if (['sent', 'queued', 'unknown', 'replied'].includes(draft?.status)) draft = undefined;
        if (!draft) scroll = 0;
        editDraft(item, event.text);
        break;
      case 'draftMode':
        if (!canChangeDraftMode() || !['agent', 'comment'].includes(event.mode)) return;
        editDraft(item, draft.text, event.mode);
        scroll = 0;
        break;
      case 'draftConfirm':
        return confirmDraft(event);
      case 'pageScroll':
        if (
          !directThread(item) &&
          item?.primaryUrl &&
          macControl &&
          Number.isInteger(event.delta) &&
          event.delta
        ) {
          macControl({
            pageScroll: { url: item.primaryUrl, delta: Math.max(-63, Math.min(63, event.delta)) },
          });
        }
        return;
      case 'record':
        if (!physical || !macControl || !draftTargetUrl(item) || event.pressed !== true || heldFrame) return;
        pending = null;
        scroll = 0;
        if (['sent', 'queued', 'unknown', 'replied'].includes(draft?.status)) draft = undefined;
        draftTarget ??= { id: item.id, url: draftTargetUrl(item), key: randomUUID() };
        heldFrame = event.frameKey;
        macControl({ record: { ...draftTarget, pressed: true } });
        break;
      case 'closeTab':
        if (canCloseTab(item)) await openLink(item, 'closeTab');
        return;
      case 'focus':
      case 'docs':
        if (item && (event.type === 'docs' || focusTarget(item))) {
          await openLink(item, event.type);
          if (event.type === 'focus') markViewed(item);
        }
        break;
      case 'confirm': {
        if (draft || draftTarget || !item || !pending || event.nonce !== pending.nonce) return;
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
            ...(intent.interactionId && { interactionId: intent.interactionId }),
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
  return { frame, refresh, act, updateDraft, updateThread, cancelRecording };
}
