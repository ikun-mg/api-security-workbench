import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

assert.equal(process.env.ROUND21_LOCAL_REGRESSION, '1');
assert.match(process.env.DATABASE_URL ?? '', /^postgresql:\/\/[^@]+@127\.0\.0\.1:5435\/gateway_round21$/);
process.env.NODE_ENV = 'development';
process.env.APP_ROLE = 'api';
process.env.PORT = '3021';
process.env.HOST = '127.0.0.1';
process.env.UPSTREAM_MODE = 'disabled';
process.env.BOOTSTRAP_ENABLED = 'false';
process.env.JWT_SECRET = randomBytes(40).toString('base64');
process.env.TOKEN_PEPPER = randomBytes(40).toString('base64');
process.env.CREDENTIAL_MASTER_KEY = randomBytes(32).toString('base64');
process.env.VITE_API_PROXY_TARGET = 'http://127.0.0.1:3021';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { default: dataSource } = await import('../apps/api/dist/database/data-source.js');
const entities = await import('../apps/api/dist/access/access.entities.js');
const { encryptValue, hashPassword } = await import('../apps/api/dist/security/secrets.js');
const { issueTotpSecret, totpAt } = await import('../apps/api/dist/security/totp.js');
const { NestFactory } = await import('@nestjs/core');
const { AppModule } = await import('../apps/api/dist/app.module.js');
const { configureApplication } = await import('../apps/api/dist/bootstrap.js');
const apiBase = 'http://127.0.0.1:3021/api/v1';
const runId = randomUUID();
const adminPassword = `Round21-${randomUUID()}!aA9`;
const ownerPassword = `Round21-${randomUUID()}!bB8`;
const auditorPassword = `Round21-${randomUUID()}!cC7`;
const outsiderPassword = `Round21-${randomUUID()}!dD6`;
const adminSecret = issueTotpSecret();
const slugA = `r21-a-${runId}`;
const slugB = `r21-b-${runId}`;
let apiApp;
let vite;
let browser;
let initialized = false;
const pageErrors = [];

function authHeaders(token) { return { authorization: `Bearer ${token}`, 'content-type': 'application/json' }; }
async function http(pathname, init = {}) {
  const response = await fetch(`${apiBase}${pathname}`, init);
  const body = await response.json();
  return { status: response.status, body };
}
async function waitForFreshTotp() {
  const remaining = 30_000 - (Date.now() % 30_000) + 150;
  await delay(remaining);
}
async function waitForProject(slug) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const item = await dataSource.manager.findOneBy(entities.ProjectEntity, { slug });
    if (item) return item;
    await delay(100);
  }
  throw new Error('Browser project creation did not persist');
}
async function seedUser(email, password, role, mfaSecret = null) {
  const encrypted = mfaSecret ? encryptValue(mfaSecret, process.env.CREDENTIAL_MASTER_KEY) : null;
  return dataSource.manager.save(entities.UserEntity, dataSource.manager.create(entities.UserEntity, {
    id: randomUUID(), email, passwordHash: await hashPassword(password), status: 'ACTIVE', systemRole: role,
    mfaCiphertext: encrypted?.ciphertext ?? null, mfaNonce: encrypted?.nonce ?? null,
    mfaAuthTag: encrypted?.authTag ?? null, mfaConfirmedAt: mfaSecret ? new Date() : null, mfaLastStep: null,
  }));
}

try {
  await dataSource.initialize();
  initialized = true;
  await dataSource.runMigrations();
  const admin = await seedUser(`r21-admin-${runId}@example.invalid`, adminPassword, 'SYSTEM_ADMIN', adminSecret);
  const owner = await seedUser(`r21-owner-${runId}@example.invalid`, ownerPassword, 'NONE');
  const auditor = await seedUser(`r21-auditor-${runId}@example.invalid`, auditorPassword, 'NONE');
  const outsider = await seedUser(`r21-outsider-${runId}@example.invalid`, outsiderPassword, 'NONE');

  apiApp = await NestFactory.create(AppModule, { logger: false, bodyParser: false });
  configureApplication(apiApp);
  await apiApp.listen(3021, '127.0.0.1');
  vite = await createServer({
    configFile: path.join(root, 'apps', 'web', 'vite.config.ts'),
    root: path.join(root, 'apps', 'web'),
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 5174, strictPort: true, proxy: { '/api': 'http://127.0.0.1:3021' } },
  });
  await vite.listen();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('dialog', dialog => void dialog.accept());
  assert.equal((await page.goto('http://127.0.0.1:5174/', { waitUntil: 'networkidle' }))?.status(), 200);

  await page.getByLabel('邮箱').fill(admin.email);
  await page.getByLabel('密码', { exact: true }).fill(adminPassword);
  await page.getByLabel('动态验证码（如已启用）').fill(totpAt(adminSecret, Date.now()));
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.locator('[aria-controls=view-settings]').click();
  await page.locator('.create-project-form').waitFor();
  assert.equal(await page.getByRole('heading', { name: '项目管理' }).count(), 1);

  await waitForFreshTotp();
  await page.locator('.reauth-block input[type=password]').fill(adminPassword);
  await page.locator('.reauth-block input[inputmode=numeric]').fill(totpAt(adminSecret, Date.now()));
  async function createProject(slug, name) {
    await page.locator('.create-project-form input').nth(0).fill(slug);
    await page.locator('.create-project-form input').nth(1).fill(name);
    await page.locator('.create-project-form select').selectOption(owner.id);
    await page.locator('.create-project-form button').click();
    const persisted = await waitForProject(slug);
    await page.locator('.toolbar select').selectOption(persisted.id);
    await page.locator('.manage-panel .manage-list').first().waitFor();
    return persisted;
  }
  const projectA = await createProject(slugA, 'Round21 A');
  const projectB = await createProject(slugB, 'Round21 B');
  await page.locator('.toolbar select').selectOption(projectA.id);
  await page.getByText(owner.id, { exact: false }).first().waitFor();

  await page.locator('.member-form input').fill(auditor.id);
  await page.locator('.member-form select').selectOption('AUDITOR');
  await page.locator('.member-form button').click();
  await page.getByText(auditor.id, { exact: false }).first().waitFor();
  const membership = await dataSource.manager.findOneBy(entities.MembershipEntity, { projectId: projectA.id, userId: auditor.id });
  assert.equal(membership?.role, 'AUDITOR');

  const fixtureKey = ['sk', `round21-${runId}-never-valid`].join('-');
  await page.locator('.upstream-form input').fill(fixtureKey);
  await page.locator('.upstream-form button').click();
  await page.getByText('凭据状态：已配置', { exact: false }).waitFor();
  assert.equal(await page.locator('.upstream-form input').inputValue(), '');
  assert.equal((await page.locator('body').textContent()).includes(fixtureKey), false);

  await page.locator('.policy-form input').nth(0).fill('12');
  await page.locator('.policy-form input').nth(1).fill('2');
  await page.locator('.policy-form input').nth(2).fill('1500');
  await page.locator('.policy-form button').click();
  await page.getByText('每分钟 12 次', { exact: false }).waitFor();

  await page.locator('.token-form input').nth(0).fill('round21-demo');
  await page.locator('.token-form input').nth(1).fill(new Date(Date.now() + 24 * 60 * 60_000).toISOString().slice(0, 16));
  await page.locator('.token-form button').click();
  const issued = await page.locator('.one-time-secret code').textContent();
  assert.match(issued ?? '', /^prj_/);
  const savedToken = await dataSource.manager.findOneBy(entities.ProjectTokenEntity, { projectId: projectA.id, name: 'round21-demo' });
  assert.ok(savedToken);
  assert.equal((savedToken.tokenDigest ?? Buffer.alloc(0)).includes(Buffer.from(issued)), false);
  await page.locator('.toolbar select').selectOption(projectB.id);
  await page.locator('.one-time-secret').waitFor({ state: 'detached' });
  assert.equal((await page.locator('body').textContent()).includes(issued), false);

  const upstream = await dataSource.manager.findOneBy(entities.UpstreamServiceEntity, { projectId: projectA.id });
  const credential = await dataSource.manager.findOneBy(entities.UpstreamCredentialEntity, { projectId: projectA.id });
  const policy = await dataSource.manager.findOneBy(entities.PolicyVersionEntity, { projectId: projectA.id });
  assert.equal(upstream?.baseUrl, 'https://api.openai.com/v1');
  assert.equal(policy?.maxRequestsPerMinute, 12);
  assert.equal(policy?.maxConcurrency, 2);
  assert.equal(policy?.maxInputChars, 1500);
  assert.ok(credential?.ciphertext);
  assert.equal(credential.ciphertext.includes(Buffer.from(fixtureKey)), false);

  const outsiderLogin = await http('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: outsider.email, password: outsiderPassword }) });
  assert.equal(outsiderLogin.status, 201);
  const outsiderToken = outsiderLogin.body.token;
  assert.equal((await http(`/projects/${projectA.id}`, { headers: authHeaders(outsiderToken) })).status, 404);
  assert.equal((await http(`/projects/${projectA.id}/members`, { method: 'POST', headers: authHeaders(outsiderToken),
    body: JSON.stringify({ user_id: outsider.id, role: 'PROJECT_MEMBER' }) })).status, 404);
  assert.equal((await http('/users', { headers: authHeaders(outsiderToken) })).status, 403);
  assert.equal(await dataSource.manager.countBy(entities.MembershipEntity, { projectId: projectA.id, userId: outsider.id }), 0);

  const auditorLogin = await http('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: auditor.email, password: auditorPassword }) });
  assert.equal(auditorLogin.status, 201);
  const auditorToken = auditorLogin.body.token;
  assert.equal((await http(`/projects/${projectA.id}/policies`, { headers: authHeaders(auditorToken) })).status, 200);
  assert.equal((await http(`/projects/${projectA.id}/policies`, { method: 'POST', headers: authHeaders(auditorToken),
    body: JSON.stringify({ allowed_endpoint: '/v1/responses', allowed_model: 'gpt-4.1-mini-2025-04-14',
      max_requests_per_minute: 999, max_concurrency: 999, max_input_chars: 999 }) })).status, 404);
  assert.equal(await dataSource.manager.countBy(entities.PolicyVersionEntity, { projectId: projectA.id }), 1);

  const ownerPage = await browser.newPage();
  ownerPage.on('pageerror', error => pageErrors.push(error.message));
  await ownerPage.goto('http://127.0.0.1:5174/', { waitUntil: 'networkidle' });
  await ownerPage.getByLabel('邮箱').fill(owner.email);
  await ownerPage.getByLabel('密码', { exact: true }).fill(ownerPassword);
  await ownerPage.getByRole('button', { name: '登录', exact: true }).click();
  await ownerPage.locator('[aria-controls=view-settings]').click();
  await ownerPage.getByRole('button', { name: '启用 MFA' }).waitFor();
  await ownerPage.locator('.toolbar select').selectOption(projectA.id);
  assert.equal(await ownerPage.locator('.upstream-form').count(), 0);
  await ownerPage.getByRole('button', { name: '启用 MFA' }).click();
  await ownerPage.getByRole('heading', { name: 'MFA 安全设置' }).waitFor();
  const ownerSecret = await ownerPage.locator('input[readonly]').inputValue();
  await ownerPage.locator('input[inputmode=numeric]').fill(totpAt(ownerSecret, Date.now()));
  await ownerPage.getByRole('button', { name: '确认并继续' }).click();
  await ownerPage.locator('.policy-form').waitFor();
  await waitForFreshTotp();
  await ownerPage.locator('.toolbar select').selectOption(projectA.id);
  await ownerPage.locator('.policy-form').waitFor();
  assert.equal(await ownerPage.locator('.toolbar select').inputValue(), projectA.id);
  await ownerPage.locator('.reauth-block input[type=password]').fill(ownerPassword);
  await ownerPage.locator('.reauth-block input[inputmode=numeric]').fill(totpAt(ownerSecret, Date.now()));
  await ownerPage.locator('.policy-form input').nth(0).fill('11');
  const policyWrite = ownerPage.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/policies'));
  await ownerPage.locator('.policy-form button').click();
  assert.ok((await policyWrite).url().endsWith(`/projects/${projectA.id}/policies`));
  await ownerPage.getByText('每分钟 11 次', { exact: false }).waitFor();
  assert.equal(await dataSource.manager.countBy(entities.PolicyVersionEntity, { projectId: projectA.id }), 2);
  assert.deepEqual(pageErrors, []);

  console.log(JSON.stringify({ run_id: runId, source: 'REAL_EDGE_LOCAL_API_ISOLATED_POSTGRES',
    browser_project_create: true, browser_member_upstream_policy_token: true,
    one_time_token_cleared_on_switch: true, owner_mfa_and_policy: true,
    outsider_cross_project_denied: true, auditor_write_denied: true,
    persisted_projects: 2, persisted_policy_versions: 2,
    browser_page_errors: 0, real_upstream: false, passed: true }));
} finally {
  if (browser) await browser.close();
  if (vite) await vite.close();
  if (apiApp) await apiApp.close();
  if (initialized) await dataSource.destroy();
}
