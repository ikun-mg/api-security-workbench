import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

// Presentation-only fixture. All API requests are intercepted; the report is the real public aggregate.
const deployed = process.argv.includes('--deployed');
const origin = deployed ? 'http://127.0.0.1:8080' : 'http://127.0.0.1:4175';
const output = resolve('docs/evidence/第69轮');
await mkdir(output, { recursive: true });
const expected = JSON.parse(await readFile('apps/web/public/experiments/latest.json', 'utf8'));
const project = { id: '11111111-1111-4111-8111-111111111111', name: '界面验证 · 非业务记录', slug: 'visual-only', status: 'ACTIVE' };
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [], externalRequests = [], checks = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (!req.url().startsWith(origin)) externalRequests.push(new URL(req.url()).origin); });
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const body = p.endsWith('/health/live') ? { status: 'ok' }
      : p.endsWith('/auth/login') ? { token: 'ui-fixture-not-a-server-session' }
      : p.endsWith('/auth/me') ? { system_role: 'NONE', mfa_enabled: true, memberships: [] }
      : p.endsWith('/projects') ? [project]
      : p.endsWith('/observability/overview') ? { counts: { calls: 0, execution_unknown: 0, denied_events: 0, automation_tasks: 0, manual_required: 0 }, channel: { status: 'ACTIVE' }, updated_at: '2026-10-18T00:00:00Z', data_scope: { authority: 'UI_FIXTURE_ONLY', upstream: 'NOT_CALLED', missing: [] } }
      : p.endsWith('/members') || p.endsWith('/policies') || p.endsWith('/tokens') ? []
      : { items: [] };
    return route.fulfill({ status: p.endsWith('/upstream') ? 404 : 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto(origin);
  if (!deployed) await page.screenshot({ path: resolve(output, '登录界面.png'), fullPage: true });
  await page.locator('input[type=email]').fill('visual@example.invalid');
  await page.locator('input[type=password]').fill('fixture-only-no-server-password');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByTestId('load-experiment').click();
  await page.locator('.chart-card svg').first().waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.chart-card svg').length === 2);
  const actual = await (await page.request.get(origin + '/experiments/latest.json')).json();
  assert.deepEqual(actual, expected);
  checks.push('served_report_equals_existing_public_aggregate');
  assert.equal(await page.locator('.chart-card svg path').count() > 20, true);
  assert.equal(await page.locator('#view-settings').isVisible(), false);
  assert.equal(await page.locator('#view-evidence').isVisible(), false);
  assert.equal(await page.getByTestId('result-tables').getAttribute('open'), null);
  checks.push('two_real_echarts_svgs_and_collapsed_secondary_content');
  await page.locator('.scenario-switch button').last().focus();
  await page.keyboard.press('Enter');
  const batch = expected.algorithms[0].by_scenario.find(row => row.id === 'legitimate_batch');
  assert.match(await page.locator('.scenario-reading').innerText(), new RegExp('误报 ' + batch.metrics.fp));
  checks.push('keyboard_scenario_selection_matches_report');
  await page.locator('.scenario-reading').evaluate(async el => { await Promise.all(el.getAnimations().map(animation => animation.finished)); });
  if (!deployed) await page.screenshot({ path: resolve(output, '实验分析-桌面.png'), fullPage: true });
  await page.locator('[data-testid=result-tables] > summary').click();
  const rows = page.getByRole('table', { name: '五类场景固定规则汇总' }).locator('tbody tr');
  assert.equal(await rows.count(), 5);
  for (let i = 0; i < 5; i++) {
    const s = expected.algorithms[0].by_scenario[i];
    const m = s.metrics;
    assert.equal((await rows.nth(i).locator('td').last().innerText()).trim(), `${m.tp} / ${m.fp} / ${m.tn} / ${m.fn}`);
  }
  checks.push('five_table_rows_match_unmodified_report_counts');
  await page.locator('[data-testid=result-tables] > summary').click();
  for (const id of ['evidence', 'settings', 'online', 'experiments']) {
    await page.locator(`[aria-controls=view-${id}]`).click();
    assert.equal(await page.locator(`#view-${id}`).isVisible(), true);
    assert.equal(await page.locator('.workspace-view:visible').count(), 1);
  }
  checks.push('four_navigation_sections_mutually_exclusive');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert.equal(await page.locator('.scenario-reading').evaluate(el => getComputedStyle(el).animationName), 'none');
  if (!deployed) await page.screenshot({ path: resolve(output, '实验分析-窄屏.png'), fullPage: true });
  checks.push('390px_no_page_overflow_and_reduced_motion');
  await page.route('**/experiments/latest.json', route => route.fulfill({ status: 404, body: '' }));
  await page.getByTestId('load-experiment').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.locator('.chart-card').count(), 0);
  checks.push('404_clears_old_charts_without_inventing_results');
  assert.deepEqual(errors, []);
  assert.deepEqual(externalRequests, []);
  await writeFile(resolve(output, deployed ? 'EVD-69-001-主Web浏览器结果.json' : 'EVD-69-001-浏览器结果.json'), JSON.stringify({
    checked_at: new Date().toISOString(), source: 'REAL_BROWSER_WITH_AUTH_API_FIXTURES_AND_REAL_PUBLIC_REPORT',
    origin, checks, errors, external_requests: externalRequests, run_id: expected.run_id,
    dataset_sha256: expected.dataset_sha256, real_auth: false, main_database_touched: false, real_upstream: false, physical_nodes: false,
  }, null, 2) + '\n');
  console.log(JSON.stringify({ checks, errors, output }));
} finally { await browser.close(); }
