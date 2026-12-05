// SPDX-License-Identifier: Apache-2.0
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
async function slice(file, start, size) {
  const buf = Buffer.alloc(size);
  const { bytesRead } = await file.read(buf, 0, size, start);
  return buf.subarray(0, bytesRead).toString('utf8');
}
export async function readPilotRollout(
  thread,
  id,
  { root = join(homedir(), '.codex', 'sessions'), now = Date.now } = {},
) {
  if (
    typeof id !== 'string' ||
    id.length !== 36 ||
    !uuid.test(id) ||
    thread?.id !== id ||
    thread.ephemeral ||
    thread.parentThreadId ||
    thread.status?.type !== 'notLoaded' ||
    typeof thread.path !== 'string'
  )
    return;
  let file;
  try {
    const path = thread.path,
      rel = relative(root, path);
    if (
      !/^\d{4}\/\d{2}\/\d{2}\/rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-[0-9a-f-]{36}\.jsonl$/.test(rel) ||
      !rel.endsWith(`-${id}.jsonl`) ||
      join(root, rel) !== path ||
      (await realpath(path)) !== path
    )
      return;
    const uid = process.getuid();
    for (let dir = dirname(path); ; dir = dirname(dir)) {
      const info = await lstat(dir);
      if (!info.isDirectory() || info.uid !== uid || info.mode & 0o022) return;
      if (dir === dirname(root)) break;
    }
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== uid || stat.mode & 0o022 || stat.nlink !== 1) return;
    const headerSize = Math.min(stat.size, 512 * 1024);
    const header = await slice(file, 0, headerSize);
    const end = header.indexOf('\n');
    if (end < 0 && stat.size > headerSize) return;
    const meta = JSON.parse(end < 0 ? header : header.slice(0, end));
    if (
      meta.type !== 'session_meta' ||
      meta.payload?.id !== id ||
      (meta.payload.session_id && meta.payload.session_id !== id)
    )
      return;
    const start = Math.max(0, stat.size - 4 * 1024 * 1024);
    const rows = (await slice(file, start, stat.size - start)).split('\n');
    if (start) rows.shift();
    let activity,
      turnId,
      text,
      textTurnId,
      textAtMs,
      lastObserved = 0;
    for (const [index, line] of rows.entries()) {
      if (!line) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        // The writer may still be appending the final JSONL record.
        if (index === rows.length - 1) break;
        return;
      }
      const { type, payload, timestamp } = record;
      if (type === 'session_meta' && payload?.id !== id) return;
      const time = Date.parse(timestamp);
      if (!Number.isFinite(time) || time > now() + 60000) return;
      lastObserved = Math.max(lastObserved, time);
      if (type === 'event_msg' && uuid.test(payload?.turn_id)) {
        if (payload.type === 'task_started') {
          turnId = payload.turn_id;
          activity = 'working';
        }
        if (
          ['task_complete', 'turn_aborted'].includes(payload.type) &&
          (!turnId || turnId === payload.turn_id)
        ) {
          turnId = payload.turn_id;
          activity = 'idle';
          if (typeof payload.last_agent_message === 'string' && payload.last_agent_message.trim()) {
            text = payload.last_agent_message.slice(0, 16000);
            textTurnId = turnId;
            textAtMs = time;
          }
        }
      }
      if (
        type === 'response_item' &&
        payload?.type === 'message' &&
        payload.role === 'assistant' &&
        ['commentary', 'final_answer'].includes(payload.phase) &&
        (!payload.recipient || payload.recipient === 'all') &&
        !payload.moderation?.moderated &&
        Array.isArray(payload.content)
      ) {
        const display = payload.content
          .filter((p) => p?.type === 'output_text' && typeof p.text === 'string')
          .map((p) => p.text)
          .join('\n')
          .trim();
        if (display) {
          text = display.slice(0, 16000);
          textTurnId = turnId;
          textAtMs = time;
        }
      }
    }
    if (activity === 'working' && now() - lastObserved > 120000) activity = undefined;
    return { activity, text, ...(text && { textAtMs, textTurnId }) };
  } catch {
    // Parse errors may contain private content. Return no evidence across the boundary.
    return undefined;
  } finally {
    await file?.close();
  }
}
