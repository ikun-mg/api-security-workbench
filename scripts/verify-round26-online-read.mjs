// Disposable loopback database and controlled local Harness only. No demonstration database or real upstream.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

assert.equal(process.env.ROUND26_LOCAL_REGRESSION, '1');
assert.match(process.env.DATABASE_URL ?? '', /^postgresql:\/\/[^@]+@127\.0\.0\.1:5439\/gateway_round26$/);
assert.equal(process.env.HARNESS_BASE_URL, 'http://127.0.0.1:4106');
assert.equal(process.env.HARNESS_CONTROL_TOKEN, 'round26-local-control-only');
process.env.NODE_ENV = 'development';
process.env.APP_ROLE = 'api';
process.env.PORT = '3026';
process.env.HOST = '127.0.0.1';
process.env.ONLINE_RULE_MODE = 'observe';
process.env.UPSTREAM_MODE = 'harness';
process.env.BOOTSTRAP_ENABLED = 'false';
process.env.JWT_SECRET = randomBytes(40).toString('base64');
process.env.TOKEN_PEPPER = randomBytes(40).toString('base64');
process.env.CREDENTIAL_MASTER_KEY = randomBytes(32).toString('base64');
process.env.VITE_API_PROXY_TARGET = 'http://127.0.0.1:3026';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { default: dataSource } = await import('../apps/api/dist/database/data-source.js');
const entities = await import('../apps/api/dist/access/access.entities.js');
const { hashPassword } = await import('../apps/api/dist/security/secrets.js');
const { AutomationService } = await import('../apps/api/dist/automation/automation.service.js');
const { GatewayService } = await import('../apps/api/dist/gateway/gateway.service.js');
const { OnlineRuleWorker } = await import('../apps/api/dist/online-rules/online-rule-worker.js');
const { NestFactory } = await import('@nestjs/core');
const { AppModule } = await import('../apps/api/dist/app.module.js');
const { configureApplication } = await import('../apps/api/dist/bootstrap.js');

const runId = randomUUID();
const apiBase = 'http://127.0.0.1:3026/api/v1';
const harness = 'http://127.0.0.1:4106';
const model = 'gpt-4.1-mini-2025-04-14';
const fixtureInput = `round26-private-input-${runId}`;
const passwords = Object.fromEntries(['owner', 'auditor', 'member', 'outsider'].map(role => [role,
  `Round26-${role}-${randomUUID()}!aA9`]));
let app; let vite; let browser; let initialized = false; let renamed = false;
const pageErrors = [];

async function http(pathname, token, init = {}) {
  const response = await fetch(`${apiBase}${pathname}`, { ...init, headers: { accept: 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } });
  const body = await response.json();
  return { status: response.status, body, cache: response.headers.get('cache-control') };
}

try {
  await dataSource.initialize(); initialized = true;
  await dataSource.runMigrations();
  const manager = dataSource.manager;
  const users = {};
  for (const role of Object.keys(passwords)) {
    users[role] = await manager.save(entities.UserEntity, manager.create(entities.UserEntity, {
      id: randomUUID(), email: `r26-${role}-${runId}@example.invalid`,
      passwordHash: await hashPassword(passwords[role]), status: 'ACTIVE', systemRole: 'NONE',
    }));
  }
  async function project(label, createdBy) {
    return manager.save(entities.ProjectEntity, manager.create(entities.ProjectEntity, {
      id: randomUUID(), slug: `r26-${label}-${runId}`, name: `Round26 ${label}`, createdBy,
    }));
  }
  const projectA = await project('A', users.owner.id);
  const projectB = await project('B', users.owner.id);
  for (const [projectId, user, role] of [
    [projectA.id, users.owner, 'PROJECT_OWNER'], [projectB.id, users.owner, 'PROJECT_OWNER'],
    [projectA.id, users.auditor, 'AUDITOR'], [projectA.id, users.member, 'PROJECT_MEMBER'],
    [projectB.id, users.outsider, 'PROJECT_OWNER'],
  ]) {
    await manager.save(entities.MembershipEntity, manager.create(entities.MembershipEntity, {
      id: randomUUID(), projectId, userId: user.id, role, createdBy: users.owner.id,
    }));
  }
  await manager.save(entities.UpstreamServiceEntity, manager.create(entities.UpstreamServiceEntity, {
    id: randomUUID(), projectId: projectA.id, kind: 'OPENAI_RESPONSES', baseUrl: harness,
    allowedModel: model, updatedBy: users.owner.id,
  }));
  await manager.save(entities.PolicyVersionEntity, manager.create(entities.PolicyVersionEntity, {
    id: randomUUID(), projectId: projectA.id, version: 1, allowedEndpoint: '/v1/responses',
    allowedModel: model, maxRequestsPerMinute: 20, maxConcurrency: 4, maxInputChars: 1000,
    effectiveAt: new Date(), createdBy: users.owner.id,
  }));
  const projectToken = await manager.save(entities.ProjectTokenEntity, manager.create(entities.ProjectTokenEntity, {
    id: randomUUID(), projectId: projectA.id, name: 'round26-fixture', tokenDigest: randomBytes(32),
    displayPrefix: 'round26', displaySuffix: 'fake', expiresAt: new Date(Date.now() + 600_000),
    createdBy: users.owner.id,
  }));

  app = await NestFactory.create(AppModule, { logger: false, bodyParser: false });
  configureApplication(app);
  await app.listen(3026, '127.0.0.1');
  async function login(role) {
    const result = await http('/auth/login', null, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: users[role].email, password: passwords[role] }) });
    assert.equal(result.status, 201, `login ${role}`);
    return result.body.token;
  }
  const tokens = {};
  for (const role of Object.keys(passwords)) tokens[role] = await login(role);

  const automation = new AutomationService(dataSource);
  const gateway = new GatewayService(dataSource.getRepository(entities.GatewayRequestEntity),
    dataSource.getRepository(entities.AuditEventEntity), dataSource, automation);
  const gatewayResult = await gateway.create({ project: projectA, token: projectToken },
    `round26-entry-${runId}`, `round26-key-${runId}`,
    { model, input: fixtureInput, max_output_tokens: 32 });
  assert.equal(gatewayResult.httpStatus, 200);
  const record = await manager.findOneByOrFail(entities.GatewayRequestEntity, { projectId: projectA.id });
  const upstreamPosts = await fetch(`${harness}/_control/runs/${record.requestId}`, {
    headers: { authorization: 'Bearer round26-local-control-only' },
  }).then(response => response.json());
  assert.equal(upstreamPosts.length, 1);

  // Compress only the disposable fixture's minute to satisfy the three-minute observer eligibility gate.
  await manager.query(`UPDATE online_rule_events SET window_start=date_trunc('minute',now())-interval '5 minutes'
    WHERE project_id=$1`, [projectA.id]);
  await manager.query(`UPDATE online_rule_windows SET window_start=date_trunc('minute',now())-interval '5 minutes'
    WHERE project_id=$1`, [projectA.id]);
  const observer = new OnlineRuleWorker(dataSource);
  assert.equal(await observer.runOne(), true);
  const endpointA = `/projects/${projectA.id}/online-rule-windows?limit=10`;
  const endpointB = `/projects/${projectB.id}/online-rule-windows?limit=10`;
  let viewed = await http(endpointA, tokens.owner);
  assert.equal(viewed.status, 200);
  assert.match(viewed.cache ?? '', /no-store/);
  assert.equal(viewed.body.items[0].effective_status, 'COMPLETE');
  assert.equal(viewed.body.items[0].freshness, 'MATCH_AT_READ');
  assert.equal(viewed.body.items[0].summary.admitted_count, 1);
  assert.ok(!JSON.stringify(viewed.body).includes(fixtureInput));

  assert.equal((await http(endpointA, tokens.auditor)).status, 200);
  assert.equal((await http(endpointA, tokens.member)).status, 404);
  assert.equal((await http(endpointA, tokens.outsider)).status, 404);
  assert.equal((await http(endpointA, null)).status, 401);
  const auditorMembership = await manager.findOneByOrFail(entities.MembershipEntity,
    { projectId: projectA.id, userId: users.auditor.id });
  await manager.update(entities.MembershipEntity, { id: auditorMembership.id }, { role: 'PROJECT_MEMBER' });
  assert.equal((await http(endpointA, tokens.auditor)).status, 404,
    'an existing session must lose security-read access after the role changes');
  assert.equal((await http(`/projects/${projectA.id}/online-rule-windows?limit=21`, tokens.owner)).status, 400);
  assert.equal((await http(`/projects/${projectA.id}/online-rule-windows?limit=x`, tokens.owner)).status, 400);
  assert.equal((await http(endpointB, tokens.owner)).body.items.length, 0);

  // Inject a late authoritative usage change but do not run Worker recheck; the read path must catch it itself.
  await manager.update(entities.GatewayRequestEntity, { id: record.id }, { usage: { total_tokens: 999 } });
  const persisted = await manager.findOneByOrFail(entities.OnlineRuleWindowEntity, { projectId: projectA.id });
  assert.equal(persisted.status, 'COMPLETE');
  viewed = await http(endpointA, tokens.owner);
  assert.equal(viewed.status, 200);
  assert.equal(viewed.body.items[0].persisted_status, 'COMPLETE');
  assert.equal(viewed.body.items[0].effective_status, 'LATE_REVISION');
  assert.equal(viewed.body.items[0].freshness, 'SOURCE_CHANGED_AT_READ');
  assert.equal(viewed.body.items[0].summary.known_average_total_tokens, persisted.summary.known_average_total_tokens);
  assert.equal((await manager.findOneByOrFail(entities.OnlineRuleWindowEntity, { id: persisted.id })).status, 'COMPLETE', 'GET must not rewrite history');

  vite = await createServer({ configFile: path.join(root, 'apps', 'web', 'vite.config.ts'),
    root: path.join(root, 'apps', 'web'), logLevel: 'silent',
    server: { host: '127.0.0.1', port: 5176, strictPort: true,
      proxy: { '/api': 'http://127.0.0.1:3026' } } });
  await vite.listen();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  assert.equal((await page.goto('http://127.0.0.1:5176/', { waitUntil: 'networkidle' }))?.status(), 200);
  await page.getByLabel('邮箱').fill(users.owner.email);
  await page.getByLabel('密码', { exact: true }).fill(passwords.owner);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.locator('.toolbar select').waitFor();
  await page.locator('.toolbar select').selectOption(projectA.id);
  const panel = page.getByRole('region', { name: '在线观察窗口' });
  await panel.getByText('原结论失效').waitFor();
  assert.match(await panel.innerText(), /SOURCE_CHANGED_AT_READ/);
  await mkdir(path.join(root, 'docs', 'evidence', '第26轮'), { recursive: true });
  await panel.screenshot({ path: path.join(root, 'docs', 'evidence', '第26轮', '在线观察窗口-来源变化.png') });
  await page.locator('.toolbar select').selectOption(projectB.id);
  await panel.getByText('尚无观察窗口').waitFor();
  assert.ok(!(await panel.innerText()).includes('原结论失效'));
  await page.locator('.toolbar select').selectOption(projectA.id);
  await panel.getByText('原结论失效').waitFor();

  process.env.ONLINE_RULE_MODE = 'disabled';
  const disabled = await http(endpointA, tokens.owner);
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.mode, 'DISABLED');
  assert.deepEqual(disabled.body.items, []);
  assert.equal((await http(endpointA, tokens.member)).status, 404, 'authorization precedes disabled response');
  await panel.getByRole('button', { name: '刷新窗口' }).click();
  await panel.getByText('未开启在线观察').waitFor();
  process.env.ONLINE_RULE_MODE = 'observe';

  await manager.query('ALTER TABLE online_rule_windows RENAME TO online_rule_windows_round26_fault');
  renamed = true;
  const broken = await http(endpointA, tokens.owner);
  assert.equal(broken.status, 500, 'missing observation table must fail, not return empty healthy list');
  process.env.ONLINE_RULE_MODE = 'disabled';
  assert.equal((await http(endpointA, tokens.owner)).body.mode, 'DISABLED',
    'disabled mode must not query an unavailable observation table');
  assert.equal((await http(endpointA, tokens.member)).status, 404,
    'disabled mode must still authorize without the observation table');
  process.env.ONLINE_RULE_MODE = 'observe';
  await manager.query('ALTER TABLE online_rule_windows_round26_fault RENAME TO online_rule_windows');
  renamed = false;
  assert.equal((await http(endpointA, tokens.owner)).status, 200);
  const finalPosts = await fetch(`${harness}/_control/runs/${record.requestId}`, {
    headers: { authorization: 'Bearer round26-local-control-only' },
  }).then(response => response.json());
  assert.equal(finalPosts.length, 1);
  assert.deepEqual(pageErrors, []);

  console.log(JSON.stringify({ evidence_id: 'EVD-26-001', run_id: runId,
    source: 'ISOLATED_POSTGRES_LOCAL_API_BROWSER_CONTROLLED_HARNESS',
    normal_match_at_read: true, stale_complete_downgraded_before_worker: true,
    persisted_summary_preserved: true, owner_and_auditor_allowed: true,
    member_outsider_unauth_denied: true, role_change_revoked_next_request: true,
    disabled_authorized_before_empty: true,
    invalid_limit_denied: true, database_fault_not_empty: true,
    disabled_without_observation_table: true,
    browser_project_switch_cleared: true, browser_errors: pageErrors.length,
    upstream_posts_before_and_after_reads: finalPosts.length, passed: true }));
} finally {
  if (renamed) await dataSource.manager.query('ALTER TABLE online_rule_windows_round26_fault RENAME TO online_rule_windows');
  if (browser) await browser.close();
  if (vite) await vite.close();
  if (app) await app.close();
  if (initialized) await dataSource.destroy();
}
