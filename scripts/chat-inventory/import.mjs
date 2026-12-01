// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inventorySnapshot, loadChatInventory } from '../../packages/reference-ui/review/chat-inventory.mjs';

const limit = 32 * 1024 * 1024;
const root = join(homedir(), 'Library', 'Application Support', 'Gridlith');
const scopeKeys = ['origin', 'companyId', 'projectId', 'userId'];

async function privateJson(path) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await fd.stat();
    if (!s.isFile() || s.uid !== process.getuid() || s.mode & 0o077 || s.size > limit)
      throw Error('Expected an owner-only regular input file.');
    return JSON.parse(await fd.readFile('utf8'));
  } finally {
    await fd.close();
  }
}

export async function publish(input, dir = root) {
  const directory = await lstat(dir);
  if (!directory.isDirectory() || directory.uid !== process.getuid() || directory.mode & 0o077)
    throw Error('Expected a private Gridlith directory.');
  const config = await privateJson(join(dir, 'portfolio.json'));
  const scope = Object.fromEntries(scopeKeys.map((k) => [k, config[k]]));
  if (
    input.version !== 1 ||
    !scopeKeys.every((k) => typeof scope[k] === 'string' && scope[k] === input.scope?.[k])
  )
    throw Error('Snapshot and registered portfolio must have the same scope.');
  const previous = await loadChatInventory(config, dir);
  if (previous && Date.parse(input.observedAt) < Date.parse(previous.observedAt))
    throw Error('Refusing an older observation.');
  const chats = input.chats.map(({ source, id, title, state, updatedAt, nativeProject, priority }) => ({
    source,
    id,
    title,
    state,
    updatedAt,
    ...(nativeProject && { nativeProject: { id: nativeProject.id, name: nativeProject.name } }),
    ...(priority && { priority }),
  }));
  const inventory = {
    version: 1,
    scope,
    observedAt: input.observedAt,
    chats,
    bindings: previous?.bindings ?? [],
  };
  if (input.syncThreadId && config.threads?.some((t) => t.threadId === input.syncThreadId))
    inventory.syncThreadId = input.syncThreadId;
  inventorySnapshot(inventory, [], []);
  const data = JSON.stringify(inventory);
  if (Buffer.byteLength(data) > limit) throw Error('Chat inventory is too large.');
  const temp = join(dir, `.inventory-${randomUUID()}`);
  const file = await open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, join(dir, 'chat-inventory.json'));
  } finally {
    await unlink(temp).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
  }
  return chats.length;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 3) throw Error('Pass an owner-only complete snapshot file.');
  console.log('Imported chat count:', await publish(await privateJson(process.argv[2])));
}
