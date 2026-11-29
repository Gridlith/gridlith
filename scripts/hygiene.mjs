// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';

// Only public signatures belong here. Report paths and rule names, never matching text.
const fileRules = [
  ['private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  [
    'credential token',
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|npm_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16})\b/,
  ],
  ['credentials in URL', /https?:\/\/[^\s/@:]+:[^\s/@]+@/i],
  ['literal npm auth token', /:_authToken\s*=\s*[^\s$#;]/i],
  ['absolute home path', /(?:\/(?:Users|home)\/[\w.-]+\/|[A-Za-z]:\\Users\\[\w.-]+\\)/],
];
const sensitivePath = /(?:^|\/)(?:\.env(?:\..+)?|id_(?:rsa|ed25519)|[^/]+\.(?:p12|pfx|key))$/i;
const files = execFileSync('git', ['ls-files', '--cached', '-z'], {
  encoding: 'utf8',
  maxBuffer: 16 * 1024 * 1024,
})
  .split('\0')
  .filter(Boolean);
let findings = 0;
function report(path, rule) {
  findings++;
  console.error(`${JSON.stringify(path)} — ${rule}`);
}
for (const path of files) {
  if (sensitivePath.test(path) && !/(?:^|\/)\.env\.example$/.test(path)) {
    report(path, 'sensitive filename');
    continue;
  }
  if (!lstatSync(path).isFile()) {
    report(path, 'expected a regular file');
    continue;
  }
  const content = readFileSync(path, 'latin1');
  for (const [name, signature] of fileRules) {
    if (signature.test(content)) report(path, name);
  }
}
if (findings) process.exitCode = 1;
else console.log(`Scanned ${files.length} tracked files for credential signatures and machine-local paths.`);
