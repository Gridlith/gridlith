// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scope, snapshot } from './fixture.mjs';

// Playwright is supplied by the test environment and never loaded by the simulator.
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright'
);
const server = spawn(process.execPath, ['packages/reference-ui/serve.mjs', '0'], {
  cwd: fileURLToPath(new URL('../../', import.meta.url)),
});
let browser;
try {
  const [msg] = await Promise.race([
    once(server.stdout, 'data'),
    once(server, 'exit').then(() => {
      throw new Error('Demo server exited before startup');
    }),
  ]);
  const origin = msg.toString().trim().split(' ').at(-1);
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, reducedMotion: 'reduce' });
  const requests = [],
    errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const caseStudy = snapshot();
  const firstTask = caseStudy.entities.find((item) => item.type === 'task');
  firstTask.sourceUrl = `${origin}/#canonical-task`;
  caseStudy.entities.push({
    type: 'attention',
    id: 'project-review',
    projectId: firstTask.projectId,
    reason: 'review',
    ownerId: 'fixture-lead',
    blocking: true,
    resolved: false,
  });
  await page.context().route('**/*', async (route) => {
    requests.push(route.request().url());
    if (new URL(route.request().url()).origin !== origin) return route.abort();
    if (new URL(route.request().url()).pathname === '/fixture.mjs') {
      return route.fulfill({
        contentType: 'application/javascript',
        body: `export const scope=${JSON.stringify(scope)}; export function snapshot(){return ${JSON.stringify(caseStudy)};}`,
      });
    }
    return route.continue();
  });
  await page.goto(origin);
  await page.locator('.clip').first().waitFor();
  assert.equal(await page.locator('.clip').count(), 64);
  assert.equal(await page.locator('#summary').textContent(), '10 projects · 100 tasks');
  const first = page.locator('[data-x="0"][data-y="0"]');
  const popupPromise = page.context().waitForEvent('page');
  await first.dblclick();
  const popup = await popupPromise;
  await popup.waitForURL(`${origin}/#canonical-task`);
  await popup.close();
  await first.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#inspector h2').textContent(), 'Map inputs');
  await page.getByRole('button', { name: 'Next project bank' }).click();
  assert.equal(await page.locator('#bank').textContent(), 'Bank 2 / 2');
  await page.getByRole('button', { name: 'Next task page' }).click();
  assert.equal(await page.locator('.clip').count(), 4);
  await page.locator('.clip').last().dblclick();
  assert.equal(await page.locator('#inspector details').evaluate((d) => d.open), true);
  await page.click('#attention');
  assert.ok((await page.locator('.clip').count()) < 64);
  const projectRequest = page.locator('#track-head details').first();
  await projectRequest.locator('summary').click();
  assert.equal(await projectRequest.locator('li').textContent(), 'review · blocking · fixture-lead');
  await page.click('#portfolio');
  await page.click('[data-group="group-0"]');
  assert.equal(await page.locator('#track-head th').count(), 6);
  await page.selectOption('#focus', 'group-0-project-0');
  assert.equal(await page.locator('#track-head th').count(), 1);
  await page.click('#connection');
  assert.equal(await page.locator('#health').textContent(), 'Provider disconnected');
  await page.click('#connection');
  assert.equal(await page.locator('#health').textContent(), 'Provider fresh');
  await page.click('#portfolio');
  await page.click('[data-group="group-0"]');
  await page.locator('.clip').first().click();
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
  assert.deepEqual(errors, []);
  assert.ok(requests.every((url) => new URL(url).origin === origin));
  console.log(
    'Browser interaction passed:',
    browser.version(),
    requests.length,
    'local-only requests, 100 tasks, 64 visible pads, keyboard, bank, page, inspector, filter, group, focus, reconnect, reduced-motion context.',
  );
} finally {
  await browser?.close();
  server.kill();
}
