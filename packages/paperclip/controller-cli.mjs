#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { open } from 'node:fs/promises';
import { readPaperclipConfig, startPaperclipController } from './host.mjs';

const usage = 'Usage: gridlith-paperclip-controller <config.json>';

async function run(path) {
  const config = await readPaperclipConfig(path);
  const tty = await open('/dev/tty', 'w');
  let controller;
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  const stopped = new Promise((resolve) => stop.signal.addEventListener('abort', resolve, { once: true }));
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  try {
    controller = await startPaperclipController(config);
    if (stop.signal.aborted) return;
    const show = () =>
      tty.write(`Bridge ${controller.url}\nOne-use pairing code: ${controller.issuePairingCode()}\n`);
    await show();
    const newCode = () =>
      Promise.resolve()
        .then(show)
        .catch(() => {});
    process.on('SIGUSR1', newCode);
    try {
      await stopped;
    } finally {
      process.off('SIGUSR1', newCode);
    }
  } finally {
    try {
      await controller?.close();
    } finally {
      await tty.close();
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
    }
  }
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') console.log(usage);
else if (args.length !== 1) {
  console.error(usage);
  process.exitCode = 2;
} else {
  run(args[0]).catch(() => {
    console.error('Cannot run the Paperclip controller. Check the source, viewer access and local terminal.');
    process.exitCode = 1;
  });
}
