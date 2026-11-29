// SPDX-License-Identifier: Apache-2.0
import { cellForNote, readViewport } from './surface.mjs';

export function bridgeAddress(address) {
  const u = new URL(address);
  if (
    u.protocol !== 'ws:' ||
    u.hostname !== '127.0.0.1' ||
    !u.port ||
    u.pathname !== '/v1' ||
    u.search ||
    u.hash ||
    u.username ||
    u.password
  )
    throw new Error('Use the loopback bridge v1 URL.');
  return u.href;
}

/** Holds authentication in process memory. The surface receives viewport frames only. */
export function connectSurface({ address, code, onFrame, onEnd = () => {}, pollMs = 1000, retryMs = 500 }) {
  const url = bridgeAddress(address);
  let session,
    socket,
    timer,
    watchdog,
    stopped = false,
    authenticated = false,
    outstanding = false,
    frame = null;
  let lastReply = 0;
  const wanted = { bank: 0, page: 0, selectedId: null };
  function clearFrame() {
    frame = null;
    onFrame(null);
  }
  function stop() {
    stopped = true;
    clearTimeout(timer);
    clearInterval(watchdog);
    code = undefined;
    session = undefined;
    if (socket && socket.readyState < 2) socket.close();
    clearFrame();
  }
  function fail() {
    if (stopped) return;
    stop();
    onEnd('Pair again with a new bridge code.');
  }
  function sendView() {
    if (!authenticated || outstanding || socket?.readyState !== 1) return;
    outstanding = true;
    socket.send(JSON.stringify({ v: 1, op: 'view', ...wanted }));
  }
  function reconnect() {
    if (stopped) return;
    const ws = new WebSocket(url);
    socket = ws;
    authenticated = false;
    outstanding = false;
    const timeout = setTimeout(() => ws.close(), 5000);
    ws.addEventListener('open', () => {
      if (stopped) return;
      ws.send(JSON.stringify(session ? { v: 1, op: 'resume', token: session } : { v: 1, op: 'pair', code }));
    });
    ws.addEventListener('message', (event) => {
      if (stopped || ws !== socket || ws.readyState !== 1) return;
      try {
        if (typeof event.data !== 'string' || event.data.length > 256 * 1024) throw new Error();
        const msg = JSON.parse(event.data);
        if (!authenticated) {
          if (msg.v !== 1) throw new Error();
          if (!session && msg.op === 'paired' && /^[\w-]{43}$/.test(msg.token)) {
            session = msg.token;
            code = undefined;
          } else if (!session || msg.op !== 'resumed') throw new Error();
          authenticated = true;
          clearTimeout(timeout);
          sendView();
        } else {
          if (!outstanding) throw new Error();
          const next = readViewport(msg);
          outstanding = false;
          if (
            next.bank === wanted.bank &&
            next.page === wanted.page &&
            next.selectedId === wanted.selectedId
          ) {
            frame = next;
            onFrame(frame);
          } else sendView();
        }
        lastReply = Date.now();
      } catch {
        fail();
      }
    });
    ws.addEventListener('error', () => {
      /* close schedules a bounded retry */
    });
    ws.addEventListener('close', (event) => {
      clearTimeout(timeout);
      if (stopped || ws !== socket) return;
      authenticated = false;
      outstanding = false;
      clearFrame();
      if (event.code === 1008) {
        fail();
        return;
      }
      timer = setTimeout(reconnect, retryMs);
    });
  }
  function suspend() {
    authenticated = false;
    outstanding = false;
    clearFrame();
    if (socket && socket.readyState < 2) socket.close();
  }
  reconnect();
  watchdog = setInterval(() => {
    if (authenticated && Date.now() - lastReply > Math.max(6000, pollMs * 4)) {
      suspend();
      return;
    }
    sendView();
  }, pollMs);
  return {
    stop,
    suspend,
    move(bankDelta, pageDelta) {
      if (!Number.isInteger(bankDelta) || !Number.isInteger(pageDelta)) return;
      wanted.bank = Math.max(0, Math.min(65535, wanted.bank + bankDelta));
      wanted.page = Math.max(0, Math.min(65535, wanted.page + pageDelta));
      clearFrame();
      sendView();
    },
    press(note) {
      if (!authenticated) return;
      if (Date.now() - lastReply > Math.max(6000, pollMs * 4)) {
        suspend();
        return;
      }
      const cell = cellForNote(frame, note);
      if (!cell) return;
      wanted.selectedId = cell.taskId;
      sendView();
    },
  };
}
