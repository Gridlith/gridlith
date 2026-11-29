#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { emitKeypressEvents } from 'node:readline';
import { bridgeAddress, connectSurface } from './client.mjs';
import { openMidi, userPort } from './midi.mjs';
import { noteFor, terminalView } from './surface.mjs';

const usage = 'gridlith-push2 <ws://127.0.0.1:PORT/v1> [--midi "Ableton Push 2 User Port"]';
async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage);
    return;
  }
  if (args.length !== 1 && !(args.length === 3 && args[1] === '--midi')) throw new Error('usage');
  const address = bridgeAddress(args[0]);
  const port = args.length === 3 ? userPort(args[2]) : null;
  const input = process.stdin,
    output = process.stdout;
  if (!input.isTTY || !output.isTTY) throw new Error('tty');
  input.setRawMode(true);
  emitKeypressEvents(input);
  input.resume();
  let client,
    midi,
    last = null,
    row = 0,
    column = 0,
    done = false,
    midiStatus = '',
    initialArm = Boolean(port);
  function stop() {
    if (done) return;
    done = true;
    client?.stop();
    midi?.close().then((returned) => {
      if (!returned) console.error('Push 2 did not confirm a return to Live mode.');
    });
    input.setRawMode(false);
    input.pause();
    input.removeAllListeners('keypress');
    output.write('\n');
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('SIGHUP', stop);
  function display(frame) {
    last = frame;
    if (done) return;
    output.write(
      '\x1b[2J\x1b[H' +
        terminalView(frame, { row, column }) +
        '\nCursor ' +
        (row + 1) +
        ',' +
        (column + 1) +
        '   ' +
        midiStatus +
        '\nArrows: cursor   Enter: select   [ ]: bank   - +: page   q: quit' +
        (port ? '   m: rearm MIDI' : '') +
        '\n',
    );
    midi?.render(frame);
  }
  function arm() {
    if (!port || midi) return;
    midiStatus = 'MIDI user port requested';
    try {
      midi = openMidi(
        port,
        (note) => client.press(note),
        (bank, page) => client.move(bank, page),
        () => {
          midi = null;
          midiStatus = 'MIDI unavailable · reconnect, then press m';
          display(last);
        },
      );
      midi.render(last);
    } catch {
      midiStatus = 'MIDI unavailable · check the exact User port and command-line tools';
      display(last);
    }
  }
  output.write('Pairing code (hidden): ');
  const code = await new Promise((resolve) => {
    let secret = '';
    function key(value, key) {
      if (key?.ctrl && key.name === 'c') {
        cleanup();
        resolve(null);
        return;
      }
      if (key?.name === 'return') {
        cleanup();
        resolve(secret);
        secret = '';
        return;
      }
      if (key?.name === 'backspace') {
        secret = secret.slice(0, -1);
        return;
      }
      if (typeof value === 'string' && /^[\w-]+$/.test(value) && secret.length + value.length <= 64)
        secret += value;
    }
    function cleanup() {
      input.off('keypress', key);
    }
    input.on('keypress', key);
  });
  if (!code || !/^[\w-]{32}$/.test(code)) {
    stop();
    return;
  }
  client = connectSurface({
    address,
    code,
    onFrame: (frame) => {
      display(frame);
      if (frame && initialArm) {
        initialArm = false;
        arm();
      }
    },
    onEnd: () => {
      stop();
      console.error('Pairing expired or connection was rejected. Request a new code.');
      process.exitCode = 1;
    },
  });
  input.on('keypress', (value, key) => {
    if (value === 'q' || (key?.ctrl && key.name === 'c')) {
      stop();
      return;
    }
    if (value === 'm' && last) {
      arm();
      return;
    }
    if (value === '[' || value === ']') client.move(value === ']' ? 1 : -1, 0);
    else if (value === '-' || value === '+') client.move(0, value === '+' ? 1 : -1);
    else if (key?.name === 'return') client.press(noteFor(row, column));
    else {
      const move = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] }[key?.name];
      if (!move) return;
      row = Math.max(0, Math.min(7, row + move[0]));
      column = Math.max(0, Math.min(7, column + move[1]));
      display(last);
    }
  });
  display(null);
}
main(process.argv.slice(2)).catch(() => {
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  console.error(`${usage}\nUse an interactive terminal and the bridge demo’s loopback URL.`);
  process.exitCode = 1;
});
