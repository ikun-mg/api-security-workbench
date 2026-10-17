import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

assert.equal(process.env.ROUND31_LOCAL_REGRESSION, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5443');
assert.equal(database.pathname, '/gateway_round31');
process.env.NODE_ENV = 'development';
process.env.APP_ROLE = 'api';
process.env.ONLINE_RULE_MODE = 'observe';
process.env.UPSTREAM_MODE = 'harness';
process.env.HARNESS_BASE_URL = 'http://127.0.0.1:4110';
process.env.ONLINE_RULE_ACTION_MODE = 'controlled-harness-auto-pause';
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
const ownerEmail = `r31-${runId}@example.invalid`;
let initialized = false;
let harnessServer;
let harnessRequests = 0;
let workerProcesses = 0;

async function runWorker() {
  workerProcesses++;
  const { stdout } = await execFileAsync(process.execPath, ['scripts/verify-round31-worker-once.mjs'], {
    cwd: root,
    env: { ...process.env, APP_ROLE: 'worker', APP_INSTANCE_ID: `round31-${randomUUID()}` },
    timeout: 30_000,
  });
  return JSON.parse(stdout.trim());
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
    id: randomUUID(), email: ownerEmail, passwordHash: await hashPassword(`R31-${randomUUID()}!Aa`),
    status: 'ACTIVE', systemRole: 'NONE',
  }));
  const allowedProject = await manager.save(entities.ProjectEntity, manager.create(entities.ProjectEntity, {
    id: randomUUID(), slug: `r31-allow-${runId}`, name: `Round31 allowlist fixture ${runId.slice(0, 8)}`,
    createdBy: owner.id,
  }));
  const otherProject = await manager.save(entities.ProjectEntity, manager.create(entities.ProjectEntity, {
    id: randomUUID(), slug: `r31-other-${runId}`, name: `Round31 non-allowlist fixture ${runId.slice(0, 8)}`,
    createdBy: owner.id,
  }));
  process.env.ONLINE_RULE_HARNESS_PROJECT_ID = allowedProject.id;

  async function addPolicyAndToken(project, prefix) {
    const policy = await manager.save(entities.PolicyVersionEntity, manager.create(entities.PolicyVersionEntity, {
      id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
      allowedModel: model, maxRequestsPerMinute: 100, maxConcurrency: 20, maxInputChars: 1000,
      effectiveAt: new Date(), createdBy: owner.id,
    }));
    const token = await manager.save(entities.ProjectTokenEntity, manager.create(entities.ProjectTokenEntity, {
      id: randomUUID(), projectId: project.id, name: `${prefix}-fixture-only`, tokenDigest: randomBytes(32),
      displayPrefix: prefix, displaySuffix: 'fixture', expiresAt: new Date(Date.now() + 600_000),
      createdBy: owner.id,
    }));
    return { policy, token };
  }
  const allowed = await addPolicyAndToken(allowedProject, 'r31a');
  const other = await addPolicyAndToken(otherProject, 'r31b');
  const base = Math.floor(Date.now() / 60_000) * 60_000 - 30 * 60_000;

  async function insertMatchingWindow(project, policy, token, offset, label) {
    const windowStart = new Date(base + offset * 60_000);
    const requests = [];
    for (let index = 0; index < 10; index++) {
      const failed = index < 2;
      const requestId = `r31-${runId}-${label}-${offset}-${index}`;
      requests.push(manager.create(entities.GatewayRequestEntity, {
        id: randomUUID(), requestId, projectId: project.id, projectTokenId: token.id,
        idempotencyKey: `r31-key-${label}-${offset}-${index}`,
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
      id: randomUUID(), operationKey: `r31-admit-${request.id}`, projectId: project.id,
      gatewayRequestId: request.id, auditEventId: null, entryRequestId: request.requestId,
      policyVersionId: policy.id, policyVersion: 1, kind: 'ADMITTED', gatewayInflight: 1, windowStart,
    }));
    for (let replay = 0; replay < 2; replay++) {
      const request = requests[replay];
      events.push(manager.create(entities.OnlineRuleEventEntity, {
        id: randomUUID(), operationKey: `r31-replay-${request.id}-${replay}`, projectId: project.id,
        gatewayRequestId: request.id, auditEventId: null, entryRequestId: `${request.requestId}-replay`,
        policyVersionId: policy.id, policyVersion: 1, kind: 'IDEMPOTENCY_REPLAY', gatewayInflight: null, windowStart,
      }));
    }
    await manager.save(entities.OnlineRuleEventEntity, events);
  }

  await insertMatchingWindow(allowedProject, allowed.policy, allowed.token, 0, 'allow-a');
  await insertMatchingWindow(allowedProject, allowed.policy, allowed.token, 1, 'allow-b');
  await insertMatchingWindow(otherProject, other.policy, other.token, 2, 'other-a');
  await insertMatchingWindow(otherProject, other.policy, other.token, 3, 'other-b');
  const seededGatewayRequests = await manager.count(entities.GatewayRequestEntity);
  assert.equal(seededGatewayRequests, 40);

  let processed = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    const result = await runWorker();
    if (!result.processed) break;
    processed++;
  }
  assert.equal(processed, 4, 'all four source windows must be assessed by the real Worker');

  const windows = await manager.find(entities.OnlineRuleWindowEntity, {
    where: [{ projectId: allowedProject.id }, { projectId: otherProject.id }],
    order: { windowStart: 'ASC' },
  });
  assert.equal(windows.length, 4);
  for (const window of windows) {
    assert.equal(window.summary.fixed_rule?.version, 'fixed-online-v1');
    assert.equal(window.summary.fixed_rule?.status, 'OBSERVATION_MATCH');
    assert.ok(window.sourceHash);
  }
  assert.deepEqual(new Set(windows.map(window => window.projectId)), new Set([allowedProject.id, otherProject.id]));

  const allowedActions = await manager.findBy(entities.OnlineRuleActionEntity, {
    projectId: allowedProject.id, actionType: 'RULE_AUTO_PAUSE', outcome: 'APPLIED',
  });
  const otherActions = await manager.findBy(entities.OnlineRuleActionEntity, { projectId: otherProject.id });
  assert.equal(allowedActions.length, 1, 'allowlisted project should receive exactly one pause action');
  assert.equal(otherActions.length, 0, 'non-allowlisted project must never enter the action ledger');
  assert.equal(await manager.count(entities.ChannelStateEntity, { where: { projectId: allowedProject.id,
    status: 'AUTO_PAUSED', lastReason: 'ONLINE_FIXED_RULE_CONFIRMED' } }), 1);
  assert.equal(await manager.count(entities.ChannelStateEntity, { where: { projectId: otherProject.id } }), 0,
    'non-allowlisted project must not acquire or mutate a channel row');
  assert.equal(await manager.count(entities.AuditEventEntity, { where: { projectId: allowedProject.id,
    action: 'ONLINE_FIXED_RULE_AUTO_PAUSE', outcome: 'SUCCESS' } }), 1);
  assert.equal(await manager.count(entities.AuditEventEntity, { where: { projectId: otherProject.id,
    action: 'ONLINE_FIXED_RULE_AUTO_PAUSE' } }), 0, 'non-allowlisted project must have no pause audit');
  assert.equal(await manager.count(entities.AutomationTaskEntity), 0);
  assert.equal(harnessRequests, 0);
  assert.equal(await manager.count(entities.GatewayRequestEntity), seededGatewayRequests,
    'candidate scanning must not create gateway requests');

  await runWorker();
  assert.equal(await manager.count(entities.OnlineRuleActionEntity, { where: { projectId: allowedProject.id,
    actionType: 'RULE_AUTO_PAUSE', outcome: 'APPLIED' } }), 1, 'repeated scanning must remain idempotent');
  assert.equal(await manager.count(entities.OnlineRuleActionEntity, { where: { projectId: otherProject.id } }), 0);

  process.stdout.write(`${JSON.stringify({ evidence_id: 'EVD-31-001', run_id: runId,
    worker_processes: workerProcesses, windows_assessed: windows.length, matching_windows_allowlisted: 2,
    matching_windows_non_allowlisted: 2, allowlisted_pause_actions: allowedActions.length,
    non_allowlisted_actions: otherActions.length, allowlisted_pause_audits: 1,
    non_allowlisted_pause_audits: 0, allowlisted_auto_paused_channels: 1,
    non_allowlisted_channel_rows: 0, automation_tasks: 0, harness_http_requests: harnessRequests,
    gateway_requests_before_and_after: seededGatewayRequests, repeated_scan_actions: 1, passed: true })}\n`);
} finally {
  if (harnessServer) await new Promise(resolve => harnessServer.close(resolve));
  if (initialized) await dataSource.destroy();
}
