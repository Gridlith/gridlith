// SPDX-License-Identifier: Apache-2.0
import { createServer } from 'node:http';
import { sendAsset } from './assets.mjs';

const server = createServer((req, res) => void sendAsset(req, res));
server.listen(Number(process.argv[2] ?? 4173), '127.0.0.1', () =>
  console.log(`Gridlith demo at http://127.0.0.1:${server.address().port}`),
);
