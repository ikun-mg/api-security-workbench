// Disposable PostgreSQL, real API authentication and Edge; no gateway or real upstream calls.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createVerificationOutput } from './verification-output.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runId = randomUUID();
const output = createVerificationOutput(process.argv.slice(2), root, runId);
const ownerLabel = 'codex-r72-observation-gaps';
const containerName = `codex-r72-${runId.slice(0, 8)}`;
const dbPort = 5472;
const apiPort = 3072;
const webPort = 5177;
const dbPassword = randomBytes(24).toString('hex');
const dbUrl = `postgresql://postgres:${dbPassword}@127.0.0.1:${dbPort}/gateway_round72`;
let containerId;
let dataSource;
let app;
let vite;
let browser;
let result;

function docker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
}

async function waitUntilReady(check, label) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if (await check()) return; } catch { /* Disposable dependency may still be starting. */ }
    await delay(500);
  }
  throw new Error(`${label} did not become ready within 30 seconds`);
}

async function assertPortFree(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve()));
  });
}

try {
  await Promise.all([dbPort, apiPort, webPort].map(assertPortFree));
  assert.ok(docker(['image', 'inspect', 'postgres:18.1-alpine', '--format', '{{.Id}}']));
  const priorPassword = process.env.POSTGRES_PASSWORD;
  process.env.POSTGRES_PASSWORD = dbPassword;
  try {
    containerId = docker(['run', '--detach', '--rm', '--name', containerName,
      '--label', `codex.owner=${ownerLabel}`, '--publish', `127.0.0.1:${dbPort}:5432`,
      '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_DB=gateway_round72', 'postgres:18.1-alpine']);
  } finally {
    if (priorPassword === undefined) delete process.env.POSTGRES_PASSWORD;
    else process.env.POSTGRES_PASSWORD = priorPassword;
  }

  Object.assign(process.env, {
    NODE_ENV: 'development', APP_ROLE: 'api', PORT: String(apiPort), HOST: '127.0.0.1',
    DATABASE_ENABLED: 'true', DATABASE_URL: dbUrl, DATABASE_SSL: 'false',
    JWT_SECRET: randomBytes(48).toString('base64'), TOKEN_PEPPER: randomBytes(48).toString('base64'),
    CREDENTIAL_MASTER_KEY: randomBytes(32).toString('base64'), BOOTSTRAP_ENABLED: 'false',
    UPSTREAM_MODE: 'harness', HARNESS_BASE_URL: 'http://127.0.0.1:9',
    ONLINE_RULE_MODE: 'observe', ONLINE_RULE_ACTION_MODE: 'disabled',
    VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
  });
  const { Client } = await import('pg');
  await waitUntilReady(async () => {
    const client = new Client({ connectionString: dbUrl, connectionTimeoutMillis: 800 });
    try { await client.connect(); await client.end(); return true; }
    catch { try { await client.end(); } catch { /* Connection never opened. */ } return false; }
  }, 'Disposable PostgreSQL');

  const { default: source } = await import('../apps/api/dist/database/data-source.js');
  const e = await import('../apps/api/dist/access/access.entities.js');
  const { hashPassword } = await import('../apps/api/dist/security/secrets.js');
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../apps/api/dist/app.module.js');
  const { configureApplication } = await import('../apps/api/dist/bootstrap.js');
  const { createServer } = await import('vite');
  const { chromium } = await import('playwright-core');
  dataSource = source;
  await dataSource.initialize();
  await dataSource.runMigrations();
  const manager = dataSource.manager;
  const ownerEmail = `r72-owner-${runId}@example.invalid`;
  const ownerPassword = `R72-${randomUUID()}!aA9`;
  const memberEmail = `r72-member-${runId}@example.invalid`;
  const memberPassword = `R72-${randomUUID()}!bB8`;
  const owner = await manager.save(e.UserEntity, manager.create(e.UserEntity, {
    id: randomUUID(), email: ownerEmail, passwordHash: await hashPassword(ownerPassword),
    status: 'ACTIVE', systemRole: 'NONE',
  }));
  const member = await manager.save(e.UserEntity, manager.create(e.UserEntity, {
    id: randomUUID(), email: memberEmail, passwordHash: await hashPassword(memberPassword),
    status: 'ACTIVE', systemRole: 'NONE',
  }));
  const project = await manager.save(e.ProjectEntity, manager.create(e.ProjectEntity, {
    id: randomUUID(), slug: `r72-${runId.slice(0, 8)}`, name: '第72轮隔离缺窗验证', status: 'ACTIVE', createdBy: owner.id,
  }));
  for (const [user, role] of [[owner, 'PROJECT_OWNER'], [member, 'PROJECT_MEMBER']]) {
    await manager.save(e.MembershipEntity, manager.create(e.MembershipEntity, {
      id: randomUUID(), projectId: project.id, userId: user.id, role, createdBy: owner.id,
    }));
  }
  const policies = [];
  for (const version of [1, 2]) {
    policies.push(await manager.save(e.PolicyVersionEntity, manager.create(e.PolicyVersionEntity, {
      id: randomUUID(), projectId: project.id, version,
      allowedEndpoint: '/v1/responses', allowedModel: 'fixture-model', maxRequestsPerMinute: 20,
      maxConcurrency: 4, maxInputChars: 1000, effectiveAt: new Date(Date.now() - (20 - version) * 60_000),
      createdBy: owner.id,
    })));
  }
  const base = Math.floor(Date.now() / 60_000) * 60_000;
  const minute = offset => new Date(base + offset * 60_000);
  for (const [offset, policy] of [[-3, policies[1]], [-6, policies[0]], [-7, policies[0]], [-10, policies[0]]]) {
    await manager.save(e.OnlineRuleWindowEntity, manager.create(e.OnlineRuleWindowEntity, {
      id: randomUUID(), projectId: project.id, policyVersionId: policy.id,
      windowStart: minute(offset), ruleVersion: 'online-observer-v0', status: 'OPEN',
    }));
  }
  const [rawGap] = await manager.query(`SELECT count(*)::int AS count
    FROM generate_series($1::timestamptz + interval '1 minute',
      $2::timestamptz - interval '1 minute', interval '1 minute') AS missing(window_start)
    WHERE NOT EXISTS (SELECT 1 FROM online_rule_windows w
      WHERE w.project_id=$3 AND w.policy_version_id=$4 AND w.window_start=missing.window_start)`,
  [minute(-10), minute(-7), project.id, policies[0].id]);
  assert.equal(rawGap.count, 2);
  const before = {
    windows: await manager.countBy(e.OnlineRuleWindowEntity, { projectId: project.id }),
    actions: await manager.countBy(e.OnlineRuleActionEntity, { projectId: project.id }),
    calls: await manager.countBy(e.GatewayRequestEntity, { projectId: project.id }),
  };
  assert.deepEqual(before, { windows: 4, actions: 0, calls: 0 });

  app = await NestFactory.create(AppModule, { logger: false, bodyParser: false });
  configureApplication(app);
  await app.listen(apiPort, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${apiPort}/api/v1`;
  const login = async (email, password) => {
    const response = await fetch(`${baseUrl}/auth/login`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
    assert.equal(response.status, 201);
    return (await response.json()).token;
  };
  const ownerToken = await login(ownerEmail, ownerPassword);
  const memberToken = await login(memberEmail, memberPassword);
  const read = async (token, limit = 10) => fetch(`${baseUrl}/projects/${project.id}/online-rule-windows?limit=${limit}`,
    { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const ownerResponse = await read(ownerToken);
  assert.equal(ownerResponse.status, 200);
  assert.match(ownerResponse.headers.get('cache-control') ?? '', /no-store/);
  const body = await ownerResponse.json();
  assert.equal(body.mode, 'OBSERVE');
  assert.equal(body.coverage_scope, 'BETWEEN_RETURNED_SAME_POLICY_WINDOWS_ONLY');
  assert.equal(body.items.length, 4);
  assert.equal(body.items.every(row => row.effective_status === 'OPEN'), true);
  assert.deepEqual(body.coverage_gaps, [{ policy_version: 1,
    from_inclusive: minute(-9).toISOString(), until_exclusive: minute(-7).toISOString(), missing_minutes: 2,
    reason: 'NO_WINDOW_RECORD_BETWEEN_OBSERVED_WINDOWS', evidence_state: 'READ_DERIVED_UNOBSERVED',
    detected_at: null }]);
  assert.deepEqual((await (await read(ownerToken, 1)).json()).coverage_gaps, []);
  assert.equal((await read(memberToken)).status, 404);
  assert.equal((await read(null)).status, 401);
  const after = {
    windows: await manager.countBy(e.OnlineRuleWindowEntity, { projectId: project.id }),
    actions: await manager.countBy(e.OnlineRuleActionEntity, { projectId: project.id }),
    calls: await manager.countBy(e.GatewayRequestEntity, { projectId: project.id }),
  };
  assert.deepEqual(after, before);

  vite = await createServer({ configFile: path.join(root, 'apps', 'web', 'vite.config.ts'),
    root: path.join(root, 'apps', 'web'), logLevel: 'silent',
    server: { host: '127.0.0.1', port: webPort, strictPort: true,
      proxy: { '/api': `http://127.0.0.1:${apiPort}` } } });
  await vite.listen();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  assert.equal((await page.goto(`http://127.0.0.1:${webPort}/`, { waitUntil: 'networkidle' }))?.status(), 200);
  await page.getByLabel('邮箱').fill(ownerEmail);
  await page.getByLabel('密码', { exact: true }).fill(ownerPassword);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.locator('.toolbar select').waitFor();
  await page.locator('.toolbar select').selectOption(project.id);
  await page.locator('.workspace-nav button[aria-controls="view-online"]').click();
  const panel = page.getByRole('region', { name: '在线观察窗口' });
  const gap = panel.locator('[aria-label="在线观察缺口"]');
  await gap.waitFor({ state: 'visible' });
  assert.match(await gap.innerText(), /缺 2 分钟/);
  assert.match(await gap.innerText(), /无法判断当时有无调用/);
  assert.equal(await panel.locator('.online-window-item').count(), 4);
  assert.equal(pageErrors.length, 0);
  await panel.screenshot({ path: path.join(output.directory, '在线观察缺口.png') });

  result = { passed: true, run_id: runId, environment: 'DISPOSABLE_POSTGRESQL_REAL_API_EDGE',
    project_id: project.id, independent_sql_missing_minutes: rawGap.count,
    api_gap_count: body.coverage_gaps.length, api_missing_minutes: body.coverage_gaps[0].missing_minutes,
    policy_switch_not_bridged: true, page_limit_one_gaps: 0, authorized_status: ownerResponse.status,
    member_status: 404, anonymous_status: 401, before, after, browser_window_cards: 4,
    browser_gap_visible: true, browser_errors: pageErrors.length, upstream_calls: 0,
    main_compose_touched: false, screenshot: path.relative(root, path.join(output.directory, '在线观察缺口.png')).split(path.sep).join('/') };
} finally {
  if (browser) await browser.close().catch(() => {});
  if (vite) await vite.close().catch(() => {});
  if (app) await app.close().catch(() => {});
  if (dataSource?.isInitialized) await dataSource.destroy().catch(() => {});
  if (containerId) {
    try {
      const label = docker(['inspect', '--format', '{{ index .Config.Labels "codex.owner" }}', containerId]);
      if (label === ownerLabel) docker(['stop', '--time', '5', containerId]);
    } catch { /* The owned ephemeral container may already be gone. */ }
  }
}
if (result) {
  await waitUntilReady(() => docker(['ps', '-a', '-q', '--filter', `id=${containerId}`]) === '', 'Disposable PostgreSQL removal');
  result.disposable_database_removed = true;
  writeFileSync(output.result, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(result));
}
