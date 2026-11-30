// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createPaperclipProvider } from '@gridlith/paperclip';
import { createParadevProvider } from '@gridlith/paradev';
import { runView, startPairedView } from './paired-server.mjs';
import { paperclipReader } from './paperclip-serve.mjs';

function invalid() {
  throw new Error('Invalid portfolio configuration.');
}
function exact(object, keys) {
  if (
    !object ||
    typeof object !== 'object' ||
    Array.isArray(object) ||
    Object.keys(object).some((k) => !keys.includes(k))
  )
    invalid();
}

export function portfolioSources(config, env = process.env) {
  exact(config, ['sources']);
  if (!Array.isArray(config.sources) || config.sources.length < 1 || config.sources.length > 8) invalid();
  const ids = new Set(),
    scopes = new Set(),
    credentials = new Set();
  return config.sources.map((entry) => {
    exact(entry, ['id', 'label', 'kind', 'tokenEnv', 'settings']);
    const { id, label, kind, settings, tokenEnv } = entry;
    if (
      typeof id !== 'string' ||
      !/^[a-z][a-z0-9-]{0,31}$/.test(id) ||
      ids.has(id) ||
      typeof label !== 'string' ||
      !label.trim() ||
      label.length > 80 ||
      typeof tokenEnv !== 'string' ||
      !/^GRIDLITH_VIEWER_[A-Z0-9_]{1,48}_TOKEN$/.test(tokenEnv) ||
      credentials.has(tokenEnv)
    )
      invalid();
    ids.add(id);
    credentials.add(tokenEnv);
    const viewerCredential = env[tokenEnv];
    const token = () => viewerCredential;
    let scope, open;
    if (kind === 'paperclip') {
      exact(settings, ['origin', 'companyId', 'companyPrefix', 'companyName', 'workspaceId', 'projects']);
      const opts = { ...settings, allowedOrigins: [settings.origin], token };
      scope = createPaperclipProvider(opts).scope;
      open = () => paperclipReader(opts, { includeSourceLinks: false });
    } else if (kind === 'paradev') {
      exact(settings, ['origin', 'workspaceId', 'paradevWorkspaceId', 'projectId', 'principalId']);
      const opts = { ...settings, token };
      scope = createParadevProvider(opts).scope;
      open = () => {
        const provider = createParadevProvider(opts);
        return async (signal) => {
          const observedAt = Date.now();
          const workspace = await provider.readWorkspace(signal);
          return { observedAt, body: { workspaceName: workspace.name } };
        };
      };
    } else invalid();
    const key = JSON.stringify([scope.workspaceId, scope.providerInstanceId]);
    if (scopes.has(key)) invalid();
    scopes.add(key);
    return { id, label, kind, open };
  });
}

export function startPortfolioView(sources, options) {
  return startPairedView(
    '/portfolio',
    () => ({
      sources: sources.map(({ id, label, kind }) => ({ id, label, kind })),
      readers: new Map(sources.map(({ id, open }) => [`/session/source/${id}`, open()])),
    }),
    options,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runView(async (path) => {
    const config = JSON.parse(await readFile(path, 'utf8'));
    return startPortfolioView(portfolioSources(config));
  }).catch(() => {
    console.error('Cannot open the portfolio. Check the local configuration and controlling terminal.');
    process.exitCode = 1;
  });
}
