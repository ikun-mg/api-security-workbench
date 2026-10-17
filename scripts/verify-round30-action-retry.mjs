import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

assert.equal(process.env.ROUND30_LOCAL_REGRESSION, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5442');
assert.equal(database.pathname, '/gateway_round30');
process.env.NODE_ENV = 'development';
process.env.APP_ROLE = 'api';
process.env.ONLINE_RULE_MODE = 'observe';
process.env.UPSTREAM_MODE = 'harness';
process.env.HARNESS_BASE_URL = 'http://127.0.0.1:4110';
process.env.ONLINE_RULE_ACTION_MODE = 'disabled';
process.env.ONLINE_RULE_HARNESS_PROJECT_ID = '11111111-1111-4111-8111-111111111111';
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
const projectOwnerEmail = `r30-${runId}@example.invalid`;
let harnessServer;
let initialized = false;
let harnessRequests = 0;
let workerProcesses = 0;

async function runWorker(actionMode = 'controlled-harness-auto-pause') {
  workerProcesses++;
  const { stdout } = await execFileAsync(process.execPath, ['scripts/verify-round30-worker-once.mjs'], {
    cwd: root,
    env: { ...process.env, APP_ROLE: 'worker', APP_INSTANCE_ID: `round30-${randomUUID()}`,
      ONLINE_RULE_ACTION_MODE: actionMode },
    timeout: 30_000,
  });
  return JSON.parse(stdout.trim());
}

async function runWorkerExpectFailure() {
  try {
    await runWorker();
  } catch (error) {
    const detail = `${error.stderr ?? ''}${error.message ?? ''}`;
    assert.match(detail, /round30_injected_pause_audit_failure/);
    return true;
  }
  assert.fail('injected action transaction failure was not observed by the Worker process');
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

  const manager = dataSource.manager;
  const owner = await manager.save(entities.UserEntity, manager.create(entities.UserEntity, {
    id: randomUUID(), email: projectOwnerEmail, passwordHash: await hashPassword(`R30-${randomUUID()}!Aa`),
    status: 'ACTIVE', systemRole: 'NONE',
  }));
  const project = await manager.save(entities.ProjectEntity, manager.create(entities.ProjectEntity, {
    id: randomUUID(), slug: `r30-${runId}`, name: `Round30 action recovery ${runId.slice(0, 8)}`, createdBy: owner.id,
  }));
  process.env.ONLINE_RULE_HARNESS_PROJECT_ID = project.id;
  const policy = await manager.save(entities.PolicyVersionEntity, manager.create(entities.PolicyVersionEntity, {
    id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses', allowedModel: model,
    maxRequestsPerMinute: 100, maxConcurrency: 20, maxInputChars: 1000, effectiveAt: new Date(), createdBy: owner.id,
  }));
  const token = await manager.save(entities.ProjectTokenEntity, manager.create(entities.ProjectTokenEntity, {
    id: randomUUID(), projectId: project.id, name: 'round30-fixture-only', tokenDigest: randomBytes(32),
    displayPrefix: 'r30', displaySuffix: 'fixture', expiresAt: new Date(Date.now() + 600_000), createdBy: owner.id,
  }));
  const base = Math.floor(Date.now() / 60_000) * 60_000 - 30 * 60_000;

  async function insertMatchingWindow(offset, label) {
    const windowStart = new Date(base + offset * 60_000);
    const requests = [];
    for (let index = 0; index < 10; index++) {
      const failed = index < 2;
      const requestId = `r30-${runId}-${label}-${offset}-${index}`;
      requests.push(manager.create(entities.GatewayRequestEntity, {
        id: randomUUID(), requestId, projectId: project.id, projectTokenId: token.id,
        idempotencyKey: `r30-key-${label}-${offset}-${index}`,
        requestDigest: createHash('sha256').update(`${runId}:${label}:${offset}:${index}`).digest('hex'),
        model, maxOutputTokens: 16, clientRequestId: null, policyVersionId: policy.id, policyVersion: 1,
        state: failed ? 'CONFIRMED_NOT_EXECUTED' : 'EXECUTION_CONFIRMED',
        upstreamResponseId: failed ? null : `local-response-${runId}-${label}-${offset}-${index}`,
        outputText: failed ? null : 'controlled fixture',
        usage: failed ? null : { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
        errorCode: failed ? 'CONTROLLED_FAILURE_FIXTURE' : null,
      }));
    }
    await manager.save(entities.GatewayRequestEntity, requests);
    const events = requests.map(request => manager.create(entities.OnlineRuleEventEntity, {
      id: randomUUID(), operationKey: `r30-admit-${request.id}`, projectId: project.id,
      gatewayRequestId: request.id, auditEventId: null, entryRequestId: request.requestId,
      policyVersionId: policy.id, policyVersion: 1, kind: 'ADMITTED', gatewayInflight: 1, windowStart,
    }));
    for (let replay = 0; replay < 2; replay++) {
      const request = requests[replay];
      events.push(manager.create(entities.OnlineRuleEventEntity, {
        id: randomUUID(), operationKey: `r30-replay-${request.id}-${replay}`, projectId: project.id,
        gatewayRequestId: request.id, auditEventId: null, entryRequestId: `${request.requestId}-replay`,
        policyVersionId: policy.id, policyVersion: 1, kind: 'IDEMPOTENCY_REPLAY', gatewayInflight: null, windowStart,
      }));
    }
    await manager.save(entities.OnlineRuleEventEntity, events);
    const window = await manager.save(entities.OnlineRuleWindowEntity, manager.create(entities.OnlineRuleWindowEntity, {
      id: randomUUID(), projectId: project.id, policyVersionId: policy.id, windowStart,
      ruleVersion: 'online-observer-v0', status: 'OPEN', summary: {}, qualityCodes: [],
      sourceHash: null, assessedAt: null, lastVerifiedAt: null,
    }));
    return { window, firstFailureId: requests[0].id };
  }

  const nonAdjacent = [await insertMatchingWindow(0, 'nonadjacent-a'), await insertMatchingWindow(2, 'nonadjacent-b')];
  const stalePair = [await insertMatchingWindow(4, 'stale-a'), await insertMatchingWindow(5, 'stale-b')];
  const retryPair = [await insertMatchingWindow(7, 'retry-a'), await insertMatchingWindow(8, 'retry-b')];
  const allWindows = [...nonAdjacent, ...stalePair, ...retryPair];

  // Assessment runs while the action switch is disabled: windows become durable, but no action search or write is allowed.
  for (let index = 0; index < allWindows.length; index++) assert.deepEqual(await runWorker('disabled'), { processed: true });
  assert.equal(await manager.count(entities.ChannelStateEntity, { where: { projectId: project.id } }), 0);
  assert.equal(await manager.count(entities.OnlineRuleActionEntity, { where: { projectId: project.id } }), 0);
  const evaluated = await manager.find(entities.OnlineRuleWindowEntity, { where: { projectId: project.id } });
  assert.equal(evaluated.length, 6);
  assert.ok(evaluated.every(window => window.summary.fixed_rule?.status === 'OBSERVATION_MATCH'));

  // Change an authoritative source after evaluation. The candidate scanner must detect stale hash and fail closed.
  await manager.update(entities.GatewayRequestEntity, { id: stalePair[0].firstFailureId }, { state: 'EXECUTION_CONFIRMED' });
  await manager.query(`CREATE FUNCTION round30_fail_pause_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.action='ONLINE_FIXED_RULE_AUTO_PAUSE' THEN RAISE EXCEPTION 'round30_injected_pause_audit_failure'; END IF;
      RETURN NEW;
    END $$`);
  await manager.query(`CREATE TRIGGER round30_fail_pause_audit BEFORE INSERT ON audit_events
    FOR EACH ROW EXECUTE FUNCTION round30_fail_pause_audit()`);

  await runWorkerExpectFailure();
  await manager.query('DROP TRIGGER round30_fail_pause_audit ON audit_events');
  await manager.query('DROP FUNCTION round30_fail_pause_audit()');

  const staleAfterFailure = await manager.findOneByOrFail(entities.OnlineRuleWindowEntity, { id: stalePair[0].window.id });
  assert.equal(staleAfterFailure.status, 'LATE_REVISION');
  const retryWindow = await manager.findOneByOrFail(entities.OnlineRuleWindowEntity, { id: retryPair[1].window.id });
  assert.ok(['COMPLETE', 'INSUFFICIENT_EVIDENCE'].includes(retryWindow.status),
    'action audit failure must not change the already committed observation window');
  assert.equal(await manager.count(entities.OnlineRuleActionEntity, { where: { projectId: project.id } }), 0,
    'channel update and action ledger must roll back when audit insertion fails');
  assert.equal(await manager.count(entities.AuditEventEntity, { where: { projectId: project.id,
    action: 'ONLINE_FIXED_RULE_AUTO_PAUSE' } }), 0);
  const channelStatesAfterFailure = await manager.count(entities.ChannelStateEntity, { where: { projectId: project.id } });
  assert.equal(channelStatesAfterFailure, 0);
  assert.equal(await manager.count(entities.AutomationTaskEntity, { where: { projectId: project.id } }), 0);

  // This is a new operating-system process, and there are no OPEN windows left to claim.
  const restarted = await runWorker('controlled-harness-auto-pause');
  assert.deepEqual(restarted, { processed: false });
  const channel = await manager.findOneByOrFail(entities.ChannelStateEntity, { projectId: project.id });
  assert.equal(channel.status, 'AUTO_PAUSED');
  assert.equal(channel.lastReason, 'ONLINE_FIXED_RULE_CONFIRMED');
  const appliedActions = await manager.findBy(entities.OnlineRuleActionEntity, { projectId: project.id,
    actionType: 'RULE_AUTO_PAUSE', outcome: 'APPLIED' });
  assert.equal(appliedActions.length, 1);
  assert.equal(appliedActions[0].secondWindowId, retryPair[1].window.id);
  const audits = await manager.findBy(entities.AuditEventEntity, { projectId: project.id,
    action: 'ONLINE_FIXED_RULE_AUTO_PAUSE', outcome: 'SUCCESS' });
  assert.equal(audits.length, 1);

  await runWorker('controlled-harness-auto-pause');
  assert.equal(await manager.count(entities.OnlineRuleActionEntity, { where: { projectId: project.id,
    actionType: 'RULE_AUTO_PAUSE', outcome: 'APPLIED' } }), 1, 'later Worker scan must be idempotent');
  assert.equal(await manager.count(entities.ChannelStateEntity, { where: { projectId: project.id } }), 1);
  assert.equal(harnessRequests, 0);
  assert.equal(await manager.count(entities.GatewayRequestEntity, { where: { projectId: project.id } }), 60,
    'Worker recovery scan must not create gateway calls');

  process.stdout.write(`${JSON.stringify({ evidence_id: 'EVD-30-001', run_id: runId,
    worker_processes: workerProcesses, windows_assessed: allWindows.length, disabled_mode_actions: 0,
    nonadjacent_windows_action_count: 0, stale_pair_status: staleAfterFailure.status,
    first_action_transaction_failed: true, channel_states_after_failed_transaction: channelStatesAfterFailure,
    retry_worker_claimed_open_window: restarted.processed, retry_found_durable_pair: true,
    auto_pause_actions_after_retry: appliedActions.length, pause_audits_after_retry: audits.length,
    repeated_restart_action_count: 1, automation_tasks_created: 0,
    harness_http_requests: harnessRequests, gateway_requests_created_by_workers: 0, passed: true })}\n`);
} finally {
  if (harnessServer) await new Promise(resolve => harnessServer.close(resolve));
  if (initialized) await dataSource.destroy();
}
