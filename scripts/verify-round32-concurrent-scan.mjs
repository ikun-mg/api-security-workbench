import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

assert.equal(process.env.ROUND32_LOCAL_REGRESSION, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5444');
assert.equal(database.pathname, '/gateway_round32');
process.env.NODE_ENV = 'development';
process.env.APP_ROLE = 'api';
process.env.ONLINE_RULE_MODE = 'observe';
process.env.UPSTREAM_MODE = 'harness';
process.env.HARNESS_BASE_URL = 'http://127.0.0.1:4110';
process.env.ONLINE_RULE_ACTION_MODE = 'disabled';
process.env.BOOTSTRAP_ENABLED = 'false';
process.env.JWT_SECRET = randomBytes(40).toString('base64');
process.env.TOKEN_PEPPER = randomBytes(40).toString('base64');
process.env.CREDENTIAL_MASTER_KEY = randomBytes(32).toString('base64');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { default: dataSource } = await import('../apps/api/dist/database/data-source.js');
const entities = await import('../apps/api/dist/access/access.entities.js');
const { hashPassword } = await import('../apps/api/dist/security/secrets.js');
const execFileAsync = promisify(execFile);
const runId = randomUUID();
const model = 'gpt-4.1-mini-2025-04-14';
let initialized = false;
let harnessServer;
let barrierServer;
let harnessRequests = 0;
let barrierArrivals = 0;
let barrierResponses = [];

async function runWorker(actionMode, waitForBarrier = false) {
  try {
    const { stdout } = await execFileAsync(process.execPath, ['scripts/verify-round32-worker-once.mjs'], {
      cwd: root,
      env: { ...process.env, APP_ROLE: 'worker', APP_INSTANCE_ID: `round32-${randomUUID()}`,
        ONLINE_RULE_ACTION_MODE: actionMode,
        ...(waitForBarrier ? { ROUND32_BARRIER_URL: 'http://127.0.0.1:4111/start' } : {}) },
      timeout: 30_000,
    });
    return JSON.parse(stdout.trim());
  } catch (error) {
    throw new Error(`round32_worker_failed: ${error.stderr ?? ''}${error.stdout ?? ''}${error.message ?? error}`);
  }
}

try {
  await dataSource.initialize(); initialized = true;
  await dataSource.runMigrations();
  harnessServer = createServer((_request, response) => {
    harnessRequests++;
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
  });
  await new Promise((resolve, reject) => {
    harnessServer.once('error', reject);
    harnessServer.listen(4110, '127.0.0.1', resolve);
  });
  barrierServer = createServer((request, response) => {
    if (request.url !== '/start') { response.writeHead(404).end(); return; }
    barrierArrivals++;
    barrierResponses.push(response);
    if (barrierArrivals === 2) {
      clearTimeout(barrierTimeout);
      for (const pending of barrierResponses) pending.writeHead(204).end();
      barrierResponses = [];
    } else {
      var barrierTimeout = setTimeout(() => {
        for (const pending of barrierResponses) pending.writeHead(503).end();
        barrierResponses = [];
      }, 15_000);
    }
  });
  await new Promise((resolve, reject) => {
    barrierServer.once('error', reject);
    barrierServer.listen(4111, '127.0.0.1', resolve);
  });

  const manager = dataSource.manager;
  const owner = await manager.save(entities.UserEntity, manager.create(entities.UserEntity, {
    id: randomUUID(), email: `r32-${runId}@example.invalid`,
    passwordHash: await hashPassword(`R32-${randomUUID()}!Aa`), status: 'ACTIVE', systemRole: 'NONE',
  }));
  const project = await manager.save(entities.ProjectEntity, manager.create(entities.ProjectEntity, {
    id: randomUUID(), slug: `r32-${runId}`, name: `Round32 concurrent scanner ${runId.slice(0, 8)}`,
    createdBy: owner.id,
  }));
  process.env.ONLINE_RULE_HARNESS_PROJECT_ID = project.id;
  const policy = await manager.save(entities.PolicyVersionEntity, manager.create(entities.PolicyVersionEntity, {
    id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
    allowedModel: model, maxRequestsPerMinute: 100, maxConcurrency: 20, maxInputChars: 1000,
    effectiveAt: new Date(), createdBy: owner.id,
  }));
  const token = await manager.save(entities.ProjectTokenEntity, manager.create(entities.ProjectTokenEntity, {
    id: randomUUID(), projectId: project.id, name: 'round32-fixture-only', tokenDigest: randomBytes(32),
    displayPrefix: 'r32', displaySuffix: 'fixture', expiresAt: new Date(Date.now() + 600_000),
    createdBy: owner.id,
  }));

  const base = Math.floor(Date.now() / 60_000) * 60_000 - 30 * 60_000;
  for (let offset = 0; offset < 2; offset++) {
    const windowStart = new Date(base + offset * 60_000);
    const requests = [];
    for (let index = 0; index < 10; index++) {
      const failed = index < 2;
      const requestId = `r32-${runId}-${offset}-${index}`;
      requests.push(manager.create(entities.GatewayRequestEntity, {
        id: randomUUID(), requestId, projectId: project.id, projectTokenId: token.id,
        idempotencyKey: `r32-key-${offset}-${index}`,
        requestDigest: createHash('sha256').update(`${runId}:${offset}:${index}`).digest('hex'),
        model, maxOutputTokens: 16, clientRequestId: null, policyVersionId: policy.id, policyVersion: 1,
        state: failed ? 'CONFIRMED_NOT_EXECUTED' : 'EXECUTION_CONFIRMED',
        upstreamResponseId: failed ? null : `local-response-${runId}-${offset}-${index}`,
        outputText: failed ? null : 'controlled fixture',
        usage: failed ? null : { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
        errorCode: failed ? 'CONTROLLED_FAILURE_FIXTURE' : null,
      }));
    }
    await manager.save(entities.GatewayRequestEntity, requests);
    const events = requests.map(request => manager.create(entities.OnlineRuleEventEntity, {
      id: randomUUID(), operationKey: `r32-admit-${request.id}`, projectId: project.id,
      gatewayRequestId: request.id, auditEventId: null, entryRequestId: request.requestId,
      policyVersionId: policy.id, policyVersion: 1, kind: 'ADMITTED', gatewayInflight: 1, windowStart,
    }));
    for (let replay = 0; replay < 2; replay++) {
      const request = requests[replay];
      events.push(manager.create(entities.OnlineRuleEventEntity, {
        id: randomUUID(), operationKey: `r32-replay-${request.id}-${replay}`, projectId: project.id,
        gatewayRequestId: request.id, auditEventId: null, entryRequestId: `${request.requestId}-replay`,
        policyVersionId: policy.id, policyVersion: 1, kind: 'IDEMPOTENCY_REPLAY', gatewayInflight: null, windowStart,
      }));
    }
    await manager.save(entities.OnlineRuleEventEntity, events);
  }

  assert.deepEqual(await runWorker('disabled'), { processed: true });
  assert.deepEqual(await runWorker('disabled'), { processed: true });
  const assessed = await manager.find(entities.OnlineRuleWindowEntity, {
    where: { projectId: project.id }, order: { windowStart: 'ASC' },
  });
  assert.equal(assessed.length, 2);
  assert.ok(assessed.every(window => window.summary.fixed_rule?.status === 'OBSERVATION_MATCH'));
  assert.equal(await manager.count(entities.OnlineRuleActionEntity, { where: { projectId: project.id } }), 0);
  assert.equal(await manager.count(entities.ChannelStateEntity, { where: { projectId: project.id } }), 0);
  assert.equal(await manager.count(entities.AuditEventEntity, { where: { projectId: project.id,
    action: 'ONLINE_FIXED_RULE_AUTO_PAUSE' } }), 0);

  const concurrentResults = await Promise.allSettled([
    runWorker('controlled-harness-auto-pause', true),
    runWorker('controlled-harness-auto-pause', true),
  ]);
  assert.ok(concurrentResults.every(result => result.status === 'fulfilled'),
    `both workers must finish; outcomes=${JSON.stringify(concurrentResults.map(result => result.status === 'fulfilled'
      ? result.value : { error: result.reason?.message, stderr: result.reason?.stderr, stdout: result.reason?.stdout }))}`);
  const concurrent = concurrentResults.map(result => result.value);
  assert.equal(barrierArrivals, 2, 'both independent Workers must rendezvous before candidate scans start');
  assert.deepEqual(concurrent, [{ processed: false }, { processed: false }],
    'both Workers must operate after all OPEN windows are already assessed');

  const channels = await manager.findBy(entities.ChannelStateEntity, { projectId: project.id });
  const actions = await manager.findBy(entities.OnlineRuleActionEntity, { projectId: project.id,
    actionType: 'RULE_AUTO_PAUSE', outcome: 'APPLIED' });
  const audits = await manager.findBy(entities.AuditEventEntity, { projectId: project.id,
    action: 'ONLINE_FIXED_RULE_AUTO_PAUSE', outcome: 'SUCCESS' });
  assert.equal(channels.length, 1);
  assert.equal(channels[0].status, 'AUTO_PAUSED');
  assert.equal(actions.length, 1);
  assert.equal(audits.length, 1);
  const [chain] = await manager.query('SELECT verify_audit_chain($1) AS valid', [project.id]);
  assert.equal(chain.valid, true, 'audit chain verifier must accept the resulting project chain');
  assert.equal(await manager.count(entities.AutomationTaskEntity), 0);
  assert.equal(harnessRequests, 0);
  assert.equal(await manager.count(entities.GatewayRequestEntity), 20,
    'Worker candidate scans must not create gateway requests');

  assert.deepEqual(await runWorker('controlled-harness-auto-pause'), { processed: false });
  assert.equal(await manager.count(entities.OnlineRuleActionEntity, { where: { projectId: project.id,
    actionType: 'RULE_AUTO_PAUSE', outcome: 'APPLIED' } }), 1);
  assert.equal(await manager.count(entities.AuditEventEntity, { where: { projectId: project.id,
    action: 'ONLINE_FIXED_RULE_AUTO_PAUSE', outcome: 'SUCCESS' } }), 1);

  process.stdout.write(`${JSON.stringify({ evidence_id: 'EVD-32-001', run_id: runId,
    independent_worker_processes: 3, concurrent_workers_released_together: barrierArrivals === 2,
    worker_results: concurrent, windows_assessed_before_race: assessed.length,
    matching_windows: assessed.filter(window => window.summary.fixed_rule?.status === 'OBSERVATION_MATCH').length,
    channel_transitions: 1, auto_pause_action_ledger_rows: actions.length, pause_audit_rows: audits.length,
    audit_chain_valid: chain.valid, automation_tasks: 0, harness_http_requests: harnessRequests,
    gateway_requests_before_and_after: 20, repeat_scan_action_count: 1, passed: true })}\n`);
} finally {
  if (barrierServer) await new Promise(resolve => barrierServer.close(resolve));
  if (harnessServer) await new Promise(resolve => harnessServer.close(resolve));
  if (initialized) await dataSource.destroy();
}
