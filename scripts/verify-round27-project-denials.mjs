// Isolated PostgreSQL + API + loopback controlled Harness. Never points at the demo database.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

assert.equal(process.env.ROUND27_LOCAL_REGRESSION, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5440');
assert.equal(database.pathname, '/gateway_round27');
assert.equal(process.env.HARNESS_BASE_URL, 'http://127.0.0.1:4107');
assert.equal(process.env.HARNESS_CONTROL_TOKEN, 'round27-local-control-only');
process.env.NODE_ENV = 'development';
process.env.APP_ROLE = 'api';
process.env.PORT = '3027';
process.env.HOST = '127.0.0.1';
process.env.ONLINE_RULE_MODE = 'observe';
process.env.UPSTREAM_MODE = 'harness';
process.env.BOOTSTRAP_ENABLED = 'false';
process.env.JWT_SECRET = randomBytes(40).toString('base64');
process.env.TOKEN_PEPPER = randomBytes(40).toString('base64');
process.env.CREDENTIAL_MASTER_KEY = randomBytes(32).toString('base64');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { default: dataSource } = await import('../apps/api/dist/database/data-source.js');
const entities = await import('../apps/api/dist/access/access.entities.js');
const { tokenDigest } = await import('../apps/api/dist/security/secrets.js');
const { hashPassword } = await import('../apps/api/dist/security/secrets.js');
const { NestFactory } = await import('@nestjs/core');
const { AppModule } = await import('../apps/api/dist/app.module.js');
const { configureApplication } = await import('../apps/api/dist/bootstrap.js');
const { OnlineRuleWorker } = await import('../apps/api/dist/online-rules/online-rule-worker.js');

const runId = randomUUID();
const projectId = randomUUID();
const policyId = randomUUID();
const ownerId = randomUUID();
const model = 'gpt-4.1-mini-2025-04-14';
const rawToken = `prj_${randomBytes(32).toString('base64url')}`;
const ownerEmail = `r27-${runId}@example.invalid`;
const ownerPassword = `Round27-${randomUUID()}!Aa`;
const controlHeaders = { authorization: 'Bearer round27-local-control-only' };
let app;
let vite;
let browser;
let initialized = false;
let eventsRenamed = false;

async function post(key, modelValue, input) {
  const response = await fetch('http://127.0.0.1:3027/api/v1/gateway/responses', {
    method: 'POST', headers: { authorization: `Bearer ${rawToken}`, 'content-type': 'application/json',
      'idempotency-key': key }, body: JSON.stringify({ model: modelValue, input, max_output_tokens: 16 }),
  });
  return { status: response.status, body: await response.json() };
}

try {
  await dataSource.initialize(); initialized = true;
  await dataSource.runMigrations();
  const manager = dataSource.manager;
  const owner = await manager.save(entities.UserEntity, manager.create(entities.UserEntity, {
    id: ownerId, email: ownerEmail, passwordHash: await hashPassword(ownerPassword), status: 'ACTIVE', systemRole: 'NONE',
  }));
  const project = await manager.save(entities.ProjectEntity, manager.create(entities.ProjectEntity, {
    id: projectId, slug: `r27-${runId}`, name: `round27-${runId}`, createdBy: owner.id,
  }));
  await manager.save(entities.MembershipEntity, manager.create(entities.MembershipEntity, {
    id: randomUUID(), projectId, userId: ownerId, role: 'PROJECT_OWNER', createdBy: ownerId,
  }));
  await manager.save(entities.UpstreamServiceEntity, manager.create(entities.UpstreamServiceEntity, {
    id: randomUUID(), projectId, kind: 'OPENAI_RESPONSES', baseUrl: process.env.HARNESS_BASE_URL,
    allowedModel: model, updatedBy: owner.id,
  }));
  await manager.save(entities.PolicyVersionEntity, manager.create(entities.PolicyVersionEntity, {
    id: policyId, projectId, version: 3, allowedEndpoint: '/v1/responses', allowedModel: model,
    maxRequestsPerMinute: 1, maxConcurrency: 4, maxInputChars: 8, effectiveAt: new Date(), createdBy: owner.id,
  }));
  await manager.save(entities.ProjectTokenEntity, manager.create(entities.ProjectTokenEntity, {
    id: randomUUID(), projectId, name: 'round27-local-fixture',
    tokenDigest: tokenDigest(rawToken, process.env.TOKEN_PEPPER), displayPrefix: 'r27', displaySuffix: 'fake',
    expiresAt: new Date(Date.now() + 600_000), createdBy: owner.id,
  }));

  app = await NestFactory.create(AppModule, { logger: false, bodyParser: false });
  configureApplication(app);
  await app.listen(3027, '127.0.0.1');

  const deniedInput = await post(`r27-input-${runId}`, model, '123456789');
  assert.equal(deniedInput.status, 403);
  assert.equal(deniedInput.body.code, 'POLICY_DENIED');
  const accepted = await post(`r27-accepted-${runId}`, model, 'ok');
  assert.equal(accepted.status, 200);
  const deniedRate = await post(`r27-rate-${runId}`, model, 'ok');
  assert.equal(deniedRate.status, 429);
  assert.equal(deniedRate.body.code, 'RATE_LIMITED');

  let auditRows = await manager.find(entities.AuditEventEntity, { where: { projectId, outcome: 'DENIED' } });
  let eventRows = await manager.find(entities.OnlineRuleEventEntity, { where: { projectId } });
  assert.equal(auditRows.length, 2);
  assert.equal(eventRows.filter(row => row.kind === 'PROJECT_DENIED').length, 2);
  assert.ok(eventRows.filter(row => row.kind === 'PROJECT_DENIED').every(row => row.gatewayRequestId === null &&
    row.auditEventId && row.policyVersionId === policyId && row.policyVersion === 3));
  assert.deepEqual(auditRows.map(row => row.metadata.code).sort(), ['POLICY_DENIED', 'RATE_LIMITED']);

  const requestRows = await manager.find(entities.GatewayRequestEntity, { where: { projectId } });
  assert.equal(requestRows.length, 1, 'denied requests must not create upstream-call rows');
  const posts = await fetch(`${process.env.HARNESS_BASE_URL}/_control/runs/${requestRows[0].requestId}`, {
    headers: controlHeaders,
  }).then(response => response.json());
  assert.equal(posts.length, 1);

  // A malformed idempotency key fails before policy lookup and must remain audit-only.
  const prePolicy = await post('', model, 'ok');
  assert.equal(prePolicy.status, 400);
  auditRows = await manager.find(entities.AuditEventEntity, { where: { projectId, outcome: 'DENIED' } });
  eventRows = await manager.find(entities.OnlineRuleEventEntity, { where: { projectId } });
  assert.equal(auditRows.length, 3);
  assert.equal(eventRows.filter(row => row.kind === 'PROJECT_DENIED').length, 2,
    'pre-policy failures must not be assigned an invented policy version');

  // Observer write failure rolls back the newly appended audit row and never sends upstream.
  const auditCountBeforeFault = auditRows.length;
  await manager.query('ALTER TABLE online_rule_events RENAME TO online_rule_events_round27_fault');
  eventsRenamed = true;
  const failedWrite = await post(`r27-fault-${runId}`, model, '123456789');
  assert.equal(failedWrite.status, 500);
  auditRows = await manager.find(entities.AuditEventEntity, { where: { projectId, outcome: 'DENIED' } });
  assert.equal(auditRows.length, auditCountBeforeFault, 'audit and observer fact must commit or roll back together');
  await manager.query('ALTER TABLE online_rule_events_round27_fault RENAME TO online_rule_events');
  eventsRenamed = false;
  const postsAfterFault = await fetch(`${process.env.HARNESS_BASE_URL}/_control/runs/${requestRows[0].requestId}`, {
    headers: controlHeaders,
  }).then(response => response.json());
  assert.equal(postsAfterFault.length, 1, 'a denied request and failed denial write must produce zero extra upstream posts');

  // Verify persisted hash-chain integrity from the database function, not only entity state.
  const chain = await manager.query('SELECT verify_audit_chain($1) AS valid', [projectId]);
  assert.equal(chain[0]?.valid, true);

  // Project only the current minute after it has become eligible, using the real Worker path.
  await manager.query(`UPDATE online_rule_events SET window_start=date_trunc('minute',clock_timestamp())-interval '5 minutes'
    WHERE project_id=$1`, [projectId]);
  await manager.query(`UPDATE online_rule_windows SET window_start=date_trunc('minute',clock_timestamp())-interval '5 minutes'
    WHERE project_id=$1`, [projectId]);
  const worker = new OnlineRuleWorker(dataSource);
  assert.equal(await worker.runOne(), true);
  const window = await manager.findOneByOrFail(entities.OnlineRuleWindowEntity, { projectId });
  assert.equal(window.status, 'COMPLETE');
  assert.equal(window.summary.admitted_count, 1);
  assert.equal(window.summary.project_denied_count, 2);
  assert.equal(window.summary.confirmed_not_executed_count, 0,
    'project denials must not be counted as upstream-confirmed failures');
  assert.equal(window.sourceHash.length, 64);

  vite = await createServer({ configFile: path.join(root, 'apps', 'web', 'vite.config.ts'),
    root: path.join(root, 'apps', 'web'), logLevel: 'silent',
    server: { host: '127.0.0.1', port: 5177, strictPort: true, proxy: { '/api': 'http://127.0.0.1:3027' } } });
  await vite.listen();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  assert.equal((await page.goto('http://127.0.0.1:5177/', { waitUntil: 'networkidle' }))?.status(), 200);
  await page.getByLabel('邮箱').fill(ownerEmail);
  await page.getByLabel('密码', { exact: true }).fill(ownerPassword);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.locator('.toolbar select').waitFor();
  await page.locator('.toolbar select').selectOption(projectId);
  const panel = page.getByRole('region', { name: '在线观察窗口' });
  await page.waitForTimeout(1500);
  process.stdout.write(`ROUND27_UI_STATE=${JSON.stringify(await panel.innerText())}\n`);
  await panel.getByText('字段完整').waitFor();
  await panel.getByText('项目策略拒绝').waitFor();
  assert.match(await panel.innerText(), /项目策略拒绝\s+2/);
  await mkdir(path.join(root, 'docs', 'evidence', '第27轮'), { recursive: true });
  await panel.screenshot({ path: path.join(root, 'docs', 'evidence', '第27轮', '在线拒绝事件-工作台.png') });
  assert.deepEqual(pageErrors, []);

  process.env.ONLINE_RULE_MODE = 'disabled';
  const disabledDenial = await post(`r27-disabled-${runId}`, model, '123456789');
  assert.equal(disabledDenial.status, 403);
  eventRows = await manager.find(entities.OnlineRuleEventEntity, { where: { projectId } });
  assert.equal(eventRows.filter(row => row.kind === 'PROJECT_DENIED').length, 2);

  console.log(JSON.stringify({ evidence_id: 'EVD-27-001', run_id: runId,
    source: 'ISOLATED_POSTGRES_REAL_API_CONTROLLED_HARNESS', migrations: 'passed',
    policy_denials_bound_to_hash_audit: 2, policy_limiter_denial_bound: true, pre_policy_denial_left_unattributed: true,
    denied_requests_not_persisted_as_calls: true, observer_write_fault_rolled_back_audit: true,
    denied_or_faulted_requests_added_upstream_posts: 0, harness_posts_for_accepted_request: postsAfterFault.length,
    audit_chain_valid: chain[0].valid, worker_denied_count: window.summary.project_denied_count,
    browser_displays_denied_count: true, browser_errors: pageErrors.length,
    denied_not_failure_ratio: window.summary.confirmed_not_executed_count === 0, passed: true }));
} finally {
  if (eventsRenamed && initialized) await dataSource.manager.query('ALTER TABLE online_rule_events_round27_fault RENAME TO online_rule_events');
  if (browser) await browser.close();
  if (vite) await vite.close();
  if (app) await app.close();
  if (initialized) await dataSource.destroy();
}
