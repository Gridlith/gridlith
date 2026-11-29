// SPDX-License-Identifier: Apache-2.0
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { padColors } from './surface.mjs';

export function userPort(name) {
  if (typeof name !== 'string' || !/^Ableton Push 2 User Port(?: [0-9]+)?$/.test(name))
    throw new Error('Specify the exact Ableton Push 2 User Port.');
  return name;
}
/** Render the current view from scratch on every attachment. Old hardware must be explicitly rearmed. */
export function midiSurface({ send, onPress, onMove }) {
  let previous = null;
  return {
    render(frame) {
      const colors = padColors(frame);
      for (let i = 0; i < 64; i++) if (previous?.[i] !== colors[i]) send(36 + i, colors[i]);
      previous = colors;
    },
    navigation(cc) {
      if (!Number.isInteger(cc) || cc < 44 || cc > 47) return;
      const [bank, page] = [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ][cc - 44];
      onMove(bank, page);
    },
    input(note) {
      if (Number.isInteger(note) && note >= 36 && note <= 99) onPress(note);
    },
  };
}
export function openMidi(name, onPress, onMove, onLost) {
  userPort(name);
  if (process.platform !== 'darwin') throw new Error('Physical output requires macOS.');
  const dir = mkdtempSync(join(tmpdir(), 'gridlith-pads-'));
  const exe = join(dir, 'coremidi');
  try {
    execFileSync(
      '/usr/bin/xcrun',
      [
        'clang',
        '-std=c11',
        '-O2',
        '-Wno-deprecated-declarations',
        '-framework',
        'CoreMIDI',
        '-framework',
        'CoreFoundation',
        fileURLToPath(new URL('./coremidi.c', import.meta.url)),
        '-o',
        exe,
      ],
      { stdio: 'pipe', timeout: 30000 },
    );
  } catch {
    rmSync(dir, { recursive: true, force: true });
    throw new Error('The macOS CoreMIDI helper could not be compiled.');
  }
  const child = spawn(exe, [name], { stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin' } });
  let closed = false;
  const surface = midiSurface({
    send: (note, color) => {
      if (!closed) child.stdin.write(`${note} ${color}\n`);
    },
    onPress,
    onMove,
  });
  const input = createInterface({ input: child.stdout });
  input.on('line', (line) => {
    if (closed) return;
    const [kind, number] = line.split(' ');
    if (kind === 'pad') surface.input(Number(number));
    if (kind === 'nav') surface.navigation(Number(number));
  });
  function lost() {
    if (!closed) {
      closed = true;
      onLost();
    }
  }
  child.stdin.on('error', lost);
  child.on('error', lost);
  const released = new Promise((resolve) => {
    child.once('close', (code) => {
      input.close();
      rmSync(dir, { recursive: true, force: true });
      lost();
      resolve(code === 0);
    });
  });
  return {
    render: surface.render,
    close() {
      if (!closed) {
        closed = true;
        child.stdin.end('release\n');
      }
      return released;
    },
  };
}
