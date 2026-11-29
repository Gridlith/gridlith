// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const files = new Map(
  Object.entries({
    '/': 'index.html',
    '/app.mjs': 'app.mjs',
    '/fixture.mjs': 'fixture.mjs',
    '/style.css': 'style.css',
    '/core/index.js': '../core/dist/index.js',
    '/core/domain.js': '../core/dist/domain.js',
    '/core/reducer.js': '../core/dist/reducer.js',
    '/core/projection.js': '../core/dist/projection.js',
  }),
);
const server = createServer(async (request, response) => {
  const file = files.get(request.url);
  if (!file || request.method !== 'GET') {
    response.writeHead(404).end();
    return;
  }
  try {
    const content = await readFile(new URL(file, import.meta.url));
    const type = file.endsWith('.html')
      ? 'text/html'
      : file.endsWith('.css')
        ? 'text/css'
        : 'text/javascript';
    response
      .writeHead(200, {
        'Content-Type': `${type}; charset=utf-8`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      })
      .end(content);
  } catch {
    response.writeHead(500).end('Build the core package before starting the demo.');
  }
});
server.listen(Number(process.argv[2] ?? 4173), '127.0.0.1', () =>
  console.log(`Gridlith demo at http://127.0.0.1:${server.address().port}`),
);
