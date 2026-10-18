import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

for (const key of ['ROUND09_EDGE_PATH', 'ROUND09_EMAIL', 'ROUND09_PASSWORD', 'ROUND09_PROJECT']) assert.ok(process.env[key], `${key} is required`);
const browser = await chromium.launch({ headless: true, executablePath: process.env.ROUND09_EDGE_PATH });
const errors = [];
try {
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const response = await page.goto('http://127.0.0.1:8080/', { waitUntil: 'networkidle' });
  assert.equal(response?.status(), 200);
  await page.getByLabel('邮箱').fill(process.env.ROUND09_EMAIL);
  await page.getByLabel('密码').fill(process.env.ROUND09_PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await page.locator('[aria-controls=view-evidence]').click();
  await page.locator('.context strong').filter({ hasText: process.env.ROUND09_PROJECT }).waitFor({ timeout: 15_000 });
  assert.equal(await page.locator('img').count(), 0);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.login input[type=email]').waitFor();
  assert.equal(await page.getByText(process.env.ROUND09_PROJECT, { exact: false }).count(), 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ real_edge_login: true, authoritative_project_rendered: true, in_memory_session_cleared_on_reload: true, browser_page_errors: 0, passed: true }));
} finally { await browser.close(); }
