// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { portfolioSources, startPortfolioView } from './portfolio-serve.mjs';
import { portfolioFixture } from './test/portfolio-fixture.mjs';

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright'
);
const fixture = await portfolioFixture();
async function checkSuspendedInput(browser, view, fixture, action) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const start = Date.now();
  const expires = start + 1000;
  let westReads = 0;
  try {
    await page.clock.install({ time: start - 1000 });
    await page.clock.pauseAt(start);
    await page.route('**/session/source/*', async (route) => {
      const id = new URL(route.request().url()).pathname.split('/').at(-1);
      if (id === 'west') westReads++;
      const response = await route.fetch({
        headers: { ...(await route.request().allHeaders()), 'sec-fetch-site': 'same-origin' },
      });
      if (!response.ok()) return route.fulfill({ response });
      const data = await response.json();
      if (data.snapshot) data.snapshot.observedAt = start;
      data.validUntil = id === 'east' ? expires : start + 15000;
      await route.fulfill({ response, json: data });
    });
    await page.goto(view.issuePairingUrl());
    const east = page.getByRole('region', { name: 'East tracker', includeHidden: true });
    const west = page.getByRole('region', { name: 'West tracker' });
    const filter = page.getByRole('combobox', { name: 'Provider' });
    const eastTrack = east.locator('summary').first();
    const westTrack = west.locator('summary').first();
    await eastTrack.waitFor();
    await westTrack.waitFor();
    // The source is still usable immediately before its deadline.
    await page.clock.setSystemTime(expires - 1);
    await eastTrack.focus();
    await page.keyboard.press('Enter');
    assert.equal(await east.locator('details[open]').count(), 1);
    if (action === 'filter') await filter.focus();
    if (action === 'reveal') await filter.selectOption('west');
    if (action === 'west') await westTrack.focus();
    if (action === 'refresh') await page.getByRole('button', { name: 'Refresh providers' }).focus();
    if (action === 'east') {
      await eastTrack.evaluate((el) => {
        el.addEventListener('keydown', () => {
          document.body.dataset.expiredAction = 'handled';
        });
      });
    }
    fixture.controls[0].status = 403;
    // Change wall-clock time without running expiry or retry callbacks.
    await page.clock.setSystemTime(expires);
    const denied = page.waitForResponse(
      (r) => r.url().endsWith('/session/source/east') && r.status() === 403,
    );
    if (action === 'reveal') await filter.selectOption('');
    else if (action === 'filter') await page.keyboard.press('w');
    else await page.keyboard.press('Enter');
    await denied;
    assert.equal(await east.locator('details').count(), 0);
    assert.equal(await page.locator('body').getAttribute('data-expired-action'), null);
    if (action === 'west') assert.equal(await west.locator('details[open]').count(), 1);
    if (action === 'filter') assert.equal(await filter.inputValue(), 'west');
    if (action === 'refresh') assert.equal(westReads, 2);
    if (action === 'reveal') assert.equal(await east.isVisible(), true);
    assert.match(await west.locator('li').first().textContent(), /West tracker task/);
  } finally {
    await page.close();
    fixture.controls[0].status = 200;
  }
}

let browser, view;
try {
  view = await startPortfolioView(portfolioSources(fixture.config, fixture.env));
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(7500);
  const requests = new Set();
  page.on('request', (req) => requests.add(new URL(req.url()).origin));
  await page.goto(view.issuePairingUrl());
  const east = page.getByRole('region', { name: 'East tracker' });
  const west = page.getByRole('region', { name: 'West tracker' });
  const desk = page.getByRole('region', { name: 'Workspace host' });
  const filter = page.getByRole('combobox', { name: 'Provider' });
  await desk.getByText('Workspace: Orchid workspace').waitFor();
  await desk.getByText(/task, run and closure data unavailable/).waitFor();
  assert.equal(await desk.locator('details').count(), 0);
  for (const section of [east, west]) {
    const summary = section.locator('summary').first();
    await summary.focus();
    await page.keyboard.press('Enter');
    await section.locator('li').first().waitFor();
  }
  assert.match(await east.locator('li').first().textContent(), /East tracker task.*recent runs: running/);
  assert.match(await west.locator('li').first().textContent(), /West tracker task/);
  await filter.focus();
  await page.keyboard.type('Workspace');
  assert.equal(await filter.inputValue(), 'desk');
  assert.equal(await east.isVisible(), false);
  await filter.selectOption('');
  assert.equal(await filter.inputValue(), '');
  fixture.controls[0].status = 403;
  fixture.controls[2].status = 503;
  await page.getByRole('button', { name: 'Refresh providers' }).click();
  await east.getByText(/unavailable/).waitFor();
  await desk.getByText(/unavailable\. Refresh/).waitFor();
  assert.equal(await east.locator('details').count(), 0);
  assert.ok(!(await page.locator('body').textContent()).includes('Orchid workspace'));
  assert.match(await west.locator('li').first().textContent(), /West tracker task/);
  fixture.controls[0].status = fixture.controls[2].status = 200;
  await page.getByRole('button', { name: 'Refresh providers' }).click();
  await east.locator('summary').first().waitFor();
  await desk.getByText('Workspace: Orchid workspace').waitFor();
  assert.equal(await page.evaluate(() => location.hash), '');
  assert.deepEqual([...requests], [view.origin]);
  await page.close();
  for (const action of ['east', 'west', 'filter', 'refresh', 'reveal']) {
    await checkSuspendedInput(browser, view, fixture, action);
  }
  console.log(
    'Chromium passed mixed coverage, keyboard switching, scoped expiry with suspended timers, failure and recovery against synthetic sources.',
  );
} finally {
  await browser?.close();
  await view?.close();
  await fixture.close();
}
