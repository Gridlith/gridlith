// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const sha = /^[\da-f]{40}$/;
const noreply = /^(?:\d+\+)?[a-z\d](?:[a-z\d-]*[a-z\d])?@users\.noreply\.github\.com$/i;

class ReviewError extends Error {}

function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function commitRange(base, head) {
  if (!sha.test(base) || !sha.test(head)) throw new ReviewError('Expected two complete Git commit IDs.');
  const revision = /^0+$/.test(base) ? head : `${base}..${head}`;
  return git('rev-list', '--reverse', revision, '--').trim().split('\n').filter(Boolean);
}

export function checkCommits(commits) {
  for (const id of commits) {
    const metadata = git(
      'show',
      '-s',
      '--format=%an%x00%ae%x00%cn%x00%ce%x00%P%x00%(trailers:key=Signed-off-by,valueonly)',
      id,
    );
    const [author, email, committerName, committer, parents, trailers] = metadata.split('\0');
    // GitHub uses its own noreply committer on web-created squash commits.
    // Signature verification is independent of this identity and DCO check.
    if (!noreply.test(email) || !(noreply.test(committer) || committer === 'noreply@github.com')) {
      throw new ReviewError(`Commit ${id}: expected GitHub noreply author and committer addresses.`);
    }
    const signoffs = trailers.trimEnd().split('\n');
    // A web squash takes the author name from the GitHub profile, which can
    // differ from the name in the squashed commits' trailers. Only for a signed,
    // single-parent commit by GitHub's own committer identity, accept a trailer
    // with the author's noreply address. The address must still be the author's.
    const squashSignoff =
      committerName === 'GitHub' &&
      committer === 'noreply@github.com' &&
      parents.trim().split(' ').length === 1 &&
      /^gpgsig /m.test(git('cat-file', 'commit', id).split('\n\n')[0]) &&
      signoffs.some((line) => line.endsWith(` <${email}>`));
    if (!signoffs.includes(`${author} <${email}>`) && !squashSignoff) {
      throw new ReviewError(`Commit ${id}: expected a DCO trailer matching the author.`);
    }
  }
}

function patterns(text) {
  const terms = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  if (terms.length === 0) throw new ReviewError('Private terms unavailable. Owner review required.');
  return terms.map((term) => {
    const literal = term
      .split(/\s+/u)
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('\\s+');
    return new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${literal}(?![\\p{L}\\p{N}\\p{M}])`, 'iu');
  });
}

export function scanPrivate(commits, text, pr) {
  const terms = patterns(text);
  function scan(value, location) {
    if (typeof value !== 'string') throw new ReviewError('Review metadata is incomplete.');
    for (const term of terms) {
      const match = term.exec(value);
      if (match) {
        const line = value.slice(0, match.index).split('\n').length;
        throw new ReviewError(`Private-content match at ${location}, line ${line}.`);
      }
    }
  }
  scan(pr.title, 'PR title');
  scan(pr.body ?? '', 'PR body');
  scan(pr.base.ref, 'base branch');
  scan(pr.head.ref, 'head branch');
  // Inspect every introduced commit, including content subsequently removed.
  // Report object IDs and tree positions: even a path can contain a private term.
  const scannedBlobs = new Set();
  for (const id of commits) {
    scan(git('show', '-s', '--format=%an%n%ae%n%cn%n%ce%n%B', id), `commit ${id}`);
    const entries = git('ls-tree', '-rz', '--full-tree', id).split('\0').filter(Boolean);
    for (const [index, entry] of entries.entries()) {
      const separator = entry.indexOf('\t');
      const [, type, objectId] = entry.slice(0, separator).split(' ');
      scan(entry.slice(separator + 1), `commit ${id} tree entry ${index + 1}`);
      if (type === 'blob' && !scannedBlobs.has(objectId)) {
        scan(git('cat-file', 'blob', objectId), `blob ${objectId}`);
        scannedBlobs.add(objectId);
      }
    }
  }
}

function run([mode, base, head, eventPath]) {
  const commits = commitRange(base, head);
  if (mode === 'commits') {
    checkCommits(commits);
  } else if (mode === 'private') {
    const file = process.env.GRIDLITH_DENYLIST_FILE;
    const terms = process.env.GRIDLITH_DENYLIST || (file ? readFileSync(file, 'utf8') : '');
    const event = JSON.parse(readFileSync(eventPath, 'utf8'));
    const pr = event.pull_request ?? event;
    if (pr.base?.sha !== base || pr.head?.sha !== head)
      throw new ReviewError('PR metadata does not match the commit range.');
    scanPrivate(commits, terms, pr);
  } else {
    throw new ReviewError('Expected commits BASE HEAD or private BASE HEAD PR_JSON.');
  }
  console.log(`Passed ${mode} review for ${commits.length} commit(s).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    // Git, filesystem and JSON errors can include private input.
    console.error(
      error instanceof ReviewError
        ? error.message
        : 'Review incomplete. Check inputs and object availability.',
    );
    process.exitCode = 1;
  }
}
