// Disposable PostgreSQL + two independent Worker processes + local API/Edge. No upstream calls.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer as createHttpServer } from 'node:http';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

assert.equal(process.env.ROUND29_LOCAL_REGRESSION, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5441');
assert.equal(database.pathname, '/gateway_round29');
process.env.NODE_ENV = 'development';
process.env.APP_ROLE = 'api';
process.env.PORT = '3028';
process.env.HOST = '127.0.0.1';
process.env.ONLINE_RULE_MODE = 'observe';
process.env.UPSTREAM_MODE = 'harness';
process.env.HARNESS_BASE_URL = 'http://127.0.0.1:4110';
process.env.ONLINE_RULE_ACTION_MODE = 'controlled-harness-auto-pause';
// Nest validates the startup environment before the isolated fixture project is created.
process.env.ONLINE_RULE_HARNESS_PROJECT_ID = '11111111-1111-4111-8111-111111111111';
process.env.BOOTSTRAP_ENABLED = 'false';
process.env.JWT_SECRET = randomBytes(40).toString('base64');
process.env.TOKEN_PEPPER = randomBytes(40).toString('base64');
process.env.CREDENTIAL_MASTER_KEY = randomBytes(32).toString('base64');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { default: dataSource } = await import('../apps/api/dist/database/data-source.js');
const entities = await import('../apps/api/dist/access/access.entities.js');
const { encryptValue, hashPassword } = await import('../apps/api/dist/security/secrets.js');
const { issueTotpSecret, totpAt } = await import('../apps/api/dist/security/totp.js');
const { NestFactory } = await import('@nestjs/core');
const { AppModule } = await import('../apps/api/dist/app.module.js');
const { configureApplication } = await import('../apps/api/dist/bootstrap.js');
const execFileAsync = promisify(execFile);
const runId = randomUUID();
const model = 'gpt-4.1-mini-2025-04-14';
const apiBase = 'http://127.0.0.1:3028/api/v1';
const cases = [
  { label: 'normal', truth: 'NORMAL', admitted: 10, failures: 0, replays: 0, expected: 'NO_MATCH' },
  { label: 'rule_violation', truth: 'ABNORMAL', admitted: 10, failures: 0, replays: 0, denied: 2, expected: 'NO_MATCH' },
  { label: 'slow_growth', truth: 'ABNORMAL', sequence: [10, 11, 12], failures: 0, replays: 0, expected: 'NO_MATCH' },
  { label: 'retry_outage', truth: 'ABNORMAL', sequence: [10, 10], failures: 2, replays: 2, expected: 'OBSERVATION_MATCH' },
  { label: 'legitimate_batch', truth: 'NORMAL', admitted: 20, failures: 0, replays: 0, expected: 'NO_MATCH' },
  { label: 'legitimate_batch_overlap', truth: 'NORMAL', admitted: 10, failures: 2, replays: 2, expected: 'OBSERVATION_MATCH' },
  { label: 'low_sample_unknown', truth: 'ABNORMAL', admitted: 6, failures: 2, replays: 2, unknown: 1, expected: 'INSUFFICIENT_EVIDENCE' },
];
const fixtures = cases.flatMap(scenario => (scenario.sequence ?? [scenario.admitted]).map((admitted, step) => ({
  ...scenario, admitted, fixtureName: scenario.label, step: step + 1,
})));
const ownerEmail = `r29-${runId}@example.invalid`;
const ownerPassword = `Round29-${randomUUID()}!Aa`;
let app; let vite; let browser; let harnessServer; let initialized = false;
let harnessRequests = 0;
const pageErrors = [];

async function api(pathname, token, init = {}) {
  const response = await fetch(`${apiBase}${pathname}`, { ...init,
    headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } });
  return { status: response.status, body: await response.json() };
}

async function runWorkerOnce() {
  const { stdout } = await execFileAsync(process.execPath, ['scripts/verify-round29-worker-once.mjs'], {
    cwd: root, env: { ...process.env, APP_ROLE: 'worker', APP_INSTANCE_ID: `round29-worker-${randomUUID()}` }, timeout: 30_000,
  });
  return JSON.parse(stdout.trim()).claimed;
}

try {
  await dataSource.initialize(); initialized = true;
  await dataSource.runMigrations();
  harnessServer = createHttpServer((_request, response) => {
    harnessRequests++;
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
  });
  await new Promise((resolve, reject) => {
    harnessServer.once('error', reject);
    harnessServer.listen(4110, '127.0.0.1', resolve);
  });
  const manager = dataSource.manager;
  const owner = await manager.save(entities.UserEntity, manager.create(entities.UserEntity, {
    id: randomUUID(), email: ownerEmail, passwordHash: await hashPassword(ownerPassword), status: 'ACTIVE', systemRole: 'NONE',
  }));
  const project = await manager.save(entities.ProjectEntity, manager.create(entities.ProjectEntity, {
    id: randomUUID(), slug: `r29-${runId}`, name: `Round29 controlled fixed-rule fixture ${runId.slice(0, 8)}`,
    createdBy: owner.id,
  }));
  process.env.ONLINE_RULE_HARNESS_PROJECT_ID = project.id;
  await manager.save(entities.MembershipEntity, manager.create(entities.MembershipEntity, {
    id: randomUUID(), projectId: project.id, userId: owner.id, role: 'PROJECT_OWNER', createdBy: owner.id,
  }));
  const policy = await manager.save(entities.PolicyVersionEntity, manager.create(entities.PolicyVersionEntity, {
    id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses', allowedModel: model,
    maxRequestsPerMinute: 100, maxConcurrency: 20, maxInputChars: 1000, effectiveAt: new Date(), createdBy: owner.id,
  }));
  const projectToken = await manager.save(entities.ProjectTokenEntity, manager.create(entities.ProjectTokenEntity, {
    id: randomUUID(), projectId: project.id, name: 'round29-fixture-only', tokenDigest: randomBytes(32),
    displayPrefix: 'r29', displaySuffix: 'fixture', expiresAt: new Date(Date.now() + 600_000), createdBy: owner.id,
  }));
  const baseMinute = Math.floor(Date.now() / 60_000) * 60_000 - (fixtures.length + 9) * 60_000;

  async function insertCase(scenario, index, projectForCase = project, policyForCase = policy, tokenForCase = projectToken) {
    const windowStart = new Date(baseMinute + index * 60_000);
    const requestRows = [];
    for (let offset = 0; offset < scenario.admitted; offset++) {
      const failed = offset < scenario.failures;
      const unknown = scenario.unknown === offset;
      const id = randomUUID();
      requestRows.push(manager.create(entities.GatewayRequestEntity, {
        id, requestId: `r29-${runId}-${index}-${offset}`, projectId: projectForCase.id, projectTokenId: tokenForCase.id,
        idempotencyKey: `r29-key-${index}-${offset}`, requestDigest: createHash('sha256').update(`${runId}:${index}:${offset}`).digest('hex'),
        model, maxOutputTokens: 16, clientRequestId: null, policyVersionId: policyForCase.id, policyVersion: 1,
        state: unknown ? 'EXECUTION_UNKNOWN' : failed ? 'CONFIRMED_NOT_EXECUTED' : 'EXECUTION_CONFIRMED',
        upstreamResponseId: failed || unknown ? null : `local-response-${runId}-${index}-${offset}`,
        outputText: failed || unknown ? null : 'controlled fixture',
        usage: failed || unknown ? null : { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
        errorCode: failed ? 'CONTROLLED_FAILURE_FIXTURE' : null,
      }));
    }
    await manager.save(entities.GatewayRequestEntity, requestRows);
    const events = requestRows.map((request, offset) => manager.create(entities.OnlineRuleEventEntity, {
      id: randomUUID(), operationKey: `r29-admit-${request.id}`, projectId: projectForCase.id,
      gatewayRequestId: request.id, auditEventId: null, entryRequestId: request.requestId,
      policyVersionId: policyForCase.id, policyVersion: 1, kind: 'ADMITTED', gatewayInflight: 1,
      windowStart,
    }));
    for (let replay = 0; replay < scenario.replays; replay++) {
      const request = requestRows[replay % requestRows.length];
      events.push(manager.create(entities.OnlineRuleEventEntity, {
        id: randomUUID(), operationKey: `r29-replay-${request.id}-${replay}`, projectId: projectForCase.id,
        gatewayRequestId: request.id, auditEventId: null, entryRequestId: `r29-replay-${runId}-${index}-${replay}`,
        policyVersionId: policyForCase.id, policyVersion: 1, kind: 'IDEMPOTENCY_REPLAY', gatewayInflight: null,
        windowStart,
      }));
    }
    for (let denial = 0; denial < (scenario.denied ?? 0); denial++) {
      const requestId = `r29-policy-denial-${runId}-${index}-${denial}`;
      const audit = await manager.save(entities.AuditEventEntity, manager.create(entities.AuditEventEntity, {
        id: randomUUID(), projectId: projectForCase.id, actorUserId: owner.id, requestId,
        action: 'GATEWAY_REQUEST', outcome: 'DENIED', resourceType: 'PROJECT_POLICY', resourceId: project.id,
        metadata: { code: 'POLICY_DENIED', source: 'round29-controlled-fixture' }, chainSequence: '0',
        previousHash: null, eventHash: Buffer.alloc(32),
      }));
      events.push(manager.create(entities.OnlineRuleEventEntity, {
        id: randomUUID(), operationKey: `r29-deny-${audit.id}`, projectId: projectForCase.id,
        gatewayRequestId: null, auditEventId: audit.id, entryRequestId: requestId,
        policyVersionId: policyForCase.id, policyVersion: 1, kind: 'PROJECT_DENIED', gatewayInflight: null,
        windowStart,
      }));
    }
    await manager.save(entities.OnlineRuleEventEntity, events);
    await manager.save(entities.OnlineRuleWindowEntity, manager.create(entities.OnlineRuleWindowEntity, {
      id: randomUUID(), projectId: projectForCase.id, policyVersionId: policyForCase.id, windowStart,
      ruleVersion: 'online-observer-v0', status: 'OPEN', summary: {}, qualityCodes: [],
      sourceHash: null, assessedAt: null, lastVerifiedAt: null,
    }));
  }

  const initialCalls = await manager.count(entities.GatewayRequestEntity, { where: { projectId: project.id } });
  const initialChannels = await manager.count(entities.ChannelStateEntity, { where: { projectId: project.id } });
  const pendingProbe = await manager.save(entities.AutomationTaskEntity, manager.create(entities.AutomationTaskEntity, {
    id: randomUUID(), projectId: project.id, gatewayRequestId: null, type: 'PROBE_UPSTREAM', status: 'PENDING',
    ruleId: 'R29-FIXTURE', operationKey: `r29-pending-probe-${runId}`, payload: {}, attemptCount: 0,
    maxAttempts: 1, availableAt: new Date(), expiresAt: new Date(Date.now() + 60_000),
    leaseOwner: null, leaseExpiresAt: null, currentAttemptId: null, lastErrorCode: null,
  }));
  const initialTasks = await manager.count(entities.AutomationTaskEntity, { where: { projectId: project.id } });
  await insertCase(fixtures[0], 0);
  const firstRace = await Promise.all([runWorkerOnce(), runWorkerOnce()]);
  assert.equal(firstRace.filter(Boolean).length, 1, 'two worker processes must claim one shared window exactly once');
  for (let index = 1; index < fixtures.length; index++) await insertCase(fixtures[index], index);
  const unlistedProject = await manager.save(entities.ProjectEntity, manager.create(entities.ProjectEntity, {
    id: randomUUID(), slug: `r29-unlisted-${runId}`, name: `Round29 non-allowlisted project ${runId.slice(0, 8)}`,
    createdBy: owner.id,
  }));
  const unlistedPolicy = await manager.save(entities.PolicyVersionEntity, manager.create(entities.PolicyVersionEntity, {
    id: randomUUID(), projectId: unlistedProject.id, version: 1, allowedEndpoint: '/v1/responses', allowedModel: model,
    maxRequestsPerMinute: 100, maxConcurrency: 20, maxInputChars: 1000, effectiveAt: new Date(), createdBy: owner.id,
  }));
  const unlistedToken = await manager.save(entities.ProjectTokenEntity, manager.create(entities.ProjectTokenEntity, {
    id: randomUUID(), projectId: unlistedProject.id, name: 'round29-unlisted-fixture', tokenDigest: randomBytes(32),
    displayPrefix: 'r29', displaySuffix: 'unlisted', expiresAt: new Date(Date.now() + 600_000), createdBy: owner.id,
  }));
  await insertCase({ label: 'unlisted_match', truth: 'ABNORMAL', admitted: 10, failures: 2, replays: 2, expected: 'OBSERVATION_MATCH' },
    fixtures.length, unlistedProject, unlistedPolicy, unlistedToken);
  await insertCase({ label: 'unlisted_match', truth: 'ABNORMAL', admitted: 10, failures: 2, replays: 2, expected: 'OBSERVATION_MATCH' },
    fixtures.length + 1, unlistedProject, unlistedPolicy, unlistedToken);
  const totalWindows = fixtures.length + 2;
  for (let attempt = 0; attempt < totalWindows * 2; attempt++) {
    const results = await Promise.all([runWorkerOnce(), runWorkerOnce()]);
    if (!results.some(Boolean)) break;
    assert.ok(attempt < totalWindows * 2 - 1, 'worker claims must drain all due windows');
  }

  assert.equal(await manager.count(entities.OnlineRuleActionEntity, { where: { projectId: project.id } }), 0,
    'an existing active probe task must fail the pause closed');
  assert.equal((await manager.findOneByOrFail(entities.AutomationTaskEntity, { id: pendingProbe.id })).status, 'PENDING');
  await manager.update(entities.AutomationTaskEntity, { id: pendingProbe.id }, { status: 'MANUAL_REQUIRED' });
  const postConflictCases = [
    { label: 'retry_outage_after_conflict', truth: 'ABNORMAL', admitted: 10, failures: 2, replays: 2, expected: 'OBSERVATION_MATCH' },
    { label: 'retry_outage_after_conflict', truth: 'ABNORMAL', admitted: 10, failures: 2, replays: 2, expected: 'OBSERVATION_MATCH' },
  ];
  await insertCase(postConflictCases[0], fixtures.length + 2);
  await insertCase(postConflictCases[1], fixtures.length + 3);
  for (let attempt = 0; attempt < postConflictCases.length * 2; attempt++) {
    const results = await Promise.all([runWorkerOnce(), runWorkerOnce()]);
    if (!results.some(Boolean)) break;
    assert.ok(attempt < postConflictCases.length * 2 - 1, 'post-conflict windows must drain');
  }

  const windows = await manager.find(entities.OnlineRuleWindowEntity, { where: { projectId: project.id },
    order: { windowStart: 'ASC' } });
  assert.equal(windows.length, fixtures.length + postConflictCases.length);
  const scenarioResults = windows.slice(0, fixtures.length).map((window, index) => {
    const scenario = fixtures[index];
    assert.equal(window.summary.fixed_rule.version, 'fixed-online-v1');
    assert.equal(window.summary.fixed_rule.status, scenario.expected, scenario.label);
    assert.equal(window.sourceHash?.length, 64);
    return { scenario: scenario.fixtureName, step: scenario.step, truth: scenario.truth, rule: window.summary.fixed_rule.status,
      window_status: window.status, admitted: window.summary.admitted_count, denied: window.summary.project_denied_count,
      reasons: window.summary.fixed_rule.reasons };
  });
  const afterCalls = await manager.count(entities.GatewayRequestEntity, { where: { projectId: project.id } });
  const afterTasks = await manager.count(entities.AutomationTaskEntity, { where: { projectId: project.id } });
  const afterChannels = await manager.count(entities.ChannelStateEntity, { where: { projectId: project.id } });
  const actions = await manager.find(entities.OnlineRuleActionEntity, { where: { projectId: project.id } });
  const pausedChannel = await manager.findOneBy(entities.ChannelStateEntity, { projectId: project.id });
  assert.equal(afterCalls, initialCalls + [...fixtures, ...postConflictCases].reduce((sum, item) => sum + item.admitted, 0));
  assert.equal(afterTasks, initialTasks, 'shadow rule must not enqueue automation tasks');
  assert.equal(afterChannels, initialChannels + 1, 'only the allowlisted Harness project gets an automatic pause');
  assert.equal(pausedChannel?.status, 'AUTO_PAUSED');
  assert.equal(pausedChannel?.lastReason, 'ONLINE_FIXED_RULE_CONFIRMED');
  assert.equal(actions.filter(action => action.actionType === 'RULE_AUTO_PAUSE' && action.outcome === 'APPLIED').length, 1,
    'adjacent matching windows must create one auditable pause action');
  const pauseAudit = await manager.find(entities.AuditEventEntity, { where: { projectId: project.id,
    action: 'ONLINE_FIXED_RULE_AUTO_PAUSE', outcome: 'SUCCESS' } });
  assert.equal(pauseAudit.length, 1);
  assert.equal(await manager.count(entities.OnlineRuleActionEntity, { where: { projectId: unlistedProject.id } }), 0,
    'two matching windows from another project must not act outside the single-project allowlist');
  assert.equal(await manager.count(entities.ChannelStateEntity, { where: { projectId: unlistedProject.id } }), 0);

  app = await NestFactory.create(AppModule, { logger: false, bodyParser: false });
  configureApplication(app);
  await app.listen(3028, '127.0.0.1');
  const login = await api('/auth/login', null, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: ownerEmail, password: ownerPassword }) });
  assert.equal(login.status, 201);
  const session = login.body.token;
  const endpoint = `/projects/${project.id}/online-rule-windows?limit=20`;
  const response = await api(endpoint, session);
  assert.equal(response.status, 200);
  assert.equal(response.body.items.length, windows.length);
  assert.equal(response.body.channel.status, 'AUTO_PAUSED');
  assert.equal(response.body.latest_action.action_type, 'RULE_AUTO_PAUSE');
  assert.equal(JSON.stringify(response.body).includes(ownerPassword), false);
  assert.equal(response.body.items.some(item => item.summary.fixed_rule?.version !== 'fixed-online-v1'), false);

  vite = await createServer({ configFile: path.join(root, 'apps', 'web', 'vite.config.ts'),
    root: path.join(root, 'apps', 'web'), logLevel: 'silent',
    server: { host: '127.0.0.1', port: 5178, strictPort: true, proxy: { '/api': 'http://127.0.0.1:3028' } } });
  await vite.listen();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1040 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  assert.equal((await page.goto('http://127.0.0.1:5178/', { waitUntil: 'networkidle' }))?.status(), 200);
  await page.getByLabel('邮箱').fill(ownerEmail);
  await page.getByLabel('密码', { exact: true }).fill(ownerPassword);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.locator('.toolbar select').waitFor();
  await page.locator('.toolbar select').selectOption(project.id);
  const panel = page.getByRole('region', { name: '在线观察窗口' });
  await panel.getByText('组合规则观察命中').first().waitFor();
  await panel.getByText('fixed-online-v1').first().waitFor();
  assert.match(await panel.innerText(), /当前通道已由双窗口固定规则暂停/);
  assert.match(await panel.innerText(), /重新认证并提交人工恢复理由与证据引用/);
  assert.ok(!(await panel.innerText()).includes('异常概率'));
  await panel.evaluate(element => window.scrollTo({
    top: element.getBoundingClientRect().top + window.scrollY,
    behavior: 'instant',
  }));
  await page.screenshot({ path: path.join(root, 'docs', 'evidence', '第29轮', '受控Harness双窗暂停-工作台.png') });
  assert.deepEqual(pageErrors, []);

  // A pre-existing authenticated session is used; MFA is then enabled in the disposable fixture
  // and the owner must freshly reauthenticate before the manual-only resume endpoint accepts.
  const secret = issueTotpSecret();
  const encrypted = encryptValue(secret, process.env.CREDENTIAL_MASTER_KEY);
  await manager.update(entities.UserEntity, { id: owner.id }, {
    mfaCiphertext: encrypted.ciphertext, mfaNonce: encrypted.nonce, mfaAuthTag: encrypted.authTag,
    mfaConfirmedAt: new Date(), mfaLastStep: null,
  });
  const rejectedResume = await api(`/projects/${project.id}/channel/resume`, session, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client-request-id': `r29-no-reauth-${runId}` },
    body: JSON.stringify({ reason: 'Controlled fixture manual recovery after verified pause.', evidence_reference: 'EVD-29-001' }) });
  assert.equal(rejectedResume.status, 403, 'manual resume without recent MFA reauthentication must be rejected');
  const step = Math.floor(Date.now() / 30_000) + 1;
  const reauth = await api('/auth/reauth', session, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: ownerPassword, otp: totpAt(secret, step * 30_000) }) });
  assert.equal(reauth.status, 201);
  const crossProjectResume = await api(`/projects/${unlistedProject.id}/channel/resume`, session, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client-request-id': `r29-cross-${runId}` },
    body: JSON.stringify({ reason: 'Attempted recovery of a project the owner does not belong to.', evidence_reference: 'EVD-29-001' }) });
  assert.equal(crossProjectResume.status, 404, 'owner role in one project must not authorize another project');
  const requestId = `r29-manual-resume-${runId}`;
  const resumed = await api(`/projects/${project.id}/channel/resume`, session, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client-request-id': requestId },
    body: JSON.stringify({ reason: 'Controlled fixture manual recovery after verified pause.', evidence_reference: 'EVD-29-001' }) });
  assert.equal(resumed.status, 201);
  assert.equal(resumed.body.status, 'ACTIVE');
  const replay = await api(`/projects/${project.id}/channel/resume`, session, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client-request-id': requestId },
    body: JSON.stringify({ reason: 'Controlled fixture manual recovery after verified pause.', evidence_reference: 'EVD-29-001' }) });
  assert.equal(replay.status, 201);
  assert.equal(replay.body.replay, true);
  const staleResume = await api(`/projects/${project.id}/channel/resume`, session, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client-request-id': `r29-second-resume-${runId}` },
    body: JSON.stringify({ reason: 'A second resume after the project is already active.', evidence_reference: 'EVD-29-001' }) });
  assert.equal(staleResume.status, 409, 'only the specific fixed-rule paused state can be resumed');
  const resumedChannel = await manager.findOneBy(entities.ChannelStateEntity, { projectId: project.id });
  assert.equal(resumedChannel?.status, 'ACTIVE');
  assert.equal(await manager.count(entities.OnlineRuleActionEntity, { where: { projectId: project.id } }), 2,
    'idempotent manual resume creates exactly one additional action record');
  assert.equal(harnessRequests, 0, 'online projection/action and manual recovery must not call the upstream Harness');

  process.stdout.write(`${JSON.stringify({ evidence_id: 'EVD-29-001', run_id: runId,
    source: 'DISPOSABLE_POSTGRES_TWO_WORKERS_LOCAL_API_EDGE_AUTHORIZED_FIXTURE_WITH_NO_UPSTREAM_CALLS',
    migrations: 'passed', same_window_competing_workers: firstRace,
    windows_assessed: windows.length, scenario_results: scenarioResults,
    automation_tasks_added: afterTasks - initialTasks, channel_states_added: afterChannels - initialChannels,
    rule_auto_pause_actions: 1, auto_pause_audit_events: pauseAudit.length,
    unauthenticated_resume_status: rejectedResume.status, reauthenticated_manual_resume_status: resumed.status,
    idempotent_resume_replay: replay.body.replay, cross_project_resume_status: crossProjectResume.status,
    second_resume_wrong_state_status: staleResume.status, unlisted_project_auto_actions: 0,
    harness_http_requests: harnessRequests,
    gateway_requests_created_by_workers: afterCalls - initialCalls - [...fixtures, ...postConflictCases].reduce((sum, item) => sum + item.admitted, 0),
    active_probe_task_failed_pause_closed: true,
    api_returns_allowlisted_rule_projection: true, browser_shows_actual_pause_and_manual_recovery_boundary: true,
    browser_errors: pageErrors.length, passed: true })}\n`);
} finally {
  if (browser) await browser.close();
  if (vite) await vite.close();
  if (app) await app.close();
  if (harnessServer) await new Promise(resolve => harnessServer.close(resolve));
  if (initialized) await dataSource.destroy();
}
