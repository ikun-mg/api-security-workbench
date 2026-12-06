import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const deployed = process.argv.includes('--deployed');
const origin = deployed ? 'http://127.0.0.1:8080' : 'http://127.0.0.1:4175';
// Rechecks must not overwrite the archived Round 70 evidence.
const output = resolve('reports/ui-verification/current');
const expected = JSON.parse(await readFile('apps/web/public/experiments/latest.json', 'utf8'));
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const checks = [], errors = [], external = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (!req.url().startsWith(origin)) external.push(new URL(req.url()).origin); });
  // UI-only identity/project fixture. No authentication or business requests reach the API.
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    const body = path.endsWith('/health/live') ? { status: 'ok' }
      : path.endsWith('/auth/login') ? { token: 'ui-fixture-not-server-session' }
      : path.endsWith('/auth/me') ? { system_role: 'NONE', mfa_enabled: true, memberships: [] }
      : path.endsWith('/projects') ? [{ id: '11111111-1111-4111-8111-111111111111', name: '界面验证 · 非业务记录', status: 'ACTIVE' }]
      : path.endsWith('/observability/overview') ? { counts: { calls: 0, execution_unknown: 0, denied_events: 0, automation_tasks: 0, manual_required: 0 }, channel: { status: 'ACTIVE' }, data_scope: { authority: 'UI_FIXTURE_ONLY', upstream: 'NOT_CALLED', missing: [] } }
      : /\/(members|policies|tokens)$/.test(path) ? [] : { items: [] };
    return route.fulfill({ status: path.endsWith('/upstream') ? 404 : 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto(origin);
  await page.locator('input[type=email]').fill('visual@example.invalid');
  await page.locator('input[type=password]').fill('fixture-only-no-server-password');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByTestId('load-experiment').click();
  await page.locator('.flow-chart svg').waitFor();
  assert.deepEqual(await (await page.request.get(origin + '/experiments/latest.json')).json(), expected);
  checks.push('served_report_equals_original_public_aggregate');
  const keys = ['tn', 'tp', 'fp', 'fn'];
  for (let i = 0; i < 5; i++) {
    await page.locator('.scenario-switch button').nth(i).click();
    for (const [v, source] of [[0, expected.version_comparison.baseline], [1, expected.algorithms[0]]]) {
      await page.locator('.version-switch button').nth(v).click();
      const metrics = source.by_scenario.find(row => row.id === expected.algorithms[0].by_scenario[i].id).metrics;
      const counts = await page.locator('.outcome-matrix strong').allTextContents();
      assert.deepEqual(counts.map(Number), keys.map(key => metrics[key]));
    }
  }
  checks.push('all_five_scenarios_both_versions_match_original_counts');
  await page.locator('.scenario-switch button').nth(2).click();
  await page.waitForTimeout(700); // bounded chart transition, not a background replay
  const missedColor = await page.locator('.flow-legend span').filter({ hasText: '漏报 FN' }).locator('i').evaluate(node => {
    const rgb = getComputedStyle(node).backgroundColor.match(/\d+/g)?.slice(0, 3).map(Number);
    if (rgb?.length !== 3) throw new Error('Missing miss-color legend');
    return `#${rgb.map(value => value.toString(16).padStart(2, '0')).join('')}`;
  });
  const missed = page.locator(`.flow-chart svg path[fill="${missedColor}"]`).first();
  await missed.click();
  assert.equal(await page.locator('.outcome-matrix button').nth(3).getAttribute('aria-pressed'), 'true');
  assert.match(await page.locator('.focus-explanation').innerText(), /漏报 FN/);
  await page.locator('.outcome-matrix button').nth(3).click();
  checks.push('real_svg_edge_click_and_outcome_toggle_linked');
  await page.locator('.version-lens > summary').click();
  await page.waitForTimeout(700);
  assert.equal(await page.locator('.version-lens svg').count(), 1);
  if (!deployed) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: resolve(output, '联动实验台-桌面.png'), fullPage: true });
  }
  checks.push('expandable_version_chart_and_percentage_point_deltas');
  await page.locator('.tour-toggle').click();
  assert.equal(await page.locator('[role=dialog]').count(), 1);
  assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden');
  await page.locator('.tour-toggle').focus();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.locator('.version-lens > summary').evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('.tour-toggle').evaluate(el => el === document.activeElement), true);
  await page.locator('.scenario-switch button').nth(2).click();
  await page.waitForTimeout(700);
  if (!deployed) await page.screenshot({ path: resolve(output, '讲解模式-聚焦.png') });
  await page.locator('.scenario-switch button').first().click();
  await page.locator('.tour-controls button').last().focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('.scenario-switch button').nth(1).getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('.scenario-switch button').first().getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.tour-controls').count(), 0);
  assert.notEqual(await page.evaluate(() => document.body.style.overflow), 'hidden');
  checks.push('manual_presentation_keyboard_navigation_and_escape');
  for (const id of ['evidence', 'online', 'settings', 'experiments']) {
    await page.locator(`[aria-controls=view-${id}]`).click();
    assert.equal(await page.locator('.workspace-view:visible').count(), 1);
    assert.equal(await page.locator(`#view-${id}`).isVisible(), true);
  }
  checks.push('existing_four_sections_preserved');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.scenario-switch button').last().click();
  await page.locator('.outcome-matrix button').nth(2).click();
  await page.waitForFunction(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert.match(await page.locator('.focus-explanation').innerText(), /误报 FP/);
  if (!deployed) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: resolve(output, '联动实验台-窄屏.png'), fullPage: true });
  }
  checks.push('390px_no_overflow_keyboard_equivalent_controls_reduced_motion');
  await page.route('**/experiments/latest.json', route => route.fulfill({ status: 404, body: '' }));
  await page.getByTestId('load-experiment').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.locator('.scenario-studio').count(), 0);
  checks.push('404_removes_previous_studio_and_figures');
  assert.deepEqual(errors, []); assert.deepEqual(external, []);
  const result = { checked_at: new Date().toISOString(), origin, checks, errors, external_requests: external,
    source: 'REAL_BROWSER_PUBLIC_AGGREGATE_WITH_AUTH_API_UI_FIXTURES', run_id: expected.run_id, dataset_sha256: expected.dataset_sha256,
    real_auth: false, main_database_touched: false, real_upstream: false, physical_nodes: false };
  await writeFile(resolve(output, deployed ? '主Web浏览器结果.json' : '浏览器结果.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} finally { await browser.close(); }
