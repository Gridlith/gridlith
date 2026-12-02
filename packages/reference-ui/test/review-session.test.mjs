// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession } from '../review/session.mjs';

test('selection previews, stale revisions and replay cannot submit; confirmation is shared', async () => {
  let revision = 'a',
    answered = 0;
  const source = {
    list: async () => [
      { id: 'q', title: 'Choose', revision, options: [{ id: 'x', label: 'First' }], text: 'Question' },
    ],
    answer: async ({ optionId }) => {
      assert.equal(optionId, 'x');
      answered++;
    },
  };
  const session = createSession(source, { openLink: async () => {} });
  await session.refresh();
  const act = (type, more = {}) => session.act({ type, frameKey: session.frame().frameKey, ...more });
  await act('option', { index: 0 });
  assert.equal(answered, 0);
  const old = session.frame().pending.nonce;
  revision = 'b';
  await act('confirm', { nonce: old });
  assert.equal(answered, 0);
  await act('option', { index: 0 });
  await act('confirm', { nonce: old });
  assert.equal(answered, 0);
  const event = { type: 'confirm', nonce: session.frame().pending.nonce, frameKey: session.frame().frameKey };
  await Promise.all([session.act(event), session.act(event)]);
  await session.act(event);
  assert.equal(answered, 1);
  assert.equal(session.frame().receipt.label, 'First');
});

test('lost successful reply is reconciled with a read-only receipt after reconnection', async () => {
  const question = {
    id: 'q',
    revision: 'v1',
    title: 'Pick one',
    text: 'Question',
    options: [{ id: 'one', label: 'One' }],
  };
  let writes = 0,
    reachable = true;
  const source = {
    list: async () => {
      if (!reachable) throw Error('offline');
      return writes ? [] : [question];
    },
    answer: async () => {
      writes++;
      reachable = false;
      throw Object.assign(Error('reply lost'), { code: 'ANSWER_OUTCOME_UNKNOWN' });
    },
    readReceipt: async (intent) => {
      assert.equal(intent.optionId, 'one');
      return { receiptId: 'r', acceptedAt: 'now' };
    },
  };
  const s = createSession(source, {});
  await s.refresh();
  await s.act({ type: 'option', index: 0, frameKey: s.frame().frameKey });
  await s.act({ type: 'confirm', frameKey: s.frame().frameKey, nonce: s.frame().pending.nonce });
  assert.equal(writes, 1);
  assert.match(s.frame().notice, /No answer will be resent/);
  reachable = true;
  await s.refresh();
  assert.equal(s.frame().receipt.receiptId, 'r');
  assert.equal(writes, 1);
});

test('definitive failures do not latch recovery or overwrite a later recorded answer', async () => {
  for (const lostBeforeChange of [false, true]) {
    let writes = 0,
      reads = 0,
      revision = '1';
    const question = { id: 'q', title: 'Pick', text: 'Choose', options: [{ id: 'one', label: 'One' }] };
    const session = createSession(
      {
        list: async () => [{ ...question, revision }],
        answer: async () => {
          writes++;
          if (writes === 1) {
            revision = '2';
            throw Object.assign(Error('changed'), {
              code: lostBeforeChange ? 'ANSWER_OUTCOME_UNKNOWN' : 'ANSWER_NO_LONGER_CURRENT',
            });
          }
          return { receiptId: 'new' };
        },
        readReceipt: async () => {
          reads++;
          throw Object.assign(Error('changed'), { code: 'ANSWER_NO_LONGER_CURRENT' });
        },
      },
      {},
    );
    await session.refresh();
    async function confirm() {
      await session.act({ type: 'option', index: 0, frameKey: session.frame().frameKey });
      await session.act({
        type: 'confirm',
        nonce: session.frame().pending.nonce,
        frameKey: session.frame().frameKey,
      });
    }
    await confirm();
    await confirm();
    await session.refresh();
    assert.equal(reads, lostBeforeChange ? 1 : 0);
    assert.equal(writes, 2);
    assert.equal(session.frame().receipt.receiptId, 'new');
    assert.doesNotMatch(session.frame().notice, /unverified|resent/i);
  }
});

test('switching choices replaces the preview and accepts only its latest confirmation', async () => {
  const writes = [];
  const question = {
    id: 'q',
    title: 'Pick',
    text: '?',
    revision: '1',
    options: Array.from({ length: 7 }, (_, index) => ({
      id: String(index),
      label: index === 0 ? 'A long choice. '.repeat(64) : `Choice ${index}`,
    })),
  };
  const session = createSession(
    {
      list: async () => (writes.length ? [] : [question]),
      answer: async (answer) => writes.push(answer),
    },
    {},
  );
  await session.refresh();
  const act = (event) => session.act({ frameKey: session.frame().frameKey, ...event });
  await act({ type: 'option', index: 0 });
  const originalFrame = session.frame();
  for (let i = 0; i < 10; i++) await act({ type: 'scroll', delta: 1 });
  assert.equal(session.frame().scroll, 10);
  await act({ type: 'options', delta: 1 });
  assert.equal(session.frame().pending.nonce, originalFrame.pending.nonce);
  await act({ type: 'option', index: 0 });
  const latestFrame = session.frame();
  assert.equal(latestFrame.pending.optionId, '6');
  assert.notEqual(latestFrame.pending.nonce, originalFrame.pending.nonce);
  assert.equal(latestFrame.scroll, 0);
  await act({ type: 'confirm', frameKey: originalFrame.frameKey, nonce: originalFrame.pending.nonce });
  await act({ type: 'confirm', nonce: originalFrame.pending.nonce });
  assert.equal(writes.length, 0);
  await act({ type: 'confirm', nonce: latestFrame.pending.nonce });
  assert.deepEqual(writes, [{ id: 'q', revision: '1', optionId: '6', confirmed: true }]);
});

test('read indicators follow explicit views of each visible question revision across surfaces', async () => {
  const task = (id, options = [{ id: 'x', label: 'First' }]) => ({
    id,
    revision: '1',
    title: id,
    text: 'A question',
    options,
  });
  let items = [task('first'), task('info', []), task('second')];
  const viewed = new Set();
  const written = [];
  const source = { list: async () => items };
  const session = createSession(source, { viewed, onViewed: (key) => written.push(key) });
  const act = (type, more) => session.act({ frameKey: session.frame().frameKey, type, ...more });
  const unread = () => session.frame().cells.map((cell) => cell.unread);
  await session.refresh();
  assert.equal(session.frame().selectedId, 'first');
  assert.equal(session.frame().canNext, true);
  assert.deepEqual(unread(), [true, false, true]);
  const stale = session.frame().frameKey;
  items = [items[0], items[1], { ...items[2], revision: '2' }];
  await session.refresh();
  await act('pad', { frameKey: stale, row: 2, column: 0 });
  await act('option', { index: 3 });
  assert.equal(written.length, 0);
  await act('option', { index: 0 });
  await act('scroll', { delta: 1 });
  assert.deepEqual(unread(), [false, false, true]);
  await session.refresh();
  await act('attention');
  await act('pad', { row: 1, column: 0 });
  await act('pad', { row: 7, column: 1 });
  assert.equal(session.frame().selectedId, null);
  assert.equal(written.length, 1);
  await act('pad', { row: 0, column: 0 });
  await act('next');
  assert.equal(session.frame().selectedId, 'second');
  assert.deepEqual(unread(), [false, false]);
  assert.equal(written.length, 2);
  assert.match(written[0], /^[0-9a-f]{64}$/);
  assert.deepEqual([...viewed], written);

  const reopened = createSession(source, { viewed: new Set(written) });
  await reopened.refresh();
  assert.deepEqual(
    reopened.frame().cells.map((cell) => cell.unread),
    [false, false, false],
  );
  items = [items[0], items[1], { ...items[2], revision: '3' }];
  await session.refresh();
  assert.deepEqual(unread(), [false, true]);
  await act('scroll', { delta: -1 });
  assert.deepEqual(unread(), [false, false]);
  assert.equal(written.length, 3);
  items = [items[1]];
  await session.refresh();
  assert.equal(session.frame().canNext, false);
});

test('priority applies to unread and viewed questions and an explicit block outranks regular', async () => {
  let priority = 'regular';
  let blocking = false;
  const item = {
    id: 'format',
    title: 'Format',
    revision: 'r1',
    text: 'Which format?',
    options: [{ id: 'wav', label: 'WAV' }],
  };
  const session = createSession({ list: async () => [{ ...item, priority, blocking }] }, {});
  await session.refresh();
  const cell = () => session.frame().cells[0];
  assert.equal(cell().priority, 'regular');
  await session.act({ type: 'pad', row: 0, column: 0, frameKey: session.frame().frameKey });
  blocking = true;
  await session.refresh();
  assert.equal(cell().unread, false);
  assert.equal(cell().priority, 'high');
  blocking = false;
  priority = 'high';
  await session.refresh();
  assert.equal(cell().priority, 'high');
  priority = 'regular';
  await session.refresh();
  assert.equal(cell().priority, 'regular');
});

test('project rows compact after a confirmed completion without moving the selected intent', async () => {
  const tasks = Array.from({ length: 10 }, (_, i) => ({
    id: `issue-${i}`,
    projectId: 'one',
    title: `Review ${i}`,
    text: 'Choose',
    revision: '1',
    options: [{ id: 'yes', label: 'Yes' }],
  }));
  const other = { ...tasks[0], id: 'other', projectId: 'two' };
  let items = [...tasks, other],
    completedIds = [],
    failed = false;
  const source = {
    listSnapshot: async () => {
      if (failed) throw Error('unavailable');
      return {
        items,
        completedIds,
        projects: [
          { id: 'one', name: 'PRs' },
          { id: 'two', name: 'Build' },
        ],
      };
    },
  };
  const session = createSession(source, {});
  const act = (type, event) => session.act({ type, frameKey: session.frame().frameKey, ...event });
  await session.refresh();
  assert.deepEqual(
    session.frame().rows.map((row) => row.name),
    ['PRs', 'Build'],
  );
  assert.equal(session.frame().cells.find((c) => c.row === 1 && c.column === 0).id, 'other');
  await act('bank', { delta: 1 });
  await act('pad', { row: 0, column: 0 });
  await act('option', { index: 0 });
  const nonce = session.frame().pending.nonce;
  items = [other, ...tasks.slice(1).reverse()];
  completedIds = ['issue-0'];
  await session.refresh();
  assert.equal(session.frame().selectedId, 'issue-8');
  assert.equal(session.frame().bank, 1);
  await new Promise((resolve) => setTimeout(resolve, 960));
  assert.equal(session.frame().selectedId, 'issue-8');
  assert.equal(session.frame().pending.nonce, nonce);
  assert.equal(session.frame().bank, 0);
  assert.equal(session.frame().cells.find((c) => c.row === 0 && c.column === 7).id, 'issue-8');
  assert.equal(
    session.frame().cells.some((c) => c.completing),
    false,
  );
  items = items.filter((i) => i.id !== 'other');
  await session.refresh();
  assert.equal(
    session.frame().cells.some((c) => c.id === 'other'),
    false,
  );
  await act('project', { row: 1 });
  assert.deepEqual(
    session.frame().rows.map((r) => r.id),
    ['two'],
  );
  assert.equal(session.frame().cells.length, 0);
  failed = true;
  await session.refresh();
  assert.equal(session.frame().rows.length, 0);
  assert.equal(session.frame().pending, null);
});

test('only a witnessed completion pulses, immediately drops actions, and a stale press never retargets', async () => {
  const task = (id) => ({ id, revision: '1', title: id, text: '?', options: [{ id: 'x', label: 'X' }] });
  let items = [task('a'), task('b')],
    completedIds = [];
  const session = createSession({ listSnapshot: async () => ({ items, completedIds }) }, {});
  await session.refresh();
  const before = session.frame().frameKey;
  items = [items[1]];
  completedIds = ['a'];
  await session.refresh();
  const fresh = session.frame();
  assert.equal(fresh.selectedId, null);
  assert.equal(fresh.cells[0].completing, true);
  assert.equal(fresh.items.find((i) => i.id === 'a').canFocus, false);
  await session.act({ type: 'pad', row: 0, column: 0, frameKey: fresh.frameKey });
  assert.equal(session.frame().selectedId, null);
  await session.act({ type: 'pad', row: 0, column: 1, frameKey: before });
  assert.equal(session.frame().selectedId, null);
});

test('hardware dictation binds a draft to a selected destination and never submits it', async () => {
  const first = {
    id: 'first',
    title: 'Review',
    revision: 'one',
    projectId: 'p',
    text: '',
    primaryUrl: 'https://github.com/example/project/pull/1',
    options: [],
  };
  const second = { ...first, id: 'second', primaryUrl: 'https://github.com/example/project/pull/2' };
  const commands = [];
  const s = createSession(
    { list: async () => [first, second] },
    { macControl: (command) => commands.push(command) },
  );
  await s.refresh();
  const act = (event, physical = true) => s.act({ frameKey: s.frame().frameKey, ...event }, physical);
  await act({ type: 'record', pressed: true }, false);
  assert.deepEqual(commands, []);
  await act({ type: 'scroll', delta: 1 });
  assert.equal(s.frame().scroll, 1);
  await act({ type: 'record', pressed: true });
  assert.equal(s.frame().scroll, 0);
  const bound = commands[0].record;
  assert.equal(bound.id, first.id);
  assert.equal(bound.url, first.primaryUrl);
  const pressFrame = s.frame().frameKey;
  await act({ type: 'record', pressed: true });
  assert.equal(commands.length, 1);
  s.updateDraft({ ...bound, text: 'Check the title.' });
  assert.equal(s.frame().draft.text, 'Check the title.');
  await act({ type: 'record', pressed: false, frameKey: pressFrame });
  assert.equal(commands[1].record.pressed, false);
  await act({ type: 'pageScroll', delta: 3 });
  assert.deepEqual(commands[2], { pageScroll: { url: first.primaryUrl, delta: 3 } });
  await act({ type: 'confirm' });
  await act({ type: 'next' });
  await act({ type: 'pad', row: 0, column: 1 });
  assert.equal(commands.at(-1).record.cancelled, true);
  s.updateDraft({ ...bound, text: 'Late text' });
  assert.equal(s.frame().draft, undefined);
  await act({ type: 'pad', row: 0, column: 0 });
  await act({ type: 'record', pressed: true });
  assert.notEqual(commands.at(-1).record.key, bound.key);
  s.updateDraft({ ...bound, text: 'Old draft after returning' });
  assert.equal(s.frame().draft, undefined);
  s.cancelRecording();
});

test('a same-destination revision clears stale choices and preserves held dictation and its preview', async () => {
  let item = {
    id: 'task',
    title: 'Review',
    revision: '1',
    text: 'Which option?',
    primaryUrl: 'https://github.com/example/project/pull/1',
    options: [{ id: 'yes', label: 'Yes' }],
  };
  const commands = [];
  const session = createSession({ list: async () => [item] }, { macControl: (c) => commands.push(c) });
  await session.refresh();
  const act = (event) => session.act({ frameKey: session.frame().frameKey, ...event }, true);
  await act({ type: 'option', index: 0 });
  const stale = session.frame().pending.nonce;
  item = { ...item, revision: '2', title: 'New title' };
  await session.refresh();
  assert.equal(session.frame().pending, null);
  await act({ type: 'confirm', nonce: stale });
  const pressFrame = session.frame().frameKey;
  await act({ type: 'record', pressed: true });
  const bound = commands[0].record;
  session.updateDraft({ ...bound, text: 'First words' });
  item = { ...item, revision: '3', title: 'Revised title' };
  await session.refresh();
  assert.equal(commands.length, 1);
  assert.equal(session.frame().draft.text, 'First words');
  await act({ type: 'record', pressed: false, frameKey: pressFrame });
  assert.deepEqual(commands[1], { record: { ...bound, pressed: false } });
  session.updateDraft({ ...bound, text: 'Final words' });
  item = { ...item, revision: '4', options: [] };
  await session.refresh();
  assert.equal(session.frame().draft.text, 'Final words');
  item = { ...item, primaryUrl: 'https://github.com/example/project/pull/2' };
  await session.refresh();
  assert.equal(commands.at(-1).record.cancelled, true);
  assert.equal(session.frame().draft, undefined);
});

async function draftSession(dispatchDraft) {
  const item = {
    id: 'pr-review',
    revision: '1',
    title: 'Review the pull request',
    text: 'A pull request needs attention.',
    options: [],
    primaryUrl: 'https://github.com/example/project/pull/1',
    agentDestination: 'Reviewer · Paperclip issue R-1',
  };
  let closed = false;
  const session = createSession(
    {
      listSnapshot: async () => ({
        items: closed ? [] : [{ ...item }],
        completedIds: closed ? [item.id] : [],
      }),
    },
    { dispatchDraft },
  );
  await session.refresh();
  return {
    session,
    item,
    close: () => {
      closed = true;
    },
    act: (type, data) => session.act({ type, frameKey: session.frame().frameKey, ...data }),
  };
}

test('agent instructions preview exact text, dispatch once and retain the task until witnessed closure', async () => {
  const calls = [];
  const { session, item, act, close } = await draftSession((intent) => calls.push(intent));
  const text = 'Close this PR.\n\n  Preserve the branch. ';
  assert.equal(session.frame().items[0].canDraft, true);
  assert.equal(session.frame().items[0].canRecord, false);
  await act('draftEdit', { text });
  const before = session.frame();
  assert.equal(before.draft.destination, item.agentDestination);
  assert.equal(before.draft.url, item.primaryUrl);
  assert.equal(before.draft.mode, 'agent');
  assert.equal(before.draft.text, text);
  assert.equal(calls.length, 0);
  const confirm = { type: 'draftConfirm', frameKey: before.frameKey, nonce: before.draft.nonce };
  await Promise.all([session.act(confirm, true), session.act(confirm)]);
  await session.act(confirm);
  assert.deepEqual(calls, [{ item, text, mode: 'agent', requestId: before.draft.nonce }]);
  assert.equal(session.frame().draft.status, 'sent');
  await session.refresh();
  await act('pad', { row: 0, column: 0 });
  assert.equal(session.frame().items[0].deliveryStatus, 'Sent to agent');
  assert.equal(session.frame().cells[0].completing, undefined);
  await act('draftEdit', { text });
  assert.equal(session.frame().draft.canConfirm, false);
  close();
  await session.refresh();
  assert.equal(session.frame().cells[0].completing, true);
  assert.equal(session.frame().draft, undefined);
});

test('editing text, changing the route, or reassigning an agent invalidates the preview', async () => {
  const calls = [];
  const { session, item, act } = await draftSession((intent) => calls.push(intent));
  await act('draftEdit', { text: 'Close it.' });
  const first = session.frame().draft;
  await act('draftEdit', { text: 'Keep it open.' });
  await act('draftConfirm', { nonce: first.nonce });
  const edited = session.frame().draft;
  item.agentDestination = 'Second reviewer · Paperclip issue R-1';
  await act('draftConfirm', { nonce: edited.nonce });
  assert.equal(session.frame().draft.destination, item.agentDestination);
  await act('draftMode', { mode: 'comment' });
  const comment = session.frame().draft;
  assert.equal(comment.text, 'Keep it open.');
  assert.equal(comment.destination, item.primaryUrl);
  await act('draftConfirm', { nonce: edited.nonce });
  assert.equal(calls.length, 0);
  await act('draftConfirm', { nonce: comment.nonce });
  assert.deepEqual(calls, [{ item, text: comment.text, mode: 'comment', requestId: comment.nonce }]);
  assert.equal(session.frame().items[0].deliveryStatus, 'Comment posted');
  await act('draftEdit', { text: 'A new message' });
  assert.equal(session.frame().draft.mode, 'agent');
});

test('unknown delivery remains unverified across reselection; safe rejection requires a fresh confirmation', async () => {
  let writes = 0;
  const { session, act } = await draftSession(() => {
    writes++;
    if (writes === 1) throw Object.assign(Error(), { code: 'DRAFT_NOT_SENT' });
    throw Error('connection lost after submitting');
  });
  await act('draftEdit', { text: 'Please investigate.' });
  const nonce = session.frame().draft.nonce;
  await act('draftConfirm', { nonce });
  assert.equal(session.frame().draft.status, 'failed');
  assert.equal(session.frame().draft.canConfirm, true);
  await act('draftConfirm', { nonce });
  assert.equal(writes, 1);
  await act('draftConfirm', { nonce: session.frame().draft.nonce });
  assert.equal(session.frame().draft.status, 'unknown');
  await session.refresh();
  await act('pad', { row: 0, column: 0 });
  await act('draftEdit', { text: 'Please investigate.' });
  assert.equal(session.frame().draft.status, 'unknown');
  assert.equal(session.frame().draft.canConfirm, false);
  await act('draftConfirm', { nonce: session.frame().draft.nonce });
  assert.equal(writes, 2);
});

test('no implicit fallback or send when writer, assigned agent or wording is missing', async () => {
  const { session, item, act } = await draftSession();
  await act('draftEdit', { text: 'Hello' });
  assert.equal(session.frame().draft.canConfirm, false);
  item.agentDestination = undefined;
  await session.refresh();
  assert.equal(session.frame().draft.mode, 'agent');
  assert.equal(session.frame().draft.destination, '');
  const second = await draftSession(() => assert.fail('unexpected dispatch'));
  second.item.agentDestination = undefined;
  await second.session.refresh();
  await second.act('draftEdit', { text: 'Hello' });
  assert.equal(second.session.frame().draft.canConfirm, false);
  await second.act('draftMode', { mode: 'comment' });
  assert.equal(second.session.frame().draft.canConfirm, true);
  await second.act('draftEdit', { text: '  \n' });
  assert.equal(second.session.frame().draft.canConfirm, false);
});

test('a rejected message can switch destination only through a new preview and confirmation', async () => {
  const calls = [];
  const { session, item, act } = await draftSession((intent) => {
    calls.push(intent);
    if (intent.mode === 'agent') throw Object.assign(Error(), { code: 'DRAFT_NOT_SENT' });
  });
  const text = 'Inspect the review.';
  await act('draftEdit', { text });
  await act('draftConfirm', { nonce: session.frame().draft.nonce });
  const refused = session.frame().draft;
  assert.equal(refused.canChangeMode, true);
  await act('draftMode', { mode: 'comment' });
  const alternate = session.frame().draft;
  assert.equal(alternate.destination, item.primaryUrl);
  assert.equal(alternate.text, text);
  assert.notEqual(alternate.nonce, refused.nonce);
  await act('draftConfirm', { nonce: refused.nonce });
  assert.equal(calls.length, 1);
  await act('draftConfirm', { nonce: alternate.nonce });
  assert.deepEqual(
    calls.map((c) => c.mode),
    ['agent', 'comment'],
  );
  assert.equal(session.frame().draft.canChangeMode, false);
  await act('draftMode', { mode: 'agent' });
  assert.equal(session.frame().draft.mode, 'comment');
});

test('device retries and pressing the selected pad preserve the reviewed web draft', async () => {
  const { session, act } = await draftSession(() => assert.fail('unexpected delivery'));
  await act('draftEdit', { text: 'Please keep the branch.' });
  await act('draftMode', { mode: 'comment' });
  await act('scroll', { delta: 1 });
  const before = session.frame();
  session.cancelRecording();
  session.cancelRecording();
  await act('pad', { row: 0, column: 0 });
  assert.deepEqual(session.frame().draft, before.draft);
  assert.equal(session.frame().scroll, before.scroll);
  await act('cancel');
  assert.equal(session.frame().draft, undefined);
  await act('draftConfirm', { nonce: before.draft.nonce });
});

test('interrupting device capture preserves preview but rejects late native text', async () => {
  const { item } = await draftSession();
  const commands = [];
  const session = createSession({ list: async () => [item] }, { macControl: (cmd) => commands.push(cmd) });
  await session.refresh();
  const press = () =>
    session.act({ type: 'record', pressed: true, frameKey: session.frame().frameKey }, true);
  await press();
  const first = commands[0].record;
  session.updateDraft({ ...first, text: 'Original' });
  await session.act({ type: 'pad', row: 0, column: 0, frameKey: session.frame().frameKey }, true);
  assert.equal(commands.length, 1);
  session.updateDraft({ ...first, text: 'Second sentence' });
  const preview = session.frame().draft;
  session.cancelRecording();
  assert.deepEqual(commands.at(-1).record, { ...first, pressed: false, cancelled: true });
  session.updateDraft({ ...first, text: 'Late paste' });
  assert.deepEqual(session.frame().draft, preview);
  await press();
  assert.notEqual(commands.at(-1).record.key, first.key);
});

test('Close tab follows the current Focus destination on a Mac and rejects stale presses', async () => {
  const issue = {
    id: 'r1',
    revision: '1',
    title: 'Review',
    text: '',
    options: [],
    primaryUrl: 'https://github.com/example/project/pull/1',
    sourceUrl: 'http://127.0.0.1:3100/EX/issues/r1',
  };
  const source = { list: async () => [issue] };
  const calls = [];
  const openLink = (item, kind) => calls.push([kind, item.primaryUrl || item.sourceUrl]);
  const session = createSession(source, { macControl() {}, openLink });
  await session.refresh();
  const event = () => ({ type: 'closeTab', frameKey: session.frame().frameKey });
  const original = event();
  assert.equal(session.frame().items[0].canCloseTab, true);
  await session.act(original, true);
  assert.deepEqual(calls, [['closeTab', issue.primaryUrl]]);
  delete issue.primaryUrl;
  await session.refresh();
  await session.act(original);
  assert.equal(calls.length, 1);
  await session.act(event());
  assert.deepEqual(calls[1], ['closeTab', issue.sourceUrl]);
  const browserOnly = createSession(source, { openLink });
  await browserOnly.refresh();
  assert.equal(browserOnly.frame().items[0].canCloseTab, false);
  await browserOnly.act({ type: 'closeTab', frameKey: browserOnly.frame().frameKey });
  delete issue.sourceUrl;
  await session.refresh();
  assert.equal(session.frame().items[0].canCloseTab, false);
  await session.act(event());
  assert.equal(calls.length, 2);
});
for (const status of ['sent', 'unknown']) {
  test(`a refresh during delayed ${status} delivery cannot rearm the confirmed message`, async () => {
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    let calls = 0;
    const { session, item, act } = await draftSession(() => {
      calls++;
      started.resolve();
      return response.promise;
    });
    await act('draftEdit', { text: 'Please check the release notes.' });
    const confirmed = session.frame().draft;
    const sending = act('draftConfirm', { nonce: confirmed.nonce });
    await started.promise;
    item.revision = '2';
    await session.refresh();
    assert.equal(session.frame().draft.status, 'sending');
    assert.equal(session.frame().draft.nonce, confirmed.nonce);
    assert.equal(session.frame().draft.canConfirm, false);
    if (status === 'unknown') response.reject(Error('delivery response lost'));
    else response.resolve();
    await sending;
    item.revision = '3';
    item.agentDestination = 'New reviewer · Paperclip issue R-1';
    await session.refresh();
    const receipt = session.frame().draft;
    assert.equal(receipt.status, status);
    assert.equal(receipt.destination, confirmed.destination);
    assert.equal(receipt.canConfirm, false);
    await act('draftConfirm', { nonce: receipt.nonce });
    await act('draftConfirm', { nonce: confirmed.nonce });
    assert.equal(calls, 1);
  });
}

test('thread dictation and typed replies preview one direct destination then reconcile its receipt', async () => {
  const threadId = '12345678-abcd-1234-9876-123456789abc';
  const url = `codex://threads/${threadId}`;
  const item = {
    id: `codex:${threadId}`,
    threadId,
    sourceKind: 'codex-thread',
    sourceUrl: url,
    threadDestination: 'Operations thread',
    title: 'Operations',
    text: 'What next?',
    options: [],
    revision: 'one',
  };
  const commands = [],
    opened = [],
    sent = [];
  const s = createSession(
    { list: async () => [item] },
    {
      macControl: (command) => commands.push(command),
      openLink: async (target, kind) => opened.push([target.sourceUrl, kind]),
      dispatchDraft: async (intent) => {
        sent.push(intent);
        return { status: 'queued' };
      },
    },
  );
  const act = (type, data = {}, physical = true) =>
    s.act({ type, frameKey: s.frame().frameKey, ...data }, physical);
  await s.refresh();
  assert.equal(s.frame().items[0].canRecord, true);
  assert.equal(s.frame().items[0].canDraft, true);
  assert.equal(s.frame().items[0].canCloseTab, true);
  await act('focus');
  await act('closeTab');
  await act('pageScroll', { delta: 1 });
  assert.deepEqual(opened, [
    [url, 'focus'],
    [url, 'closeTab'],
  ]);
  assert.deepEqual(commands, []);
  await act('record', { pressed: true });
  const captured = commands[0].record;
  assert.equal(captured.url, url);
  s.updateDraft({ ...captured, text: ' From Wispr\n' });
  assert.equal(s.frame().draft.mode, 'thread');
  assert.equal(s.frame().draft.destination, 'Operations thread');
  assert.equal(s.frame().draft.canChangeMode, false);
  const nonce = s.frame().draft.nonce;
  await act('draftMode', { mode: 'comment' });
  assert.equal(s.frame().draft.nonce, nonce);
  await act('record', { pressed: false });
  await act('draftEdit', { text: '  Updated wording\n' });
  await act('draftConfirm', { nonce });
  assert.equal(sent.length, 0);
  const latest = s.frame().draft.nonce;
  await act('draftConfirm', { nonce: latest });
  assert.equal(sent[0].mode, 'thread');
  assert.equal(sent[0].text, '  Updated wording\n');
  assert.equal(s.frame().draft.status, 'queued');
  assert.equal(s.frame().items[0].deliveryStatus, 'Queued for thread');
  item.deliveryReceipt = { requestId: 'another-request', status: 'accepted' };
  await s.refresh();
  assert.equal(s.frame().draft.status, 'queued');
  item.deliveryReceipt = { requestId: latest, status: 'accepted' };
  await s.refresh();
  assert.equal(s.frame().draft.status, 'sent');
  assert.equal(s.frame().items[0].deliveryStatus, 'Delivered to thread');
  assert.equal(s.frame().cells.length, 1);
  await act('draftConfirm', { nonce: latest });
  assert.equal(sent.length, 1);
});

test('a direct source with a malformed URL has no draft or focus controls', async () => {
  for (const sourceUrl of [
    'https://github.com/example/repo/pull/1',
    'codex://threads/invalid',
    'codex://threads/12345678-abcd-1234-9876-123456789abc\n',
  ]) {
    const s = createSession(
      {
        list: async () => [
          {
            id: 'direct',
            sourceKind: 'codex-thread',
            sourceUrl,
            title: 'Thread',
            text: '',
            options: [],
            revision: 'a',
          },
        ],
      },
      {
        macControl: () => assert.fail(),
        openLink: () => assert.fail(),
        dispatchDraft: () => assert.fail(),
      },
    );
    await s.refresh();
    const item = s.frame().items[0];
    assert.equal(item.canRecord, false);
    assert.equal(item.canDraft, false);
    assert.equal(item.canFocus, false);
    for (const event of [
      { type: 'focus' },
      { type: 'closeTab' },
      { type: 'record', pressed: true },
      { type: 'draftEdit', text: 'hello' },
    ])
      await s.act({ ...event, frameKey: s.frame().frameKey }, true);
    assert.equal(s.frame().draft, undefined);
  }
});

test('outage recovery restores the same non-chat task without rearming its answer', async () => {
  const items = ['first', 'second'].map((id) => ({
    id,
    revision: '1',
    title: id,
    text: 'Choose',
    options: [{ id: 'x', label: 'Yes' }],
  }));
  let online = true;
  const session = createSession(
    {
      list: async () => {
        if (!online) throw Error('offline');
        return items;
      },
    },
    {},
  );
  await session.refresh();
  const act = (event) => session.act({ ...event, frameKey: session.frame().frameKey });
  await act({ type: 'pad', row: 0, column: 1 });
  await act({ type: 'option', index: 0 });
  assert.ok(session.frame().pending);
  online = false;
  await session.refresh();
  await session.refresh();
  assert.equal(session.frame().selectedId, null);
  online = true;
  await session.refresh();
  assert.equal(session.frame().selectedId, 'second');
  assert.equal(session.frame().pending, null);
});

test('wake refresh rereads a newly published inventory after a pending periodic refresh', async () => {
  const first = Promise.withResolvers();
  const requests = [];
  const session = createSession(
    {
      listSnapshot: ({ force }) => {
        requests.push(force);
        return force ? { items: [], sourceObservations: { codex: { status: 'available' } } } : first.promise;
      },
    },
    {},
  );
  const periodic = session.refresh();
  const wake = session.refresh({ force: true });
  const repeatedWake = session.refresh({ force: true });
  assert.deepEqual(requests, [false]);
  first.resolve({ items: [], sourceObservations: { codex: { status: 'stale' } } });
  await Promise.all([periodic, wake, repeatedWake]);
  assert.deepEqual(requests, [false, true]);
  assert.equal(session.frame().sourceObservations.codex.status, 'available');
});
