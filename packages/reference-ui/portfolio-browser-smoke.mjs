// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { portfolioSources, startPortfolioView } from './portfolio-serve.mjs';
import { portfolioFixture } from './test/portfolio-fixture.mjs';

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright'
);
const fixture = await portfolioFixture();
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
  console.log(
    'Chromium passed mixed coverage, keyboard switching, conflicting IDs, scoped failure and recovery against synthetic sources.',
  );
} finally {
  await browser?.close();
  await view?.close();
  await fixture.close();
}
