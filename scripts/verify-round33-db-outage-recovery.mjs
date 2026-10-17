import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

assert.equal(process.env.ROUND33_LOCAL_REGRESSION, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5445');
assert.equal(database.pathname, '/gateway_round33');
const container = process.env.ROUND33_DB_CONTAINER;
assert.equal(container, 'api-security-round33-db');
process.env.NODE_ENV = 'development';
process.env.APP_ROLE = 'api';
process.env.ONLINE_RULE_MODE = 'observe';
process.env.UPSTREAM_MODE = 'harness';
process.env.HARNESS_BASE_URL = 'http://127.0.0.1:4112';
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
let outageServer;
let harnessRequests = 0;
let outageInjected = false;

async function runWorker(actionMode, waitForOutage = false) {
  try {
    const { stdout } = await execFileAsync(process.execPath, ['scripts/verify-round33-worker-once.mjs'], {
      cwd: root,
      env: { ...process.env, APP_ROLE: 'worker', APP_INSTANCE_ID: `round33-${randomUUID()}`,
        ONLINE_RULE_ACTION_MODE: actionMode,
        ...(waitForOutage ? { ROUND33_BARRIER_URL: 'http://127.0.0.1:4113/outage' } : {}) },
      timeout: 20_000,
    });
    return JSON.parse(stdout.trim());
  } catch (error) {
    return { failed: true, message: String(error.stderr ?? error.message ?? error) };
  }
}

async function waitForDatabase() {
  let lastError;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const rows = await dataSource.query('SELECT 1 AS ready');
      if (Number(rows[0]?.ready) === 1) return;
    } catch (error) { lastError = error; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`database_did_not_recover: ${lastError instanceof Error ? lastError.name : 'unknown'}`);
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
    harnessServer.listen(4112, '127.0.0.1', resolve);
  });
  outageServer = createServer(async (request, response) => {
    if (request.url !== '/outage' || outageInjected) { response.writeHead(409).end(); return; }
    try {
      const { stdout } = await execFileAsync('docker', ['pause', container], { timeout: 10_000 });
      assert.ok(stdout.toLowerCase().includes(container));
      outageInjected = true;
      response.writeHead(204).end();
    } catch (error) {
      response.writeHead(500).end(String(error.message ?? error));
    }
  });
  await new Promise((resolve, reject) => {
    outageServer.once('error', reject);
    outageServer.listen(4113, '127.0.0.1', resolve);
  });

  const manager = dataSource.manager;
  const owner = await manager.save(entities.UserEntity, manager.create(entities.UserEntity, {
    id: randomUUID(), email: `r33-${runId}@example.invalid`,
    passwordHash: await hashPassword(`R33-${randomUUID()}!Aa`), status: 'ACTIVE', systemRole: 'NONE',
  }));
  const project = await manager.save(entities.ProjectEntity, manager.create(entities.ProjectEntity, {
    id: randomUUID(), slug: `r33-${runId}`, name: `Round33 outage recovery ${runId.slice(0, 8)}`,
    createdBy: owner.id,
  }));
  process.env.ONLINE_RULE_HARNESS_PROJECT_ID = project.id;
  const policy = await manager.save(entities.PolicyVersionEntity, manager.create(entities.PolicyVersionEntity, {
    id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
    allowedModel: model, maxRequestsPerMinute: 100, maxConcurrency: 20, maxInputChars: 1000,
    effectiveAt: new Date(), createdBy: owner.id,
  }));
  const token = await manager.save(entities.ProjectTokenEntity, manager.create(entities.ProjectTokenEntity, {
    id: randomUUID(), projectId: project.id, name: 'round33-fixture-only', tokenDigest: randomBytes(32),
    displayPrefix: 'r33', displaySuffix: 'fixture', expiresAt: new Date(Date.now() + 600_000),
    createdBy: owner.id,
  }));

  const base = Math.floor(Date.now() / 60_000) * 60_000 - 30 * 60_000;
  for (let offset = 0; offset < 2; offset++) {
    const windowStart = new Date(base + offset * 60_000);
    const requests = [];
    for (let index = 0; index < 10; index++) {
      const failed = index < 2;
      const requestId = `r33-${runId}-${offset}-${index}`;
      requests.push(manager.create(entities.GatewayRequestEntity, {
        id: randomUUID(), requestId, projectId: project.id, projectTokenId: token.id,
        idempotencyKey: `r33-key-${offset}-${index}`,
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
      id: randomUUID(), operationKey: `r33-admit-${request.id}`, projectId: project.id,
      gatewayRequestId: request.id, auditEventId: null, entryRequestId: request.requestId,
      policyVersionId: policy.id, policyVersion: 1, kind: 'ADMITTED', gatewayInflight: 1, windowStart,
    }));
    for (let replay = 0; replay < 2; replay++) {
      const request = requests[replay];
      events.push(manager.create(entities.OnlineRuleEventEntity, {
        id: randomUUID(), operationKey: `r33-replay-${request.id}-${replay}`, projectId: project.id,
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
  assert.equal(await manager.count(entities.ChannelStateEntity, { where: { projectId: project.id } }), 0);
  assert.equal(await manager.count(entities.OnlineRuleActionEntity, { where: { projectId: project.id } }), 0);

  const interruptedWorker = await runWorker('controlled-harness-auto-pause', true);
  assert.equal(outageInjected, true, 'only the test-owned PostgreSQL container was paused');
  assert.equal(interruptedWorker.failed, true, 'Worker must not report success when PostgreSQL is unavailable');
  assert.ok(interruptedWorker.message.includes('database_connected'), 'worker connected before injected outage');
  assert.ok(interruptedWorker.message.includes('database_paused'), 'worker was released only after container pause completed');
  await execFileAsync('docker', ['unpause', container], { timeout: 10_000 });
  await waitForDatabase();

  const outageChannels = await manager.findBy(entities.ChannelStateEntity, { projectId: project.id });
  const outageActions = await manager.findBy(entities.OnlineRuleActionEntity, { projectId: project.id });
  const outageAudits = await manager.findBy(entities.AuditEventEntity, { projectId: project.id,
    action: 'ONLINE_FIXED_RULE_AUTO_PAUSE' });
  assert.equal(outageChannels.length, 0, 'no partial channel write may survive database outage');
  assert.equal(outageActions.length, 0, 'no partial action ledger may survive database outage');
  assert.equal(outageAudits.length, 0, 'no partial audit may survive database outage');

  const recoveredWorker = await runWorker('controlled-harness-auto-pause');
  assert.deepEqual(recoveredWorker, { processed: false });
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
  assert.equal(chain.valid, true);
  assert.deepEqual(await runWorker('controlled-harness-auto-pause'), { processed: false });
  assert.equal(await manager.count(entities.OnlineRuleActionEntity, { where: { projectId: project.id,
    actionType: 'RULE_AUTO_PAUSE', outcome: 'APPLIED' } }), 1);
  assert.equal(await manager.count(entities.AuditEventEntity, { where: { projectId: project.id,
    action: 'ONLINE_FIXED_RULE_AUTO_PAUSE', outcome: 'SUCCESS' } }), 1);
  assert.equal(await manager.count(entities.AutomationTaskEntity), 0);
  assert.equal(await manager.count(entities.GatewayRequestEntity), 20);
  assert.equal(harnessRequests, 0);

  process.stdout.write(`${JSON.stringify({ evidence_id: 'EVD-33-001', run_id: runId,
    assessed_matching_windows: assessed.length, database_paused_after_worker_connect: outageInjected,
    worker_failed_during_outage: interruptedWorker.failed, partial_channel_writes_during_outage: outageChannels.length,
    partial_action_rows_during_outage: outageActions.length, partial_audit_rows_during_outage: outageAudits.length,
    recovered_worker_processed_new_window: recoveredWorker.processed, channel_transitions: 1,
    auto_pause_action_ledger_rows: actions.length, pause_audit_rows: audits.length,
    audit_chain_valid: chain.valid, repeat_scan_action_count: 1, automation_tasks: 0,
    harness_http_requests: harnessRequests, gateway_requests_before_and_after: 20, passed: true })}\n`);
} finally {
  try { await execFileAsync('docker', ['unpause', container], { timeout: 5_000 }); } catch { /* best-effort safety recovery for test-owned container */ }
  if (outageServer) await new Promise(resolve => outageServer.close(resolve));
  if (harnessServer) await new Promise(resolve => harnessServer.close(resolve));
  if (initialized) await dataSource.destroy();
}
