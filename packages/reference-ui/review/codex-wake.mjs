// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { displayReply } from './session-reply.mjs';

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
const searches = new Map();
function searchFor(threadId, requestId) {
  const key = `${threadId}:${requestId}`;
  if (!searches.has(key)) {
    if (searches.size >= 32) searches.delete(searches.keys().next().value);
    searches.set(key, { turns: new Map() });
  }
  return searches.get(key);
}
const wordingHash = (text) => createHash('sha256').update(text).digest('hex');
function exactInput(input, receipt) {
  return (
    Array.isArray(input) &&
    input.length === 1 &&
    input[0]?.type === 'text' &&
    typeof input[0].text === 'string' &&
    wordingHash(input[0].text) === receipt.wordingHash
  );
}

async function submittedTurn(rpc, threadId, receipt) {
  const search = searchFor(threadId, receipt.requestId);
  search.pending ??= scanTurnHistory(rpc, threadId, receipt, search).finally(() => {
    search.pending = undefined;
  });
  return search.pending;
}
async function scanTurnHistory(rpc, threadId, receipt, search) {
  let candidates;
  if (receipt.turnId) {
    if (!uuid(receipt.turnId)) return;
    candidates = [receipt.turnId];
  } else {
    const turns = await rpc('thread/turns/list', {
      threadId,
      limit: 8,
      sortDirection: 'desc',
      itemsView: 'notLoaded',
      ...(search.turnCursor && { cursor: search.turnCursor }),
    });
    const since = Date.parse(receipt.submittedAt);
    candidates = (turns.data || [])
      .filter(
        (turn) =>
          uuid(turn.id) &&
          !(
            Number.isFinite(since) &&
            typeof turn.completedAt === 'number' &&
            turn.completedAt * 1000 < since - 1000
          ),
      )
      .map((t) => t.id);
    // Rotate through additional turns on successive observations. Keep the current
    // batch while its item histories still have older pages to examine.
    search.nextTurnCursor = candidates.length ? turns.nextCursor : undefined;
  }
  let more = false;
  for (const turnId of candidates) {
    let scan = search.turns.get(turnId);
    if (!scan) {
      scan = {};
      search.turns.set(turnId, scan);
    }
    if (scan.reply) return { requestId: receipt.requestId, turnId, status: 'replied', replyText: scan.reply };
    let remaining = false;
    for (let page = 0; page < 2; page++) {
      const before = scan.cursor;
      let result;
      try {
        result = await rpc('thread/items/list', {
          threadId,
          turnId,
          sortDirection: 'asc',
          limit: 32,
          deferOutput: { commandExecution: true, mcpToolCall: true },
          ...(before && { cursor: before }),
        });
      } catch (error) {
        // A cursor can expire after compaction. Re-establish attribution from
        // the beginning next time; never carry confirmation across a missing span.
        search.turns.delete(turnId);
        throw error;
      }
      let last;
      for (const entry of result.data || []) {
        if (entry.turnId !== turnId) continue;
        const item = entry.item;
        if (!item) continue;
        last = item.id;
        if (item.type === 'userMessage') {
          if (item.clientId === receipt.requestId && exactInput(item.content, receipt)) {
            scan.matched = true;
            scan.eligible = true;
          } else if (scan.matched) scan.eligible = false;
        } else if (
          scan.eligible &&
          item.type === 'agentMessage' &&
          item.phase === 'final_answer' &&
          !item.moderation?.moderated &&
          typeof item.text === 'string' &&
          item.text.trim()
        ) {
          // The official final_answer phase is the native answer. An answer to
          // a subsequent input cannot satisfy this request, even within one turn.
          scan.reply = displayReply(item.text, 'Codex');
          return { requestId: receipt.requestId, turnId, status: 'replied', replyText: scan.reply };
        }
      }
      remaining = !!result.nextCursor;
      scan.cursor = result.nextCursor || (last ? { type: 'item', itemId: last } : before);
      if (!remaining) break;
    }
    more ||= remaining;
    if (scan.matched) return { requestId: receipt.requestId, turnId, status: 'accepted' };
  }
  if (!more) search.turnCursor = search.nextTurnCursor;
}
async function idleWithoutWriter(thread, id, observeRollout, writerClosed) {
  if (thread.status?.type !== 'notLoaded') return false;
  if ((await observeRollout(thread, id))?.activity !== 'idle') return false;
  return writerClosed(thread.path);
}

// A claimed prompt might already be in the native queue after a process exit.
async function resumeQueued(ctx, receipt) {
  const release = ctx.concordRoute.acquireWakeLock();
  if (!release) return { requestId: receipt.requestId, status: 'queued' };
  try {
    return await inspectQueued(ctx, receipt);
  } finally {
    release();
  }
}

async function inspectQueued(ctx, receipt) {
  const { rpc, threadId, threadInfo, observeRollout, writerClosed } = ctx;
  const q = await rpc('thread/queue/list', { threadId, limit: 2 });
  const item = q.data?.find((entry) => entry.clientUserMessageId === receipt.requestId && uuid(entry.id));
  if (!item) return;
  if (!exactInput(item.input, receipt)) {
    await ctx.concordRoute.settle({ requestId: receipt.requestId, status: 'unknown' });
    return { requestId: receipt.requestId, status: 'unknown' };
  }
  if (q.data.length === 1 && !q.nextCursor) {
    const thread = await threadInfo(rpc, threadId);
    if (await idleWithoutWriter(thread, threadId, observeRollout, writerClosed)) {
      const latest = await rpc('thread/queue/list', { threadId, limit: 2 });
      if (
        latest.data?.length !== 1 ||
        latest.data[0].id !== item.id ||
        !exactInput(latest.data[0].input, receipt) ||
        latest.nextCursor
      )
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
  const ctx = { rpc, threadId, threadInfo, ownedDelivery, observeRollout, writerClosed, concordRoute };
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
    const identity = { requestId, wordingHash: wordingHash(text) };
    const queued = await resumeQueued(ctx, identity);
    if (queued) return queued;
    const evidence = await submittedTurn(rpc, threadId, identity);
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
