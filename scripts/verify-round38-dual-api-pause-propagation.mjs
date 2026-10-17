import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

assert.equal(process.env.ROUND38_LOCAL_REGRESSION, '1');
const databaseUrl = process.env.DATABASE_URL ?? '';
const database = new URL(databaseUrl);
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5448');
assert.equal(database.pathname, '/gateway_round38');
const authorityOutageExtension = process.env.ROUND39_AUTHORITY_OUTAGE_EXTENSION === '1';
const expectedDbContainer = authorityOutageExtension ? 'api-security-round39-db' : 'api-security-round38-db';
assert.equal(process.env.CONTROLLED_TEST_DB_CONTAINER, expectedDbContainer);
if (authorityOutageExtension) assert.equal(process.env.ROUND39_LOCAL_REGRESSION, '1');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const container = expectedDbContainer;
const tokenPepper = randomBytes(40).toString('base64');
const baseEnv = {
  ...process.env,
  NODE_ENV: 'development', APP_ROLE: 'api', HOST: '127.0.0.1',
  DATABASE_ENABLED: 'true', DATABASE_URL: databaseUrl, DATABASE_SSL: 'false',
  JWT_SECRET: randomBytes(40).toString('base64'), TOKEN_PEPPER: tokenPepper,
  CREDENTIAL_MASTER_KEY: randomBytes(32).toString('base64'),
  BOOTSTRAP_ENABLED: 'false', ALLOW_INSECURE_LOCAL_DEFAULTS: 'true',
  UPSTREAM_MODE: 'harness', HARNESS_BASE_URL: 'http://127.0.0.1:4128',
  ONLINE_RULE_MODE: 'observe', ONLINE_RULE_ACTION_MODE: 'disabled',
  ONLINE_RULE_HARNESS_PROJECT_ID: '',
  ROUND38_LOCAL_REGRESSION: '1',
};
const harnessControlToken = randomBytes(32).toString('base64url');
const execFileAsync = promisify(execFile);
const runId = randomUUID();
const model = 'gpt-4.1-mini-2025-04-14';
const rawProjectToken = `prj_${randomBytes(32).toString('base64url')}`;
const rawUnlistedToken = `prj_${randomBytes(32).toString('base64url')}`;
Object.assign(process.env, {
  NODE_ENV: 'development', APP_ROLE: 'api', DATABASE_ENABLED: 'true', DATABASE_URL: databaseUrl,
  DATABASE_SSL: 'false', JWT_SECRET: baseEnv.JWT_SECRET, TOKEN_PEPPER: tokenPepper,
  CREDENTIAL_MASTER_KEY: randomBytes(32).toString('base64'), BOOTSTRAP_ENABLED: 'false',
  ALLOW_INSECURE_LOCAL_DEFAULTS: 'true', UPSTREAM_MODE: 'harness', HARNESS_BASE_URL: 'http://127.0.0.1:4128',
  ONLINE_RULE_MODE: 'observe', ONLINE_RULE_ACTION_MODE: 'disabled', ONLINE_RULE_HARNESS_PROJECT_ID: '',
});
delete process.env.ONLINE_RULE_HARNESS_PROJECT_ID;
const apiChildren = [];
let harnessChild;
let barrierServer;
let initialized = false;
let harnessRequests = 0;
let barrierArrivals = 0;
let barrierResponses = [];
let barrierTimer;
let dbPausedByTest = false;

const { default: dataSource } = await import('../apps/api/dist/database/data-source.js');
const entities = await import('../apps/api/dist/access/access.entities.js');
const { tokenDigest, hashPassword } = await import('../apps/api/dist/security/secrets.js');

function startProcess(command, args, env) {
  const child = spawn(command, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  child.on('error', error => { output += `\nspawn_error=${error.message}`; });
  child.on('exit', (code, signal) => { output += `\nprocess_exit=${code ?? 'null'} signal=${signal ?? 'none'}`; });
  child.round38Output = () => output;
  return child;
}

async function waitFor(url, predicate = response => response.status === 200) {
  let last;
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_500) });
      const body = await response.json();
      if (predicate(response, body)) return { response, body };
      last = `${response.status}:${JSON.stringify(body)}`;
    } catch (error) { last = error instanceof Error ? error.name : 'unknown'; }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`endpoint_timeout ${url} last=${last}`);
}

async function waitApiReady(port) {
  const childIndex = port === 3048 ? 0 : 1;
  try {
    let last = 'not_checked';
    for (let attempt = 0; attempt < 300; attempt++) {
      const child = apiChildren[childIndex];
      if (child?.exitCode !== null) {
        throw new Error(`api_child_exited port=${port} code=${child.exitCode}\n${child.round38Output()}`);
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/v1/health/ready`, { signal: AbortSignal.timeout(1_500) });
        const body = await response.json();
        if (response.status === 200 && body.status === 'ready') return { response, body };
        last = `${response.status}:${JSON.stringify(body)}`;
      } catch (error) { last = error instanceof Error ? error.name : 'unknown'; }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error(`api_readiness_timeout port=${port} last=${last}`);
  } catch (error) {
    throw new Error(`${error.message}\napi_child_port=${port}\n${apiChildren[childIndex]?.round38Output() ?? 'missing child'}`);
  }
}

async function callGateway(port, clientRequestId, key) {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/gateway/responses`, {
    method: 'POST', signal: AbortSignal.timeout(8_000),
    headers: { authorization: `Bearer ${rawProjectToken}`, 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify({ model, input: `round38 safe ${clientRequestId}`, max_output_tokens: 16,
      client_request_id: clientRequestId }),
  });
  return { status: response.status, body: await response.json() };
}

async function harnessRecords(clientRequestId) {
  const response = await fetch(`http://127.0.0.1:4128/_control/clients/${clientRequestId}`, {
    headers: { authorization: `Bearer ${harnessControlToken}` }, signal: AbortSignal.timeout(3_000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

async function runWorker(actionMode, allowlistedProjectId, waitForBarrier = false) {
  const env = {
    ...baseEnv, APP_ROLE: 'worker', APP_INSTANCE_ID: `round38-${randomUUID()}`,
    ONLINE_RULE_ACTION_MODE: actionMode,
    ...(actionMode === 'controlled-harness-auto-pause'
      ? { ONLINE_RULE_HARNESS_PROJECT_ID: allowlistedProjectId } : {}),
    ...(waitForBarrier ? { ROUND38_BARRIER_URL: 'http://127.0.0.1:4129/start' } : {}),
  };
  try {
    const { stdout } = await execFileAsync(process.execPath, ['scripts/verify-round38-worker-once.mjs'], {
      cwd: root, env, timeout: 30_000,
    });
    return JSON.parse(stdout.trim());
  } catch (error) {
    throw new Error(`round38_worker_failed: ${error.stderr ?? ''}${error.stdout ?? ''}${error.message ?? error}`);
  }
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([new Promise(resolve => child.once('exit', resolve)),
    new Promise(resolve => setTimeout(resolve, 5_000))]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

try {
  await dataSource.initialize(); initialized = true;
  await dataSource.runMigrations();

  harnessChild = startProcess(process.execPath, ['apps/harness/dist/server.js'], {
    ...baseEnv, HARNESS_HOST: '127.0.0.1', HARNESS_PORT: '4128', HARNESS_CONTROL_TOKEN: harnessControlToken,
  });
  await waitFor('http://127.0.0.1:4128/health/ready',
    (response, body) => response.status === 200 && body.status === 'ready');

  barrierServer = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/start') { response.writeHead(404).end(); return; }
    barrierArrivals++;
    barrierResponses.push(response);
    if (barrierArrivals === 2) {
      clearTimeout(barrierTimer);
      for (const pending of barrierResponses) pending.writeHead(204).end();
      barrierResponses = [];
    } else {
      barrierTimer = setTimeout(() => {
        for (const pending of barrierResponses) pending.writeHead(503).end();
        barrierResponses = [];
      }, 15_000);
    }
  });
  await new Promise((resolve, reject) => {
    barrierServer.once('error', reject);
    barrierServer.listen(4129, '127.0.0.1', resolve);
  });

  for (const [port, instance] of [[3048, 'round38-api-a'], [3049, 'round38-api-b']]) {
    apiChildren.push(startProcess(process.execPath, ['scripts/verify-round38-api-once.mjs'], {
      ...baseEnv, PORT: String(port), APP_INSTANCE_ID: instance,
    }));
  }
  await Promise.all([3048, 3049].map(waitApiReady));

  const manager = dataSource.manager;
  const ownerId = randomUUID();
  const owner = await manager.save(entities.UserEntity, manager.create(entities.UserEntity, {
    id: ownerId, email: `r38-${runId}@example.invalid`, passwordHash: await hashPassword(`R38-${randomUUID()}!Aa`),
    status: 'ACTIVE', systemRole: 'NONE',
  }));

  async function createProject(label) {
    const projectId = randomUUID();
    const policyId = randomUUID();
    await manager.save(entities.ProjectEntity, manager.create(entities.ProjectEntity, {
      id: projectId, slug: `r38-${label}-${randomUUID().slice(0, 8)}`, name: `Round38 ${label} ${runId.slice(0, 8)}`,
      createdBy: owner.id,
    }));
    await manager.save(entities.UpstreamServiceEntity, manager.create(entities.UpstreamServiceEntity, {
      id: randomUUID(), projectId, kind: 'OPENAI_RESPONSES', baseUrl: 'http://127.0.0.1:4128',
      allowedModel: model, status: 'ACTIVE', updatedBy: owner.id,
    }));
    await manager.save(entities.PolicyVersionEntity, manager.create(entities.PolicyVersionEntity, {
      id: policyId, projectId, version: 1, allowedEndpoint: '/v1/responses', allowedModel: model,
      maxRequestsPerMinute: 100, maxConcurrency: 20, maxInputChars: 1_000,
      effectiveAt: new Date(), createdBy: owner.id,
    }));
    await manager.save(entities.ChannelStateEntity, manager.create(entities.ChannelStateEntity, {
      id: randomUUID(), projectId, status: 'ACTIVE', consecutiveFailures: 0, probeAttempts: 0, lastReason: null,
    }));
    const rawToken = label === 'allowlisted' ? rawProjectToken : rawUnlistedToken;
    const token = await manager.save(entities.ProjectTokenEntity, manager.create(entities.ProjectTokenEntity, {
      id: randomUUID(), projectId, name: `round38-${label}-fixture`,
      tokenDigest: tokenDigest(rawToken, tokenPepper), displayPrefix: 'r38', displaySuffix: 'fixture',
      expiresAt: new Date(Date.now() + 600_000), createdBy: owner.id,
    }));
    return { id: projectId, policyId, tokenId: token.id };
  }

  const allowlisted = await createProject('allowlisted');
  const unlisted = await createProject('unlisted');

  const baselineIds = [`round38-before-a-${runId}`, `round38-before-b-${runId}`];
  const baseline = await Promise.all([
    callGateway(3048, baselineIds[0], `r38-before-a-${runId}`),
    callGateway(3049, baselineIds[1], `r38-before-b-${runId}`),
  ]);
  assert.ok(baseline.every(result => result.status === 200 && result.body.status === 'execution_confirmed'),
    `both API instances must send a normal call before pause, got=${JSON.stringify(baseline)}`);
  assert.deepEqual(await Promise.all(baselineIds.map(harnessRecords)).then(rows => rows.map(row => row.length)), [1, 1]);

  const base = Math.floor(Date.now() / 60_000) * 60_000 - 30 * 60_000;
  async function seedMatchingWindows(project, prefix) {
    for (let offset = 0; offset < 2; offset++) {
      const windowStart = new Date(base + offset * 60_000);
      const requests = [];
      for (let index = 0; index < 10; index++) {
        const failed = index < 2;
        const requestId = `${prefix}-${runId}-${offset}-${index}`;
        requests.push(manager.create(entities.GatewayRequestEntity, {
          id: randomUUID(), requestId, projectId: project.id, projectTokenId: project.tokenId,
          idempotencyKey: `r38-key-${prefix}-${offset}-${index}`,
          requestDigest: createHash('sha256').update(`${runId}:${prefix}:${offset}:${index}`).digest('hex'),
          model, maxOutputTokens: 16, clientRequestId: null, policyVersionId: project.policyId, policyVersion: 1,
          state: failed ? 'CONFIRMED_NOT_EXECUTED' : 'EXECUTION_CONFIRMED',
          upstreamResponseId: failed ? null : `local-response-${runId}-${prefix}-${offset}-${index}`,
          outputText: failed ? null : 'controlled fixture',
          usage: failed ? null : { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
          errorCode: failed ? 'CONTROLLED_FAILURE_FIXTURE' : null,
        }));
      }
      const savedRequests = await manager.save(entities.GatewayRequestEntity, requests);
      const events = savedRequests.map(request => manager.create(entities.OnlineRuleEventEntity, {
        id: randomUUID(), operationKey: `r38-admit-${request.id}`, projectId: project.id,
        gatewayRequestId: request.id, auditEventId: null, entryRequestId: request.requestId,
        policyVersionId: project.policyId, policyVersion: 1, kind: 'ADMITTED', gatewayInflight: 1, windowStart,
      }));
      for (let replay = 0; replay < 2; replay++) {
        const request = savedRequests[replay];
        events.push(manager.create(entities.OnlineRuleEventEntity, {
          id: randomUUID(), operationKey: `r38-replay-${request.id}-${replay}`, projectId: project.id,
          gatewayRequestId: request.id, auditEventId: null, entryRequestId: `${request.requestId}-replay`,
          policyVersionId: project.policyId, policyVersion: 1, kind: 'IDEMPOTENCY_REPLAY',
          gatewayInflight: null, windowStart,
        }));
      }
      await manager.save(entities.OnlineRuleEventEntity, events);
    }
  }

  await seedMatchingWindows(allowlisted, 'allowlisted');
  await seedMatchingWindows(unlisted, 'unlisted');
  assert.equal(await manager.count(entities.OnlineRuleActionEntity), 0, 'no action is allowed before worker evaluation');

  const assessments = await Promise.all(Array.from({ length: 4 }, () => runWorker('disabled', allowlisted.id)));
  assert.ok(assessments.every(result => result.processed === true),
    `four historical windows must be assessed, got=${JSON.stringify(assessments)}`);
  const windows = await manager.find(entities.OnlineRuleWindowEntity, { order: { windowStart: 'ASC' } });
  const fixtureStarts = new Set([0, 1].map(offset => base + offset * 60_000));
  const fixtureWindows = windows.filter(window =>
    [allowlisted.id, unlisted.id].includes(window.projectId) && fixtureStarts.has(new Date(window.windowStart).getTime()));
  assert.equal(fixtureWindows.length, 4, 'both seeded windows for both projects must be present');
  assert.ok(fixtureWindows.every(window => window.summary.fixed_rule?.status === 'OBSERVATION_MATCH'),
    'both windows of both projects must independently match the fixed observation rule');
  const nonFixtureWindows = windows.filter(window => !fixtureWindows.includes(window));
  assert.ok(nonFixtureWindows.every(window => window.status === 'OPEN'),
    'the live pre-pause API traffic may create only an unrelated, not-yet-assessable observation window');
  assert.equal(await manager.count(entities.OnlineRuleActionEntity), 0,
    'disabled worker evaluation must not create any action');

  const actionResults = await Promise.all([
    runWorker('controlled-harness-auto-pause', allowlisted.id, true),
    runWorker('controlled-harness-auto-pause', allowlisted.id, true),
  ]);
  assert.equal(barrierArrivals, 2, 'both independent action Workers must meet at the concurrency barrier');
  assert.ok(actionResults.every(result => result.processed === false),
    `action scan must not claim another OPEN window, got=${JSON.stringify(actionResults)}`);

  const allowChannel = await manager.findOneByOrFail(entities.ChannelStateEntity, { projectId: allowlisted.id });
  const unlistedChannel = await manager.findOneByOrFail(entities.ChannelStateEntity, { projectId: unlisted.id });
  assert.equal(allowChannel.status, 'AUTO_PAUSED');
  assert.equal(allowChannel.lastReason, 'ONLINE_FIXED_RULE_CONFIRMED');
  assert.equal(unlistedChannel.status, 'ACTIVE');
  const allowedActions = await manager.findBy(entities.OnlineRuleActionEntity, { projectId: allowlisted.id,
    actionType: 'RULE_AUTO_PAUSE', outcome: 'APPLIED' });
  const unlistedActions = await manager.findBy(entities.OnlineRuleActionEntity, { projectId: unlisted.id });
  const allowedAudits = await manager.findBy(entities.AuditEventEntity, { projectId: allowlisted.id,
    action: 'ONLINE_FIXED_RULE_AUTO_PAUSE', outcome: 'SUCCESS' });
  const unlistedAudits = await manager.findBy(entities.AuditEventEntity, { projectId: unlisted.id,
    action: 'ONLINE_FIXED_RULE_AUTO_PAUSE' });
  assert.equal(allowedActions.length, 1);
  assert.equal(allowedAudits.length, 1);
  assert.equal(unlistedActions.length, 0);
  assert.equal(unlistedAudits.length, 0);

  let authorityOutageCalls = [];
  if (authorityOutageExtension) {
    const outageIds = [`round39-outage-a-${runId}`, `round39-outage-b-${runId}`];
    await execFileAsync('docker', ['pause', expectedDbContainer], { cwd: root, timeout: 10_000 });
    dbPausedByTest = true;
    authorityOutageCalls = await Promise.all([
      callGateway(3048, outageIds[0], `r39-outage-a-${runId}`),
      callGateway(3049, outageIds[1], `r39-outage-b-${runId}`),
    ]);
    assert.ok(authorityOutageCalls.every(result => result.status === 503 && result.body.code === 'AUTHORITY_UNAVAILABLE'),
      `both APIs must fail closed while the authority database is paused, got=${JSON.stringify(authorityOutageCalls)}`);
    assert.deepEqual(await Promise.all(outageIds.map(harnessRecords)), [[], []],
      'authority outage calls must not reach the controlled Harness');
    await execFileAsync('docker', ['unpause', expectedDbContainer], { cwd: root, timeout: 10_000 });
    dbPausedByTest = false;
  }

  const readyDuringPause = await Promise.all([3048, 3049].map(waitApiReady));
  const pausedIds = [`round38-paused-a-${runId}`, `round38-paused-b-${runId}`];
  const pausedCalls = await Promise.all([
    callGateway(3048, pausedIds[0], `r38-paused-a-${runId}`),
    callGateway(3049, pausedIds[1], `r38-paused-b-${runId}`),
  ]);
  assert.ok(pausedCalls.every(result => result.status === 503 && result.body.code === 'CHANNEL_PAUSED'),
    `both API instances must reject post-pause calls before upstream, got=${JSON.stringify(pausedCalls)}`);
  assert.deepEqual(await Promise.all(pausedIds.map(harnessRecords)), [[], []],
    'neither post-pause call may reach the controlled Harness');
  assert.deepEqual(await Promise.all(baselineIds.map(harnessRecords)).then(rows => rows.map(row => row.length)), [1, 1],
    'the two pre-pause Harness records must remain unchanged');

  const gatewayRows = await manager.findBy(entities.GatewayRequestEntity, { projectId: allowlisted.id });
  assert.equal(gatewayRows.length, 22, '20 local window fixtures and two pre-pause API calls only');
  assert.equal(await manager.count(entities.AutomationTaskEntity), 0);
  const [chain] = await manager.query('SELECT verify_audit_chain($1) AS valid', [allowlisted.id]);
  assert.equal(chain.valid, true);

  const evidenceId = process.env.ROUND39_EVIDENCE_ID || (authorityOutageExtension ? 'EVD-39-001' : 'EVD-38-001');
  process.stdout.write(`${JSON.stringify({ evidence_id: evidenceId, run_id: runId,
    api_processes: 2, independent_api_ports: [3048, 3049], api_ready_before_and_during_pause: readyDuringPause.length === 2,
    pre_pause_calls: baseline.map(result => result.status), pre_pause_harness_records: [1, 1],
    projects: 2, assessed_windows: fixtureWindows.length,
    matching_windows: fixtureWindows.filter(window => window.summary.fixed_rule?.status === 'OBSERVATION_MATCH').length,
    live_open_observation_windows: nonFixtureWindows.length,
    worker_evaluation_processes: assessments.length, concurrent_action_workers: actionResults.length,
    barrier_arrivals: barrierArrivals, allowlisted_channel: allowChannel.status,
    allowlisted_action_rows: allowedActions.length, allowlisted_pause_audits: allowedAudits.length,
    unlisted_channel: unlistedChannel.status, unlisted_action_rows: unlistedActions.length,
    unlisted_pause_audits: unlistedAudits.length,
    ...(authorityOutageExtension ? { authority_outage_calls: authorityOutageCalls.map(result => ({ status: result.status, code: result.body.code })) } : {}),
    post_pause_calls: pausedCalls.map(result => ({ status: result.status, code: result.body.code })),
    post_pause_harness_records: [0, 0], gateway_request_rows: gatewayRows.length,
    automation_tasks: 0, audit_chain_valid: chain.valid, passed: true })}\n`);
} finally {
  clearTimeout(barrierTimer);
  if (dbPausedByTest) {
    try { await execFileAsync('docker', ['unpause', expectedDbContainer], { cwd: root, timeout: 10_000 }); }
    finally { dbPausedByTest = false; }
  }
  if (barrierServer) await new Promise(resolve => barrierServer.close(resolve));
  await Promise.all(apiChildren.map(stopChild));
  await stopChild(harnessChild);
  if (initialized) await dataSource.destroy();
}
