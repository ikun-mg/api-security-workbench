import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { chromium } from 'playwright-core';

for (const key of ['ROUND10_EDGE_PATH','ROUND10_EMAIL','ROUND10_PASSWORD','ROUND10_PROJECT','ROUND10_TOTP_SECRET']) assert.ok(process.env[key]);
function decodeBase32(value) { const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits=''; for (const char of value.replace(/=+$/,'').toUpperCase()) bits += alphabet.indexOf(char).toString(2).padStart(5,'0'); const bytes=[]; for(let i=0;i+8<=bits.length;i+=8) bytes.push(Number.parseInt(bits.slice(i,i+8),2)); return Buffer.from(bytes); }
function currentStep() { return Math.floor(Date.now()/30_000); }
function totp(secret, step=currentStep()) { const counter=Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step)); const digest=createHmac('sha1',decodeBase32(secret)).update(counter).digest(); const offset=digest[19]&15; return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0'); }
const browser = await chromium.launch({ headless: true, executablePath: process.env.ROUND10_EDGE_PATH }); const errors=[];
try {
  const page = await browser.newPage(); page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:8080/', { waitUntil: 'networkidle' });
  const loginStep = currentStep();
  await page.getByLabel('邮箱').fill(process.env.ROUND10_EMAIL);
  await page.getByLabel('密码').fill(process.env.ROUND10_PASSWORD);
  await page.getByLabel('动态验证码（如已启用）').fill(totp(process.env.ROUND10_TOTP_SECRET, loginStep));
  await page.getByRole('button', { name: '登录' }).click();
  await page.locator('[aria-controls=view-evidence]').click();
  await page.locator('.context strong').filter({ hasText: process.env.ROUND10_PROJECT }).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: '人工处置' }).click();
  await page.getByLabel('处置理由').fill('Browser operator keeps the uncertain call in manual review.');
  await page.getByLabel('当前密码').fill(process.env.ROUND10_PASSWORD);
  const nextStepAt = (loginStep + 1) * 30_000 + 600;
  if (Date.now() < nextStepAt) await new Promise(resolve => setTimeout(resolve, nextStepAt - Date.now()));
  await page.locator('.manual-form').getByLabel('动态验证码').fill(totp(process.env.ROUND10_TOTP_SECRET));
  await page.getByRole('button', { name: '复验并提交' }).click();
  await page.getByText('CANCELLED', { exact: true }).waitFor({ timeout: 15_000 });
  assert.equal(await page.locator('.manual-form').count(), 0); assert.deepEqual(errors, []);
  console.log(JSON.stringify({ real_edge_manual_disposition: true, password_and_fresh_totp_reauthentication: true, authoritative_cancelled_state_rendered: true, browser_page_errors: 0, passed: true }));
} finally { await browser.close(); }
