// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const scopeKeys = ['origin', 'companyId', 'projectId', 'userId'];
const refused = (message) => Object.assign(new Error(message), { code: 'DRAFT_NOT_SENT' });
const storage = () => join(homedir(), 'Library', 'Application Support', 'Gridlith');

function privateEntry(stat) {
  return stat.uid === process.getuid() && (stat.mode & 0o077) === 0;
}

export async function loadDraftWriter(config, directory = storage()) {
  try {
    const parent = await lstat(directory);
    if (!parent.isDirectory() || !privateEntry(parent)) throw Error();
    const handle = await open(
      join(directory, 'operator-delivery.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (!privateEntry(stat) || !stat.isFile() || stat.size > 32768) throw Error();
      const profile = JSON.parse(await handle.readFile('utf8'));
      if (scopeKeys.some((key) => profile[key] !== config[key])) return null;
      if (
        typeof profile.writerUserId !== 'string' ||
        !profile.writerUserId ||
        typeof profile.token !== 'string' ||
        !profile.token ||
        /\s/.test(profile.token) ||
        (profile.agentId != null && !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(profile.agentId))
      )
        throw Error();
      return { userId: profile.writerUserId, token: profile.token, agentId: profile.agentId };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Private operator delivery profile unavailable.');
    return null;
  }
}

async function githubToken() {
  const gh = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh'].find(existsSync);
  if (!gh) throw refused('Install and sign into GitHub CLI to post a comment.');
  const { stdout } = await exec(gh, ['auth', 'token', '--hostname', 'github.com'], {
    env: { HOME: homedir(), PATH: '/usr/bin:/bin', GH_PROMPT_DISABLED: '1' },
    timeout: 10000,
    maxBuffer: 16384,
  });
  const token = stdout.trim();
  if (!token || /\s/.test(token)) throw refused('GitHub CLI sign-in required.');
  return token;
}

async function defaultClaim(config, id) {
  const scope = createHash('sha256')
    .update(JSON.stringify(scopeKeys.map((key) => config[key])))
    .digest('hex');
  const directory = join(storage(), 'delivery-attempts', scope);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // An exclusive marker survives disconnects, restarts and two competing hosts.
  const file = await open(join(directory, id), 'wx', 0o600);
  await file.close();
}

export function createDraftDispatcher(
  source,
  config,
  { fetch: transport = fetch, token = githubToken, claim = defaultClaim } = {},
) {
  return async (intent) => {
    let deliver;
    const { mode, item, text, requestId } = intent;
    try {
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId))
        throw refused('Invalid draft confirmation.');
      const prepared = await source.prepareDraft(intent);
      deliver = prepared.deliver;
      if (mode === 'comment') {
        const match = /^https:\/\/github\.com\/([a-z\d-]+)\/([a-z\d._-]+)\/pull\/([1-9]\d*)$/i.exec(
          prepared.url,
        );
        if (!match || prepared.url !== item.primaryUrl) throw refused('Invalid GitHub PR destination.');
        const [, owner, repo, number] = match;
        const base = `https://api.github.com/repos/${owner}/${repo}`;
        const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${await token()}` };
        const options = { headers, redirect: 'error', credentials: 'omit', cache: 'no-store' };
        const checked = await transport(`${base}/pulls/${number}`, {
          ...options,
          signal: AbortSignal.timeout(10000),
        });
        if (!checked.ok) throw refused('GitHub could not verify the PR.');
        const pr = await checked.json();
        if (pr.html_url !== prepared.url || String(pr.number) !== number || pr.state !== 'open')
          throw refused('The GitHub PR changed or closed.');
        deliver = async () => {
          const response = await transport(`${base}/issues/${number}/comments`, {
            ...options,
            headers: { ...headers, 'Content-Type': 'application/json' },
            method: 'POST',
            body: JSON.stringify({ body: text }),
            signal: AbortSignal.timeout(10000),
          });
          if (response.status !== 201) {
            await response.body?.cancel().catch(() => {});
            if ([401, 403, 404, 410, 422].includes(response.status))
              throw refused('GitHub declined the comment.');
            throw Error('GitHub did not confirm delivery.');
          }
          const result = await response.json();
          if (
            !Number.isSafeInteger(result.id) ||
            result.id <= 0 ||
            result.body !== text ||
            result.html_url !== `${prepared.url}#issuecomment-${result.id}`
          )
            throw Error('GitHub receipt mismatch.');
          return { receiptId: String(result.id) };
        };
      }
      if (typeof deliver !== 'function') throw refused('Draft delivery unavailable.');
    } catch (error) {
      if (error.code === 'DRAFT_NOT_SENT') throw error;
      throw refused('Could not verify the destination and its authorized account.');
    }
    try {
      await claim(config, requestId);
    } catch (error) {
      if (error.code === 'EEXIST') throw Error('This delivery was already attempted.');
      throw refused('Could not reserve this delivery.');
    }
    return deliver();
  };
}
