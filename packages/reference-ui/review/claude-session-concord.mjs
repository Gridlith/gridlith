// SPDX-License-Identifier: Apache-2.0
import { displayReply } from './session-reply.mjs';

// The native CLI's successful JSON result identifies the resumed UUID and
// contains the response to this one stdin turn. Never infer a reply from an
// unrelated "latest assistant message" in the session transcript.
export function claudeConcordRelay({ route, home, sessionId, destination, revision, start, notify }) {
  let running = false,
    terminal;
  async function flush() {
    const outcome = terminal;
    if (outcome) {
      await route.settle(outcome);
      if (terminal === outcome) terminal = null;
    }
  }
  async function finish(outcome) {
    terminal = outcome;
    try {
      await flush();
    } catch {
      /* Next snapshot retries a known native outcome without resending. */
    } finally {
      running = false;
      notify();
    }
  }
  async function pump(turn) {
    if (running || !turn?.idle) return;
    const intent = await route.claim();
    if (!intent) return;
    const { requestId } = intent;
    if (intent.destination !== destination || intent.revision !== revision(turn)) {
      await finish({ requestId, status: 'not-sent' });
      return;
    }
    running = true;
    try {
      const job = start(home, sessionId, intent.text);
      void job.result.then(
        (replyText) =>
          finish(
            typeof replyText === 'string' && replyText.trim()
              ? { requestId, status: 'replied', replyText: displayReply(replyText, 'Claude Code') }
              : { requestId, status: 'accepted' },
          ),
        (error) => finish({ requestId, status: error?.code === 'DRAFT_NOT_SENT' ? 'not-sent' : 'unknown' }),
      );
      notify();
    } catch {
      await finish({ requestId, status: 'not-sent' });
    }
  }
  return {
    async snapshot(turn) {
      await flush();
      let receipt = await route.latest();
      if (receipt?.status === 'queued' && !running && turn?.idle) {
        await pump(turn);
        receipt = await route.latest();
      }
      return { deliveryReceipt: receipt, running };
    },
    async send(intent, turn) {
      await flush();
      const prior = await route.read(intent.requestId);
      if (!prior && (!turn?.idle || revision(turn) !== intent.revision))
        throw Object.assign(Error('Review the current Claude session again.'), { code: 'DRAFT_NOT_SENT' });
      const outcome = await route.submit(intent);
      if (outcome.status === 'queued') await pump(turn);
      return outcome;
    },
  };
}
