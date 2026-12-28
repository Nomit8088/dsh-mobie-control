import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const { chromium } = createRequire(new URL('../../../packages/bot-runtime/package.json', import.meta.url))('playwright-core');
const demo = new URL('../../../docs/app/personal-demo.html', import.meta.url);

test('UX01 offline demo fits narrow phones, breakpoints and desktop on both paths', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url() !== demo.href) errors.push(request.resourceType()); });
  await page.goto(demo.href);
  for (const width of [320, 366, 390, 670, 671, 1000, 1001, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    for (const mode of ['workbench', 'bot']) {
      await page.locator(`#${mode}`).click();
      assert.equal(await page.locator(`#${mode}`).getAttribute('aria-pressed'), 'true');
      for (let step = 0; step < 9; step++) {
        await page.locator(`#step-${step}`).click();
        assert.equal(await page.locator('#steps [aria-current=step]').getAttribute('id'), `step-${step}`);
        const issues = await page.evaluate(() => {
          const problems = [];
          if (document.documentElement.scrollWidth > innerWidth) problems.push('horizontal scroll');
          for (const el of document.querySelectorAll('.player,.controlRow,.caption,#steps,button')) {
            if (el.scrollWidth > el.clientWidth + 1) problems.push(el.id || el.className);
          }
          for (const id of ['host', 'phone']) {
            if (innerWidth <= 670) document.querySelector(id === 'host' ? '#showHost' : '#showPhone').click();
            const svg = document.getElementById(id);
            const rect = svg.getBoundingClientRect();
            const stage = document.getElementById('stage').getBoundingClientRect();
            if (!rect.width || !rect.height || rect.left < stage.left - 1 || rect.right > stage.right + 1
              || rect.top < stage.top - 1 || rect.bottom > stage.bottom + 1) problems.push(id);
          }
          return problems;
        });
        assert.deepEqual(issues, [], `${width} ${mode} ${step}: ${issues.join(', ')}`);
      }
    }
  }
  assert.deepEqual(errors, []);
});
