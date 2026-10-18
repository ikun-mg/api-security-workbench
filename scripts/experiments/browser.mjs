import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const baseUrl = process.env.EXPERIMENT_WEB_BASE_URL ?? 'http://127.0.0.1:4173';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => errors.push(error.message));
  // Local preview only. API calls are stubbed; no credentials or gateway requests are sent.
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    const body = path.endsWith('/health/live') ? { status: 'ok' }
      : path.endsWith('/auth/login') ? { token: 'browser-only-not-a-server-session' }
      : path.endsWith('/auth/me') ? { system_role: 'NONE', mfa_enabled: false }
      : path.endsWith('/projects') ? [] : {};
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto(`${baseUrl}/`);
  await page.locator('input[type=email]').fill('browser-ui@example.invalid');
  await page.locator('input[type=password]').fill('ui-only-no-server-account');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByTestId('load-experiment').click();
  await page.locator('[data-testid=result-tables] > summary').click();
  await page.getByRole('table', { name: '五类场景固定规则汇总' }).waitFor();

  const response = await page.request.get(`${baseUrl}/experiments/latest.json`);
  assert.equal(response.status(), 200);
  const served = await response.json();
  const local = JSON.parse(await readFile(resolve('apps/web/public/experiments/latest.json'), 'utf8'));
  assert.deepEqual(served, local, 'Preview serves a stale or changed report projection');
  assert.equal(served.schema_version, 3);
  assert.equal(served.algorithms.length, 1);
  assert.equal(served.algorithms[0].id, 'rule');
  assert.equal(served.algorithms[0].by_scenario.length, 5);
  const forbiddenKeys = new Set(['timeline', 'truth', 'scenario_names', 'signals', 'decisions', 'seed', 'seed_commitment', 'generation', 'labels']);
  const found = new Set();
  const visit = value => { if (!value || typeof value !== 'object') return; for (const [key, child] of Object.entries(value)) { if (forbiddenKeys.has(key)) found.add(key); visit(child); } };
  visit(served);
  assert.deepEqual([...found], [], 'Public projection includes private or per-window evaluation material');
  assert.equal(await page.getByRole('table', { name: '五类场景固定规则汇总' }).locator('tbody tr').count(), 5);
  assert.equal(await page.getByRole('table', { name: '固定规则版本回归' }).locator('tbody tr').count(), 2);
  assert.equal(await page.getByTestId('experiment-window').count(), 0);
  assert.equal(await page.getByTestId('result-filter').count(), 0);
  await page.getByTestId('rule-policy').locator('summary').click();
  assert.ok((await page.getByTestId('rule-policy').innerText()).includes('固定规则'));

  const runId = served.run_id;
  assert.match(runId, /^[a-zA-Z0-9_-]+$/, 'Invalid screenshot run identifier');
  const dir = resolve('screenshots/_local/fixed-rule-evaluation', runId);
  await mkdir(dir, { recursive: true });
  await page.locator('#rule-evaluation-heading').scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(dir, 'desktop.png'), fullPage: true });
  await page.screenshot({ path: resolve(dir, 'desktop-overview.png'), fullPage: false });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Mobile page overflows horizontally');
  await page.screenshot({ path: resolve(dir, 'mobile.png'), fullPage: true });
  await page.locator('#rule-evaluation-heading').scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(dir, 'mobile-overview.png'), fullPage: false });
  const privateResponse = await page.request.get(`${baseUrl}/experiments/private/labels.jsonl`);
  const privateBody = await privateResponse.text();
  assert.match(privateResponse.headers()['content-type'] ?? '', /text\/html/, 'Preview fallback must not serve JSON for private paths');
  assert.equal(privateBody.includes('"truth"'), false, 'Private labels must not be publicly served');
  const nginx = await readFile(resolve('apps/web/nginx.conf'), 'utf8');
  assert.match(nginx, /location \/experiments\/\s*\{[^}]*try_files \$uri =404;/s, 'Production Nginx must return 404 for missing experiment files');
  assert.equal(errors.length, 0, errors.join('\n'));
  console.log(JSON.stringify({ browser: 'Edge', environment: 'isolated local Vite preview', report: 'local aggregate projection', schema_version: served.schema_version, fixed_rule_methods: served.algorithms.length, scenario_rows: served.algorithms[0].by_scenario.length, version_rows: 2, forbidden_fields: [...found], private_path_preview: 'HTML fallback only', production_nginx_private_path: '404 by exact static-file location', mobile_no_page_overflow: true, page_errors: errors.length, screenshots: dir }));
} finally { await browser.close(); }
