// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { join } from 'node:path';

export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export function pilotCwd(home) {
  return join(home, 'Library', 'Application Support', 'Gridlith', 'claude-pilot');
}
export async function assertPilotDirectory(home) {
  const cwd = pilotCwd(home);
  const info = await lstat(cwd);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid() ||
    info.mode & 0o077 ||
    (await realpath(cwd)) !== cwd
  )
    throw Error('Private pilot workspace unavailable.');
}
export async function readTurn(home, sessionId) {
  if (!uuid.test(sessionId)) throw Error('Invalid enrollment.');
  await assertPilotDirectory(home);
  const cwd = pilotCwd(home);
  // Claude's Unix project catalog replaces punctuation in the absolute cwd.
  // Verify the exact cwd in transcript records as encoded paths can collide.
  const folder = join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  if ((await realpath(folder)) !== folder) throw Error('Pilot catalog unavailable.');
  const file = await open(
    join(folder, `${sessionId}.jsonl`),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o022)
      throw Error('Untrusted session metadata.');
    const length = Math.min(stat.size, 1024 * 1024);
    const buf = Buffer.alloc(length);
    const start = stat.size - length;
    const { bytesRead } = await file.read(buf, 0, length, start);
    const lines = buf.toString('utf8', 0, bytesRead).split('\n');
    if (start) lines.shift();
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim()) continue;
      const row = JSON.parse(lines[i]);
      if (!['user', 'assistant'].includes(row.type) || row.isSidechain !== false) continue;
      if (row.sessionId !== sessionId || row.cwd !== cwd || !uuid.test(row.uuid))
        throw Error('Session identity mismatch.');
      const content = row.message?.content;
      const text = Array.isArray(content)
        ? content
            .filter((block) => block?.type === 'text' && typeof block.text === 'string')
            .map((block) => block.text)
            .join('\n')
        : typeof content === 'string'
          ? content
          : '';
      return {
        id: row.uuid,
        timestamp: row.timestamp,
        idle: row.type === 'assistant' && row.message.stop_reason === 'end_turn',
        text: text.slice(0, 16000),
      };
    }
    throw Error('No verified pilot turn.');
  } finally {
    await file.close();
  }
}

export function startClaude(home, sessionId, text) {
  const executable = join(home, '.local', 'bin', 'claude');
  const args = [
    '--print',
    '--resume',
    sessionId,
    '--input-format',
    'text',
    '--output-format',
    'json',
    '--restricted',
    '--tools',
    '',
    '--disable-slash-commands',
    '--permission-mode',
    'dontAsk',
    '--permission-prompts',
    'none',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--setting-sources',
    '',
    '--settings',
    '{"disableAllHooks":true}',
    '--no-chrome',
  ];
  // Use the operator's existing CLI subscription. The board's environment
  // contains credentials for other providers and is never inherited.
  const env = {
    HOME: home,
    USER: userInfo().username, // Claude CLI looks up its subscription credentials for this macOS user.
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_ORG_MEMORY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  const child = spawn(executable, args, {
    cwd: pilotCwd(home),
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
    shell: false,
  });
  const result = new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    const fail = () => reject(Error('Claude delivery unverified.'));
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
    timer.unref();
    child.once('error', (err) => {
      clearTimeout(timer);
      if (!child.pid && ['ENOENT', 'EACCES'].includes(err.code))
        reject(Object.assign(Error('Claude executable unavailable.'), { code: 'DRAFT_NOT_SENT' }));
      else fail();
    });
    child.stdin.on('error', () => {
      child.kill('SIGKILL');
    });
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > 1024 * 1024) child.kill('SIGKILL');
      else chunks.push(chunk);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 || bytes > 1024 * 1024) return fail();
      try {
        const receipt = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (
          receipt.type === 'result' &&
          receipt.subtype === 'success' &&
          receipt.is_error === false &&
          receipt.session_id === sessionId
        )
          resolve(receipt.result);
        else fail();
      } catch {
        fail();
      }
    });
    child.stdin.end(text, 'utf8');
  });
  return { pid: child.pid, result };
}
