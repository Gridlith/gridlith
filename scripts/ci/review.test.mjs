// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./review.mjs', import.meta.url));
const email = '123+sample@users.noreply.github.com';
const zero = '0'.repeat(40);

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'review-case-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Sample Author',
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: 'Sample Author',
    GIT_COMMITTER_EMAIL: email,
    GRIDLITH_DENYLIST: '',
    GRIDLITH_DENYLIST_FILE: '',
  };
  function git(args, overrides = {}) {
    return execFileSync('git', args, { cwd, env: { ...env, ...overrides }, encoding: 'utf8' }).trim();
  }
  git(['init', '--quiet']);
  function commit(message, content, overrides = {}) {
    writeFileSync(join(cwd, 'sample.txt'), content);
    git(['add', 'sample.txt']);
    git(['commit', '-qm', message], overrides);
    return git(['rev-parse', 'HEAD']);
  }
  // Adds a placeholder signature header: the review checks for one, while
  // GitHub's branch rules verify the signature itself.
  function signedCommit(message, content, overrides = {}) {
    const id = commit(message, content, overrides);
    const raw = git(['cat-file', 'commit', id]);
    const split = raw.indexOf('\n\n');
    const signature = 'gpgsig -----BEGIN PGP SIGNATURE-----\n \n placeholder\n -----END PGP SIGNATURE-----';
    const header = `${raw.slice(0, split)}\n${signature}`;
    writeFileSync(join(cwd, 'signed.commit'), `${header}${raw.slice(split)}\n`);
    const signed = git(['hash-object', '-t', 'commit', '-w', 'signed.commit']);
    git(['reset', '-q', '--soft', signed]);
    return signed;
  }
  function run(args, overrides = {}) {
    return spawnSync(process.execPath, [script, ...args], {
      cwd,
      env: { ...env, ...overrides },
      encoding: 'utf8',
    });
  }
  function review(base, head, terms, fields = {}) {
    const pr = {
      base: { sha: base, ref: 'main' },
      head: { sha: head, ref: 'feature' },
      title: 'Proposal',
      body: '',
      ...fields,
    };
    writeFileSync(join(cwd, 'event.json'), JSON.stringify({ pull_request: pr }));
    return run(['private', base, head, 'event.json'], { GRIDLITH_DENYLIST: terms });
  }
  return { commit, signedCommit, run, review };
}

const signedOff = `Sample change\n\nSigned-off-by: Sample Author <${email}>`;

test('DCO checks the root, the proposed range and matching trailers', (t) => {
  const { commit, run } = fixture(t);
  const first = commit(signedOff, 'one');
  assert.equal(run(['commits', zero, first]).status, 0);
  const second = commit('Second change without a trailer', 'two');
  assert.equal(run(['commits', first, second]).status, 1);
  const third = commit(signedOff, 'three', { GIT_COMMITTER_EMAIL: 'noreply@github.com' });
  assert.equal(run(['commits', second, third]).status, 0);
  assert.equal(run(['commits', zero, third]).status, 1);
  const fourth = commit(signedOff, 'four', { GIT_AUTHOR_EMAIL: 'name@example.invalid' });
  assert.equal(run(['commits', third, fourth]).status, 1);
  const fifth = commit(
    `Signed-off-by: Sample Author <${email}>\n\nRegular prose after a fake trailer.`,
    'five',
  );
  assert.equal(run(['commits', fourth, fifth]).status, 1);
});

test('DCO requires the author name on a signed GitHub root commit', (t) => {
  const { signedCommit, run } = fixture(t);
  const root = signedCommit(signedOff, 'first file', {
    GIT_AUTHOR_NAME: 'Profile Name',
    GIT_COMMITTER_NAME: 'GitHub',
    GIT_COMMITTER_EMAIL: 'noreply@github.com',
  });
  const result = run(['commits', zero, root]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /expected a DCO trailer matching the author/);
});

test('DCO accepts a GitHub squash whose profile name differs from the trailer', (t) => {
  const { commit, signedCommit, run } = fixture(t);
  const first = commit(signedOff, 'one');
  const profile = {
    GIT_AUTHOR_NAME: 'Profile Name',
    GIT_COMMITTER_NAME: 'GitHub',
    GIT_COMMITTER_EMAIL: 'noreply@github.com',
  };
  const squash = signedCommit(signedOff, 'two', profile);
  assert.equal(run(['commits', first, squash]).status, 0);
  const unsignedSquash = commit(signedOff, 'two-unsigned', profile);
  assert.equal(run(['commits', squash, unsignedSquash]).status, 1);
  const otherCommitter = signedCommit(signedOff, 'two-other', { ...profile, GIT_COMMITTER_NAME: 'Someone' });
  assert.equal(run(['commits', squash, otherCommitter]).status, 1);
  const local = commit(signedOff, 'three', { GIT_AUTHOR_NAME: 'Profile Name' });
  assert.equal(run(['commits', squash, local]).status, 1);
  const otherEmail = signedCommit(
    'Squash\n\nSigned-off-by: Sample Author <456+other@users.noreply.github.com>',
    'four',
    profile,
  );
  assert.equal(run(['commits', local, otherEmail]).status, 1);
  const unsigned = signedCommit('Squash without a trailer', 'five', profile);
  assert.equal(run(['commits', otherEmail, unsigned]).status, 1);
});

test('private scan fails closed and never prints a matched phrase', (t) => {
  const { commit, review } = fixture(t);
  const first = commit(signedOff, 'safe synthetic fixture');
  assert.equal(review(zero, first, '# empty list').status, 1);
  assert.equal(review(zero, first, 'glint+fern').status, 0);
  const result = review(zero, first, 'glint+fern', { body: 'line one\nGLINT+FERN' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PR body, line 2/);
  assert.doesNotMatch(result.stderr + result.stdout, /glint\+fern/i);
  assert.equal(review(zero, first, 'glint+fern', { body: 'glint+fernery' }).status, 0);
  assert.equal(review(zero, first, 'glint+fern', { head: { sha: first, ref: 'glint+fern' } }).status, 1);
  assert.equal(review(zero, first, 'glint+fern', { head: { sha: zero, ref: 'feature' } }).status, 1);
  const second = commit(signedOff, 'glint+fern\n  field');
  const third = commit(signedOff, 'clean final version');
  const deleted = review(first, third, 'Glint+Fern field');
  assert.equal(deleted.status, 1);
  assert.match(deleted.stderr, /blob [a-f0-9]{40}, line 1/);
  assert.equal(review(second, third, 'Glint+Fern field').status, 0);
});
