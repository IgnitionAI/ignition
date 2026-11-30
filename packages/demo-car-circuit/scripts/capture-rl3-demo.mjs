/**
 * Playwright captures and DOM checks of the RL 3 page (training circuit vs unseen circuit).
^ * Usage: [CHROMIUM_PATH=/path/to/chrome] RL3_URL=http://127.0.0.1:4175/generalisation.html node scripts/capture-rl3-demo.mjs <outDir>
 * Optional RL3_ERROR_CASES='[{"name":"missing","manifest":"/rl3-test/missing/manifest.json"}]'
 * Writes PNG captures and checks.json into <outDir> (default .scratch/rl3-captures).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const output = process.argv[2] || join(here, '../../../.scratch/rl3-captures');
mkdirSync(output, { recursive: true });
const url = process.env.RL3_URL || 'http://127.0.0.1:4175/generalisation.html';
const errorCases = JSON.parse(process.env.RL3_ERROR_CASES || '[]');
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const report = { url, views: [], errorCases: [], pageErrors: [], consoleErrors: [] };

async function measure(page) {
  return page.evaluate(() => {
    const css = (el, prop) => (el ? getComputedStyle(el)[prop] : null);
    const rect = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    };
    const buttons = [...document.querySelectorAll('button')].map((b) => b.getBoundingClientRect().height);
    const trajectories = [...document.querySelectorAll('[data-testid^="rl3-traj-"]')].map((p) => ({
      id: p.getAttribute('data-testid'), stroke: p.getAttribute('stroke'), opacity: p.getAttribute('stroke-opacity'),
      dash: p.getAttribute('stroke-dasharray'), width: p.getAttribute('stroke-width'),
    }));
    return {
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bg: css(document.querySelector('[data-testid="rl3-page"]'), 'backgroundColor'),
      h1: css(document.querySelector('h1'), 'fontSize'),
      minButtonHeight: buttons.length ? Math.min(...buttons) : null,
      svg: { training: rect('[data-testid="rl3-svg-training"]'), test: rect('[data-testid="rl3-svg-test"]') },
      viewBoxes: [...document.querySelectorAll('svg[data-testid^="rl3-svg-"]')].map((s) => s.getAttribute('viewBox')),
      trajectories,
      ends: [...document.querySelectorAll('[data-testid^="rl3-end-"]')].map((e) => e.getAttribute('data-end')),
      cells: document.querySelectorAll('[data-testid^="rl3-cell-"]').length,
      hasTable: !!document.querySelector('[data-testid="rl3-table"] table'),
      cards: document.querySelectorAll('[data-testid^="rl3-card-"]').length,
      status: ['training', 'test'].map((c) => document.querySelector(`[data-testid="rl3-status-${c}"]`)?.innerText ?? null),
      reading: document.querySelector('[data-testid="rl3-reading"]')?.innerText ?? null,
      alerts: [...document.querySelectorAll('[role="alert"]')].map((a) => a.getAttribute('data-testid')),
      rawKeysVisible: /\brl3\.[a-z]/.test(document.body.innerText),
      forbidden: /généralise|generali[sz]es/i.test(document.body.innerText),
    };
  });
}

async function open(name, width, lang, target) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.on('pageerror', (e) => report.pageErrors.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') report.consoleErrors.push(`${name}: ${m.text()}`); });
  await page.addInitScript((l) => localStorage.setItem('lang', l), lang);
  await page.goto(target, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="rl3-matrix"], [role="alert"]', { timeout: 60000 });
  await page.waitForTimeout(500);
  return page;
}

for (const [width, tag] of [[1280, 'desktop1280'], [390, 'mobile390']]) {
  for (const lang of ['fr', 'en']) {
    const name = `${tag}-${lang}`;
    const page = await open(name, width, lang, url);
    const before = await measure(page);
    await page.screenshot({ path: join(output, `rl3-${name}.png`), fullPage: true });
    // Lockstep play: both cars advance on the same step index until the longer episode ends.
    let afterPlay = null;
    const play = page.locator('[data-testid="rl3-play"]');
    if (await play.count() && await play.isEnabled()) {
      await play.click();
      await page.waitForTimeout(400);
      const mid = await measure(page);
      await page.screenshot({ path: join(output, `rl3-${name}-playing.png`), fullPage: false });
      await page.waitForFunction(() => !document.querySelector('[data-testid^="rl3-car-"]'), null, { timeout: 30000 });
      afterPlay = { mid: mid.status, end: (await measure(page)).status };
    }
    report.views.push({ name, ...before, afterPlay });
    await page.close();
  }
}

for (const c of errorCases) {
  const page = await open(c.name, 1280, 'fr', `${url}?manifest=${encodeURIComponent(c.manifest)}`);
  await page.screenshot({ path: join(output, `rl3-error-${c.name}.png`), fullPage: true });
  const m = await measure(page);
  report.errorCases.push({ name: c.name, alerts: m.alerts, cells: m.cells, hasSvg: !!m.svg.training, alertText: await page.locator('[role="alert"]').allInnerTexts() });
  await page.close();
}

await browser.close();
writeFileSync(join(output, 'checks.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({
  output,
  views: report.views.map((v) => ({ name: v.name, scrollWidth: v.scrollWidth, innerWidth: v.innerWidth, minButtonHeight: v.minButtonHeight, svg: v.svg, viewBoxes: v.viewBoxes, cells: v.cells, hasTable: v.hasTable, cards: v.cards, rawKeysVisible: v.rawKeysVisible, forbidden: v.forbidden, afterPlay: v.afterPlay })),
  errorCases: report.errorCases.map((c) => ({ name: c.name, alerts: c.alerts, cells: c.cells, hasSvg: c.hasSvg })),
  pageErrors: report.pageErrors,
  consoleErrors: report.consoleErrors,
}, null, 2));
