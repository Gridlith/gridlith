#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';
import { ProviderAccessDenied } from '@gridlith/provider-sdk';
import { createParadevProvider } from './dist/index.js';

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(
    'Usage: gridlith-paradev <registration.json>\nRead one registered local workspace. Set PARADEV_HOST_TOKEN on this host.',
  );
} else {
  try {
    if (args.length !== 1) throw new Error();
    const registration = JSON.parse(await readFile(args[0], 'utf8'));
    const keys = ['origin', 'workspaceId', 'projectId', 'paradevWorkspaceId', 'principalId'];
    if (
      !registration ||
      Object.keys(registration).length !== keys.length ||
      !keys.every((key) => typeof registration[key] === 'string')
    )
      throw new Error();
    const provider = createParadevProvider({ ...registration, token: () => process.env.PARADEV_HOST_TOKEN });
    console.log(JSON.stringify(await provider.readWorkspace(new AbortController().signal)));
  } catch (error) {
    console.error(
      error instanceof ProviderAccessDenied
        ? 'Paradev access denied.'
        : 'Paradev workspace unavailable. Check the registration and local host.',
    );
    process.exitCode = 1;
  }
}
