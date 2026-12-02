// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const fingerprint = /^[a-f0-9]{64}$/;

export function openViewedItems(config, home = homedir()) {
  const scope = [new URL(config.origin).origin, config.companyId, config.projectId, config.userId];
  const bucket = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
  const directory = join(home, 'Library', 'Application Support', 'Gridlith', 'viewed', bucket);
  const viewed = new Set();
  try {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isFile() && fingerprint.test(entry.name)) viewed.add(entry.name);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Could not load viewed items for this project.');
  }
  return {
    viewed,
    onAttentionCleared(key) {
      if (!fingerprint.test(key)) return;
      try {
        unlinkSync(join(directory, key));
      } catch (error) {
        if (error.code !== 'ENOENT') console.error('Could not clear viewed state for the next session.');
      }
    },
    onViewed(key) {
      if (!fingerprint.test(key)) return;
      try {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        // One empty marker per revision keeps concurrent sessions from overwriting one another.
        writeFileSync(join(directory, key), '', { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code !== 'EEXIST') console.error('Could not save viewed state for the next session.');
      }
    },
  };
}
