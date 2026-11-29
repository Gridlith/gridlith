// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { pathToFileURL } from 'node:url';
import { startPaperclipView } from './paperclip-serve.mjs';

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright'
);
const credential = 'synthetic-source-reader',
  label = 'Fictional source task',
  projectName = 'Fictional source track';
let status = 200,
  calls = 0,
  serverOffset = 0,
  forged = null;
const companyId = 'company',
  projectId = 'project';
const upstream = createServer((req, res) => {
  calls++;
  res.setHeader('Content-Type', 'application/json');
  if (req.headers.authorization !== `Bearer ${credential}` || req.method !== 'GET') {
    res.writeHead(401).end('{}');
    return;
  }
  if (status !== 200) {
    res.writeHead(status).end(JSON.stringify({ privateDiagnostic: 'private-fixture-detail' }));
    return;
  }
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  let value;
  if (pathname === '/api/health') value = { status: 'ok', serverVersion: '0.3.1' };
  if (pathname.endsWith('/projects'))
    value = [
      {
        id: projectId,
        companyId,
        name: projectName,
        status: 'in_progress',
        archivedAt: null,
        env: { hidden: 'private-fixture-detail' },
      },
    ];
  if (pathname.endsWith('/issues'))
    value = [
      {
        id: 'issue',
        companyId,
        projectId,
        title: label,
        status: 'in_progress',
        sourceUrl: 'https://example.invalid/wrong',
      },
    ];
  if (pathname.endsWith('/heartbeat-runs')) value = [];
  if (pathname.endsWith('/attention'))
    value = { companyId, items: [], nextCursor: null, generatedAt: new Date().toISOString() };
  if (value === undefined) {
    res.writeHead(404).end('{}');
    return;
  }
  res.end(JSON.stringify(value));
});
upstream.listen(0, '127.0.0.1');
await once(upstream, 'listening');
const sourceOrigin = `http://127.0.0.1:${upstream.address().port}`;
let browser, view;
try {
  view = await startPaperclipView(
    {
      origin: sourceOrigin,
      allowedOrigins: [sourceOrigin],
      companyId,
      companyPrefix: 'TST',
      companyName: 'Sample company',
      workspaceId: 'studio',
      projects: [
        {
          projectId,
          workstreamId: 'stream',
          workstreamName: 'Fictional stream',
          ownerId: 'owner',
          goal: 'Observe work',
        },
      ],
      token: () => credential,
    },
    { now: () => Date.now() + serverOffset },
  );
  const pairing = view.issuePairingUrl(),
    origin = view.origin;
  const pairPath = '/session/pair',
    snapshotPath = '/session/snapshot';
  async function probe(path, headers) {
    return new Promise((resolve, reject) => {
      const req = request(origin + path, { method: 'POST', headers }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.once('error', reject);
      req.end();
    });
  }
  const pairHeaders = {
    Origin: origin,
    'Sec-Fetch-Site': 'same-origin',
    Authorization: `Bearer ${new URL(pairing).hash.slice(1)}`,
  };
  assert.equal(await probe(pairPath, { ...pairHeaders, Host: 'example.invalid' }), 403);
  assert.equal(await probe(pairPath, { ...pairHeaders, Origin: 'https://example.invalid' }), 403);
  assert.equal(await probe(pairPath, { ...pairHeaders, 'Sec-Fetch-Site': 'cross-site' }), 403);
  assert.equal(await probe(snapshotPath, { Origin: origin, 'Sec-Fetch-Site': 'same-origin' }), 401);
  assert.equal(await probe('/api/companies/company/projects', pairHeaders), 404);
  assert.equal(calls, 0);
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true });
  const context = await browser.newContext(),
    page = await context.newPage();
  context.setDefaultTimeout(8000);
  const errors = [],
    responseChecks = [];
  let browserLeaks = false,
    payloadsChecked = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (new URL(r.url()).pathname === '/session/snapshot')
      responseChecks.push(
        r.text().then(
          (text) => {
            payloadsChecked++;
            if (text.includes(credential) || text.includes('private-fixture-detail')) browserLeaks = true;
          },
          () => {},
        ),
      );
  });
  await context.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin) {
      browserLeaks = true;
      return route.abort();
    }
    if (JSON.stringify(req.headers()).includes(credential)) browserLeaks = true;
    if (forged && url.pathname === '/session/snapshot') {
      const response = await route.fetch({
        headers: { ...(await req.allHeaders()), 'sec-fetch-site': 'same-origin' },
      });
      const data = await response.json();
      if (
        JSON.stringify(data).includes(credential) ||
        JSON.stringify(data).includes('private-fixture-detail')
      )
        browserLeaks = true;
      if (forged && data.snapshot) {
        const task = data.snapshot.entities.find((i) => i.type === 'task');
        task.sourceUrl = forged;
      }
      return route.fulfill({ response, json: data });
    }
    return route.continue();
  });
  await page.clock.install();
  await page.goto(pairing);
  await page.getByRole('button', { name: new RegExp(label) }).waitFor();
  assert.equal(new URL(page.url()).hash, '');
  assert.equal(await page.getByText('Studio workspace').count(), 0);
  await page.locator('.clip').click();
  assert.equal(await page.locator('#inspector a').getAttribute('href'), `${sourceOrigin}/TST/issues/issue`);
  assert.equal(await page.locator('#inspector details').count(), 0);
  assert.equal(await probe(pairPath, pairHeaders), 401);
  const unpaired = await context.newPage();
  await unpaired.goto(`${origin}/paperclip`);
  await unpaired.getByText('Open a new pairing link from the local operator.').waitFor();
  assert.equal(await unpaired.locator('.clip').count(), 0);
  await unpaired.close();
  await page.bringToFront();
  assert.deepEqual(await context.cookies(), []);
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  async function refresh(readStatus) {
    status = readStatus;
    const read = page.waitForResponse((r) => new URL(r.url()).pathname === snapshotPath);
    await page.getByRole('button', { name: 'Refresh Paperclip' }).click();
    await read;
  }
  for (const location of ['https://example.invalid/foreign', `${sourceOrigin}/redirect/elsewhere`]) {
    forged = location;
    await refresh(200);
    await page.locator('.clip').click();
    assert.equal(await page.locator('#inspector a').count(), 0);
  }
  forged = null;
  for (const code of [403, 503]) {
    await refresh(code);
    await page.getByText('Paperclip unavailable. Refresh to check access.').waitFor();
    assert.equal(await page.locator('.clip').count(), 0);
    assert.doesNotMatch(await page.locator('body').textContent(), /Fictional|private-fixture-detail/);
    assert.equal(await page.locator('#inspector a').count(), 0);
    assert.equal(await page.locator('#focus option').count(), 1);
    await refresh(200);
    await page.getByRole('button', { name: new RegExp(label) }).waitFor();
  }
  serverOffset = 16 * 60000;
  await refresh(200);
  await page.getByText('Browser session expired. Open a new pairing link.').waitFor();
  assert.doesNotMatch(await page.locator('body').textContent(), /Fictional/);
  serverOffset = 0;
  await page.goto('about:blank');
  await page.goto(view.issuePairingUrl());
  await page.getByRole('button', { name: new RegExp(label) }).waitFor();
  // Advance already-installed browser timers while the source is offline.
  status = 503;
  await page.clock.fastForward(16000);
  await page.locator('.clip').waitFor({ state: 'detached' });
  assert.doesNotMatch(await page.locator('body').textContent(), /Fictional/);
  await Promise.all(responseChecks);
  assert.ok(payloadsChecked > 0);
  assert.equal(browserLeaks, false);
  assert.deepEqual(errors, []);
  console.log(
    'Paperclip browser checks passed:',
    browser.version(),
    'pairing, isolated tabs, scoped links, access loss, freshness expiry, reconnect and session expiry.',
  );
} finally {
  await browser?.close();
  await view?.close();
  upstream.closeAllConnections();
  await new Promise((resolve) => upstream.close(resolve));
}
