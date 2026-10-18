import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createVerificationOutput } from './verification-output.mjs';

const runId = randomUUID();
const ownerLabel = 'codex-r61-admin-search';
const containerName = `codex-r61-${runId.slice(0, 8)}`;
const dbPort = 5461;
const apiPort = 3061;
const webPort = 5176;
const dbPassword = randomBytes(24).toString('hex');
const dbUrl = `postgresql://postgres:${dbPassword}@127.0.0.1:${dbPort}/gateway_round61`;
let containerId;
let dataSource;
let initialized = false;
let apiApp;
let vite;
let browser;
const pageErrors = [];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = createVerificationOutput(process.argv.slice(2), root, runId);
let verificationResult;

function docker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
}

async function assertPortFree(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve()));
  });
}

function authHeaders(token) {
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

async function waitUntilReady(check, label) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if (await check()) return; } catch { /* The isolated service may still be starting. */ }
    await delay(500);
  }
  throw new Error(`${label} did not become ready within 30 seconds`);
}

async function seedUser(UserEntity, hashPassword, encryptValue, email, password, role, mfaSecret, masterKey) {
  const encrypted = mfaSecret ? encryptValue(mfaSecret, masterKey) : null;
  return dataSource.manager.save(UserEntity, dataSource.manager.create(UserEntity, {
    id: randomUUID(), email, passwordHash: await hashPassword(password), status: 'ACTIVE', systemRole: role,
    mfaCiphertext: encrypted?.ciphertext ?? null, mfaNonce: encrypted?.nonce ?? null,
    mfaAuthTag: encrypted?.authTag ?? null, mfaConfirmedAt: mfaSecret ? new Date() : null, mfaLastStep: null,
  }));
}

try {
  await Promise.all([dbPort, apiPort, webPort].map(assertPortFree));
  const screenshotPath = output.screenshot;
  const databaseName = 'gateway_round61';
  const postgresImage = 'postgres:18.1-alpine';
  const imageAvailable = docker(['image', 'inspect', postgresImage, '--format', '{{.Id}}']);
  assert.ok(imageAvailable, 'Required PostgreSQL image is not available locally');

  const previousPostgresPassword = process.env.POSTGRES_PASSWORD;
  process.env.POSTGRES_PASSWORD = dbPassword;
  try {
    containerId = docker(['run', '--detach', '--rm', '--name', containerName,
      '--label', `codex.owner=${ownerLabel}`,
      '--publish', `127.0.0.1:${dbPort}:5432`,
      '--env', 'POSTGRES_PASSWORD',
      '--env', `POSTGRES_DB=${databaseName}`,
      postgresImage]);
  } finally {
    if (previousPostgresPassword === undefined) delete process.env.POSTGRES_PASSWORD;
    else process.env.POSTGRES_PASSWORD = previousPostgresPassword;
  }

  process.env.NODE_ENV = 'development';
  process.env.APP_ROLE = 'api';
  process.env.PORT = String(apiPort);
  process.env.HOST = '127.0.0.1';
  process.env.DATABASE_ENABLED = 'true';
  process.env.DATABASE_URL = dbUrl;
  process.env.DATABASE_SSL = 'false';
  process.env.JWT_SECRET = randomBytes(48).toString('base64');
  process.env.TOKEN_PEPPER = randomBytes(48).toString('base64');
  process.env.CREDENTIAL_MASTER_KEY = randomBytes(32).toString('base64');
  process.env.BOOTSTRAP_ENABLED = 'false';
  process.env.UPSTREAM_MODE = 'harness';
  process.env.HARNESS_BASE_URL = 'http://127.0.0.1:9';
  process.env.ONLINE_RULE_MODE = 'disabled';
  process.env.ONLINE_RULE_ACTION_MODE = 'disabled';
  process.env.FIXED_RULE_SEARCH_ENABLED = 'true';
  process.env.VITE_API_PROXY_TARGET = `http://127.0.0.1:${apiPort}`;

  const { Client } = await import('pg');
  await waitUntilReady(async () => {
    const client = new Client({ connectionString: dbUrl, connectionTimeoutMillis: 800 });
    try { await client.connect(); await client.end(); return true; }
    catch { try { await client.end(); } catch { /* Ignore a connection that never opened. */ } return false; }
  }, 'Disposable PostgreSQL');

  const { default: source } = await import('../apps/api/dist/database/data-source.js');
  dataSource = source;
  const entities = await import('../apps/api/dist/access/access.entities.js');
  const { encryptValue, hashPassword } = await import('../apps/api/dist/security/secrets.js');
  const { issueTotpSecret, totpAt } = await import('../apps/api/dist/security/totp.js');
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../apps/api/dist/app.module.js');
  const { configureApplication } = await import('../apps/api/dist/bootstrap.js');
  const { createServer } = await import('vite');
  const { chromium } = await import('playwright-core');

  await dataSource.initialize();
  initialized = true;
  await dataSource.runMigrations();

  const adminEmail = `r61-admin-${runId}@example.invalid`;
  const adminPassword = `R61-${randomUUID()}!aA9`;
  const adminSecret = issueTotpSecret();
  const ordinaryEmail = `r61-user-${runId}@example.invalid`;
  const ordinaryPassword = `R61-${randomUUID()}!bB8`;
  const admin = await seedUser(entities.UserEntity, hashPassword, encryptValue, adminEmail, adminPassword,
    'SYSTEM_ADMIN', adminSecret, process.env.CREDENTIAL_MASTER_KEY);
  await seedUser(entities.UserEntity, hashPassword, encryptValue, ordinaryEmail, ordinaryPassword,
    'NONE', null, process.env.CREDENTIAL_MASTER_KEY);

  apiApp = await NestFactory.create(AppModule, { logger: false, bodyParser: false });
  configureApplication(apiApp);
  await apiApp.listen(apiPort, '127.0.0.1');

  vite = await createServer({
    configFile: path.join(root, 'apps', 'web', 'vite.config.ts'),
    root: path.join(root, 'apps', 'web'),
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: webPort, strictPort: true,
      proxy: { '/api': `http://127.0.0.1:${apiPort}` } },
  });
  await vite.listen();

  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  const webUrl = `http://127.0.0.1:${webPort}/`;
  assert.equal((await page.goto(webUrl, { waitUntil: 'networkidle' }))?.status(), 200);
  await page.getByLabel('邮箱').fill(adminEmail);
  await page.getByLabel('密码', { exact: true }).fill(adminPassword);
  await page.getByLabel('动态验证码（如已启用）').fill(totpAt(adminSecret, Date.now()));
  await page.getByRole('button', { name: '登录', exact: true }).click();

  const searchButton = page.getByTestId('run-development-search');
  await searchButton.waitFor({ state: 'visible', timeout: 10_000 });
  const searchResponsePromise = page.waitForResponse(response =>
    response.url().endsWith('/api/v1/experiments/fixed-rule-search') && response.request().method() === 'POST', { timeout: 180_000 });
  await searchButton.click();
  const searchResponse = await searchResponsePromise;
  assert.equal(searchResponse.status(), 200, 'Real administrator MFA session should be authorized');
  const result = await searchResponse.json();
  assert.match(result.request_id, /^[0-9a-f-]{36}$/i);
  assert.match(result.run_id, /^soft-optimization-dev-/);
  assert.equal(result.candidates?.length, 4);
  assert.ok(result.candidates.every(candidate => candidate.by_scenario?.length === 5));
  await page.getByTestId('development-search-summary').waitFor({ state: 'visible', timeout: 15_000 });
  assert.equal(await page.locator('[data-testid="development-search-summary"] tbody tr').count(), 4);
  assert.equal(await page.locator('details.search-scenarios').evaluate(element => element.open), false,
    'Five-category detail tables should start collapsed');
  await page.locator('.search-scenarios summary').click();
  await page.locator('.search-scenarios table tbody tr').first().waitFor({ state: 'visible' });
  assert.equal(await page.locator('.search-scenarios table tbody tr').count(), 20);
  await page.screenshot({ path: screenshotPath, fullPage: true });

  const responseKeys = new Set();
  const visitKeys = value => {
    if (Array.isArray(value)) return value.forEach(visitKeys);
    if (value && typeof value === 'object') {
      for (const [key, nested] of Object.entries(value)) { responseKeys.add(key.toLowerCase()); visitKeys(nested); }
    }
  };
  visitKeys(result);
  for (const forbidden of ['seed', 'labels', 'truth', 'private_path', 'timeline', 'sample_id']) {
    assert.equal(responseKeys.has(forbidden), false, `Unexpected private field: ${forbidden}`);
  }
  assert.equal(pageErrors.length, 0);

  const ordinaryPage = await browser.newPage();
  ordinaryPage.on('pageerror', error => pageErrors.push(error.message));
  assert.equal((await ordinaryPage.goto(webUrl, { waitUntil: 'networkidle' }))?.status(), 200);
  await ordinaryPage.getByLabel('邮箱').fill(ordinaryEmail);
  await ordinaryPage.getByLabel('密码', { exact: true }).fill(ordinaryPassword);
  await ordinaryPage.getByRole('button', { name: '登录', exact: true }).click();
  await ordinaryPage.locator('#rule-evaluation-heading').waitFor();
  assert.equal(await ordinaryPage.getByTestId('run-development-search').count(), 0,
    'Non-administrator must not see the development search button');

  const ordinaryLogin = await fetch(`http://127.0.0.1:${apiPort}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: ordinaryEmail, password: ordinaryPassword }),
  });
  assert.equal(ordinaryLogin.status, 201);
  const ordinarySession = await ordinaryLogin.json();
  const denied = await fetch(`http://127.0.0.1:${apiPort}/api/v1/experiments/fixed-rule-search`, {
    method: 'POST', headers: authHeaders(ordinarySession.token),
  });
  assert.equal(denied.status, 403, 'Real API authorization must reject a non-administrator');
  assert.equal(pageErrors.length, 0);

  verificationResult = {
    verification_run_id: runId,
    search_run_id: result.run_id,
    authentication: 'REAL_API_PASSWORD_AND_TOTP',
    browser: 'REAL_VITE_WEB_WITH_EDGE',
    api_guards: 'REAL_USER_AUTH_AND_SYSTEM_ADMIN',
    admin_search_status: searchResponse.status(),
    admin_candidate_count: result.candidates.length,
    categories_per_candidate: 5,
    rendered_summary_rows: 4,
    rendered_scenario_rows_after_expand: 20,
    ordinary_user_button_visible: false,
    ordinary_user_direct_api_status: denied.status,
    forbidden_response_keys: 0,
    browser_page_errors: pageErrors.length,
    database: 'DISPOSABLE_POSTGRESQL',
    screenshot: path.relative(root, output.screenshot).split(path.sep).join('/'),
    upstream_calls: 0,
    main_compose_touched: false,
    passed: true,
  };
} finally {
  if (browser) await browser.close().catch(() => {});
  if (vite) await vite.close().catch(() => {});
  if (apiApp) await apiApp.close().catch(() => {});
  if (initialized && dataSource?.isInitialized) await dataSource.destroy().catch(() => {});
  if (containerId) {
    try {
      const label = docker(['inspect', '--format', '{{ index .Config.Labels "codex.owner" }}', containerId]);
      if (label === ownerLabel) docker(['stop', '--time', '5', containerId]);
    } catch { /* Keep evidence truthful; an absent/terminal container needs no further action. */ }
  }
}
if (verificationResult) {
  await waitUntilReady(() => docker(['ps', '-a', '-q', '--filter', `id=${containerId}`]) === '', 'Disposable PostgreSQL removal');
  verificationResult.disposable_database_removed = true;
  writeFileSync(output.result, JSON.stringify(verificationResult, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(verificationResult));
}
