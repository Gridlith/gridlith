// SPDX-License-Identifier: Apache-2.0
import { pathToFileURL } from 'node:url';
import { createPaperclipProvider } from '@gridlith/paperclip';
import { readPaperclipConfig } from '@gridlith/paperclip/host';
import { runView, startPairedView } from './paired-server.mjs';

export function paperclipReader(config, { includeSourceLinks = true } = {}) {
  const provider = createPaperclipProvider(config);
  let sequence = null;
  return async (signal) => {
    await provider.discover(signal);
    const snapshot = await provider.snapshot({ signal, previousSequence: sequence });
    sequence = snapshot.sequence;
    if (includeSourceLinks)
      return { observedAt: snapshot.observedAt, body: { snapshot, sourceOrigin: config.origin } };
    const entities = snapshot.entities.map(({ externalId, sourceUrl, locator, ...entity }) => entity);
    return { observedAt: snapshot.observedAt, body: { snapshot: { ...snapshot, entities } } };
  };
}

export async function startPaperclipView(config, options) {
  createPaperclipProvider(config);
  return startPairedView(
    '/paperclip',
    () => ({
      readers: new Map([['/session/snapshot', paperclipReader(config)]]),
    }),
    options,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runView(async (path) => startPaperclipView(await readPaperclipConfig(path))).catch(() => {
    console.error('Cannot open the Paperclip view. Check the local config and controlling terminal.');
    process.exitCode = 1;
  });
}
