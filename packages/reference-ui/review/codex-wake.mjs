// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const uuid = (s) =>
  typeof s === 'string' && s.length === 36 && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);

// A notLoaded view belongs to this proxy only. Another local owner can still
// have the rollout open; the command checks that exact file and never enumerates chats.
export async function closedRollout(path) {
  if (process.platform !== 'darwin' || typeof path !== 'string') return false;
  try {
    await exec(fileURLToPath(new URL('../../../../codex-owner-probe', import.meta.url)), [path], {
      timeout: 3000,
      maxBuffer: 1024,
    });
    return true;
  } catch {
    return false;
  }
}
async function submittedTurn(rpc, threadId, receipt) {
  const turns = await rpc('thread/turns/list', {
    threadId,
    limit: receipt.turnId ? 100 : 8,
    sortDirection: 'desc',
    itemsView: 'notLoaded',
  });
  const candidates = (turns.data || []).filter(
    (turn) => uuid(turn.id) && (!receipt.turnId || turn.id === receipt.turnId),
  );
  for (const turn of candidates) {
    let cursor,
      reply,
      matched = false;
    for (let page = 0; page < 32; page++) {
      const result = await rpc('thread/items/list', {
        threadId,
        turnId: turn.id,
        sortDirection: 'desc',
        limit: 32,
        deferOutput: { commandExecution: true, mcpToolCall: true },
        ...(cursor && { cursor }),
      });
      for (const entry of result.data || []) {
        if (entry.turnId !== turn.id) continue;
        const item = entry.item;
        if (
          !matched &&
          reply === undefined &&
          item?.type === 'agentMessage' &&
          item.phase === 'final_answer' &&
          !item.moderation?.moderated &&
          typeof item.text === 'string' &&
          Buffer.byteLength(item.text) <= 98304 &&
          item.text.trim()
        )
          reply = item.text;
        if (item?.type === 'userMessage') {
          if (item.clientId === receipt.requestId) {
            matched = true;
            break;
          }
          // Any answer after a later input belongs to that newer conversation.
          reply = null;
        }
      }
      cursor = result.nextCursor;
      if (matched || !cursor) break;
    }
    if (matched)
      return {
        requestId: receipt.requestId,
        turnId: turn.id,
        ...(turn.status === 'completed' && reply
          ? { status: 'replied', replyText: reply }
          : { status: 'accepted' }),
      };
  }
}
async function idleWithoutWriter(thread, id, observeRollout, writerClosed) {
  if (thread.status?.type !== 'notLoaded') return false;
  if ((await observeRollout(thread, id))?.activity !== 'idle') return false;
  return writerClosed(thread.path);
}

// A claimed prompt might already be in the native queue after a process exit.
async function resumeQueued(ctx, receipt) {
  const { rpc, threadId, threadInfo, observeRollout, writerClosed } = ctx;
  const q = await rpc('thread/queue/list', { threadId, limit: 2 });
  const item = q.data?.find((entry) => entry.clientUserMessageId === receipt.requestId && uuid(entry.id));
  if (!item) return;
  if (q.data.length === 1 && !q.nextCursor) {
    const thread = await threadInfo(rpc, threadId);
    if (await idleWithoutWriter(thread, threadId, observeRollout, writerClosed)) {
      const latest = await rpc('thread/queue/list', { threadId, limit: 2 });
      if (latest.data?.length !== 1 || latest.data[0].id !== item.id || latest.nextCursor)
        return { requestId: receipt.requestId, status: 'queued' };
      const resumed = await rpc('thread/resume', { threadId, excludeTurns: true });
      if (resumed.thread?.id !== threadId) throw Error('Native resume unavailable.');
    } else if (
      thread.status?.type === 'idle' &&
      thread.canAcceptDirectInput === true &&
      (await ctx.ownedDelivery(rpc, threadId))?.method === 'turn/start'
    ) {
      // Start only this recorded native entry. A concurrently consumed entry
      // is absent on the next poll and cannot be submitted a second time.
      await rpc('thread/queue/start', { threadId, queuedSubmissionId: item.id });
    }
  }
  return { requestId: receipt.requestId, status: 'queued' };
}

// Dispatch uses the same canonical client id for native input and its Concord
// confirmation. Losing an acknowledgement permits observation only, never replay.
export async function advanceCodexWake({
  rpc,
  threadId,
  destination,
  concordRoute,
  threadInfo,
  ownedDelivery,
  observeRollout,
  writerClosed = closedRollout,
}) {
  const ctx = { rpc, threadId, threadInfo, ownedDelivery, observeRollout, writerClosed };
  const receipt = await concordRoute.latest();
  if (!receipt || receipt.status === 'replied') return receipt;
  if (!uuid(receipt.requestId)) return receipt;
  if (receipt.status === 'accepted' || receipt.status === 'unknown') {
    if (receipt.status === 'unknown') {
      const queued = await resumeQueued(ctx, receipt);
      if (queued) return queued;
    }
    const evidence = await submittedTurn(rpc, threadId, receipt);
    if (evidence && (evidence.status !== receipt.status || evidence.turnId !== receipt.turnId)) {
      await concordRoute.settle(evidence);
      return evidence;
    }
    return receipt;
  }
  if (receipt.status !== 'queued') return receipt;
  const thread = await threadInfo(rpc, threadId);
  const route = await ownedDelivery(rpc, threadId);
  // The documented queue is shared with the existing owner. Appending does
  // not take ownership, even if this proxy cannot see the running session.
  if (!route && !['notLoaded', 'active', 'idle'].includes(thread.status?.type)) return receipt;
  const confirmed = await concordRoute.claim();
  if (!confirmed) {
    const queued = await resumeQueued(ctx, receipt);
    if (queued) return queued;
    const evidence = await submittedTurn(rpc, threadId, receipt);
    if (evidence) {
      await concordRoute.settle(evidence);
      return evidence;
    }
    return (await concordRoute.latest()) || receipt;
  }
  const { requestId, text } = confirmed;
  try {
    if (
      !uuid(requestId) ||
      confirmed.destination !== destination ||
      typeof text !== 'string' ||
      !text.trim() ||
      Buffer.byteLength(text) > 12288
    )
      throw Error('Invalid confirmation.');
    const input = [{ type: 'text', text, text_elements: [] }];
    if (route) {
      const params = {
        threadId,
        input,
        clientUserMessageId: requestId,
        ...(route.expectedTurnId && { expectedTurnId: route.expectedTurnId }),
      };
      const response = await rpc(route.method, params);
      const turnId = route.expectedTurnId ? response?.turnId : response?.turn?.id;
      if (!uuid(turnId) || (route.expectedTurnId && turnId !== route.expectedTurnId))
        throw Error('Native receipt unavailable.');
      await concordRoute.settle({ requestId, status: 'accepted', turnId });
      return { requestId, status: 'accepted', turnId };
    }
    const result = await rpc('thread/queue/add', { threadId, input, clientUserMessageId: requestId });
    const submission = result?.queuedSubmission;
    if (
      !uuid(submission?.id) ||
      submission.clientUserMessageId !== requestId ||
      submission.input?.length !== 1 ||
      submission.input[0].type !== 'text' ||
      submission.input[0].text !== text
    )
      throw Error('Native queue acknowledgement unavailable.');
    const queued = await resumeQueued(ctx, { requestId });
    if (queued) return queued;
    const evidence = await submittedTurn(rpc, threadId, { requestId });
    if (evidence) {
      await concordRoute.settle(evidence);
      return evidence;
    }
    return { requestId, status: 'queued' };
  } catch {
    await concordRoute.settle({ requestId, status: 'unknown' });
    return { requestId, status: 'unknown' };
  }
}
