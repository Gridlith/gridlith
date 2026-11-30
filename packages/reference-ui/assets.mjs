// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';

const files = new Map(
  Object.entries({
    '/favicon.ico': 'brand/favicon.ico',
    '/app.mjs': 'app.mjs',
    '/fixture.mjs': 'fixture.mjs',
    '/live-view.mjs': 'live-view.mjs',
    '/portfolio.mjs': 'portfolio.mjs',
    '/style.css': 'style.css',
    '/core/index.js': '../core/dist/index.js',
    '/core/domain.js': '../core/dist/domain.js',
    '/core/reducer.js': '../core/dist/reducer.js',
    '/core/projection.js': '../core/dist/projection.js',
  }),
);
export async function sendAsset(req, res, live = false) {
  const root = live || '/';
  const file =
    req.url === root ? (root === '/portfolio' ? 'portfolio.html' : 'index.html') : files.get(req.url);
  if (
    !file ||
    req.method !== 'GET' ||
    (live && file === 'fixture.mjs') ||
    (root !== '/portfolio' && file === 'portfolio.mjs') ||
    (!live && file === 'live-view.mjs')
  )
    return res.writeHead(404).end();
  try {
    const content = await readFile(new URL(file, import.meta.url));
    const type = file.endsWith('.html')
      ? 'text/html'
      : file.endsWith('.css')
        ? 'text/css'
        : 'text/javascript';
    return res
      .writeHead(200, {
        'Content-Type': file.endsWith('.ico') ? 'image/x-icon' : `${type}; charset=utf-8`,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src ${live ? "'self'" : "'none'"}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      })
      .end(content);
  } catch {
    return res.writeHead(500).end('Build the workspace packages before starting the view.');
  }
}
