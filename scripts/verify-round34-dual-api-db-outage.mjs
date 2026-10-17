import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

assert.equal(process.env.ROUND34_LOCAL_REGRESSION, '1');
const databaseUrl = process.env.DATABASE_URL ?? '';
const database = new URL(databaseUrl);
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5446');
assert.equal(database.pathname, '/gateway_round34');
const container = process.env.ROUND34_DB_CONTAINER;
assert.equal(container, 'api-security-round34-db');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baseEnv = {
  ...process.env,
  NODE_ENV: 'development',
  APP_ROLE: 'api',
  HOST: '127.0.0.1',
  DATABASE_ENABLED: 'true',
  DATABASE_URL: databaseUrl,
  DATABASE_SSL: 'false',
  JWT_SECRET: randomBytes(40).toString('base64'),
  TOKEN_PEPPER: randomBytes(40).toString('base64'),
  CREDENTIAL_MASTER_KEY: randomBytes(32).toString('base64'),
  BOOTSTRAP_ENABLED: 'false',
  ALLOW_INSECURE_LOCAL_DEFAULTS: 'true',
  UPSTREAM_MODE: 'harness',
  HARNESS_BASE_URL: 'http://127.0.0.1:4114',
  ONLINE_RULE_MODE: 'disabled',
  ONLINE_RULE_ACTION_MODE: 'disabled',
  ROUND34_LOCAL_REGRESSION: '1',
};
const harnessControlToken = randomBytes(32).toString('base64url');
const execFileAsync = promisify(execFile);
const runId = randomUUID();
const model = 'gpt-4.1-mini-2025-04-14';
const rawToken = `prj_${randomBytes(32).toString('base64url')}`;
const apiChildren = [];
let harnessChild;
let initialized = false;

const { default: dataSource } = await import('../apps/api/dist/database/data-source.js');
const entities = await import('../apps/api/dist/access/access.entities.js');
const { tokenDigest } = await import('../apps/api/dist/security/secrets.js');

function startProcess(command, args, env) {
  const child = spawn(command, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  child.round34Output = () => output;
  return child;
}

async function waitFor(url, expectedStatus = 200) {
  let last;
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_500) });
      const body = await response.json();
      if (response.status === expectedStatus) return { response, body };
      last = `${response.status}:${JSON.stringify(body)}`;
    } catch (error) { last = error instanceof Error ? error.name : 'unknown'; }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`endpoint_timeout ${url} last=${last}`);
}

async function callGateway(port, clientRequestId, key) {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/gateway/responses`, {
    method: 'POST', signal: AbortSignal.timeout(8_000),
    headers: { authorization: `Bearer ${rawToken}`, 'content-type': 'application/json',
      'idempotency-key': key },
    body: JSON.stringify({ model, input: `round34 safe ${clientRequestId}`, max_output_tokens: 16,
      client_request_id: clientRequestId }),
  });
  return { status: response.status, body: await response.json() };
}

async function harnessRecords(clientRequestId) {
  const response = await fetch(`http://127.0.0.1:4114/_control/clients/${clientRequestId}`, {
    headers: { authorization: `Bearer ${harnessControlToken}` }, signal: AbortSignal.timeout(3_000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

async function waitReady(port, expectedReady) {
  let last;
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/health/ready`, {
        signal: AbortSignal.timeout(4_000),
      });
      const body = await response.json();
      if (expectedReady ? response.status === 200 && body.status === 'ready'
        : response.status === 503 && body.code === 'AUTHORITY_UNAVAILABLE') return { status: response.status, body };
      last = `${response.status}:${JSON.stringify(body)}`;
    } catch (error) { last = error instanceof Error ? error.name : 'unknown'; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`api_readiness_timeout port=${port} expectedReady=${expectedReady} last=${last}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 5_000))]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

try {
  await dataSource.initialize(); initialized = true;
  await dataSource.runMigrations();

  harnessChild = startProcess(process.execPath, ['apps/harness/dist/server.js'], {
    ...baseEnv, HARNESS_HOST: '127.0.0.1', HARNESS_PORT: '4114', HARNESS_CONTROL_TOKEN: harnessControlToken,
  });
  await waitFor('http://127.0.0.1:4114/health/ready');

  for (const [port, instance] of [[3034, 'round34-api-a'], [3035, 'round34-api-b']]) {
    const child = startProcess(process.execPath, ['scripts/verify-round34-api-once.mjs'], {
      ...baseEnv, PORT: String(port), APP_INSTANCE_ID: instance,
    });
    apiChildren.push(child);
  }
  for (const port of [3034, 3035]) {
    const health = await waitFor(`http://127.0.0.1:${port}/api/v1/health/ready`);
    assert.equal(health.body.status, 'ready');
  }

  const ownerId = randomUUID();
  const projectId = randomUUID();
  const policyId = randomUUID();
  const now = new Date();
  await dataSource.manager.save(entities.UserEntity, dataSource.manager.create(entities.UserEntity, {
    id: ownerId, email: `r34-${runId}@example.invalid`, passwordHash: 'not-used-in-this-fixture',
    status: 'ACTIVE', systemRole: 'NONE',
  }));
  await dataSource.manager.save(entities.ProjectEntity, dataSource.manager.create(entities.ProjectEntity, {
    id: projectId, slug: `r34-${runId}`, name: `Round34 dual API ${runId.slice(0, 8)}`, createdBy: ownerId,
  }));
  await dataSource.manager.save(entities.UpstreamServiceEntity, dataSource.manager.create(entities.UpstreamServiceEntity, {
    id: randomUUID(), projectId, kind: 'OPENAI_RESPONSES', baseUrl: 'http://127.0.0.1:4114',
    allowedModel: model, status: 'ACTIVE', updatedBy: ownerId,
  }));
  await dataSource.manager.save(entities.PolicyVersionEntity, dataSource.manager.create(entities.PolicyVersionEntity, {
    id: policyId, projectId, version: 1, allowedEndpoint: '/v1/responses', allowedModel: model,
    maxRequestsPerMinute: 100, maxConcurrency: 10, maxInputChars: 1000,
    effectiveAt: now, createdBy: ownerId,
  }));
  await dataSource.manager.save(entities.ProjectTokenEntity, dataSource.manager.create(entities.ProjectTokenEntity, {
    id: randomUUID(), projectId, name: 'round34-local-only',
    tokenDigest: tokenDigest(rawToken, baseEnv.TOKEN_PEPPER), displayPrefix: 'r34', displaySuffix: 'fake',
    expiresAt: new Date(Date.now() + 600_000), createdBy: ownerId,
  }));

  const beforeHarness = [await harnessRecords(`outage-a-${runId}`), await harnessRecords(`outage-b-${runId}`)];
  assert.deepEqual(beforeHarness, [[], []]);
  await execFileAsync('docker', ['pause', container], { timeout: 10_000 });

  const live = await Promise.all([3034, 3035].map(port => waitFor(`http://127.0.0.1:${port}/api/v1/health/live`)));
  assert.ok(live.every(item => item.body.status === 'ok'), 'both API processes remain live during authority outage');
  const outageReadiness = await Promise.all([3034, 3035].map(port => waitReady(port, false)));
  assert.ok(outageReadiness.every(item => item.status === 503 && item.body.code === 'AUTHORITY_UNAVAILABLE'));
  const rejected = await Promise.all([
    callGateway(3034, `outage-a-${runId}`, `r34-outage-a-${runId}`),
    callGateway(3035, `outage-b-${runId}`, `r34-outage-b-${runId}`),
  ]);
  assert.ok(rejected.every(result => result.status === 503 && result.body.code === 'AUTHORITY_UNAVAILABLE'),
    `both API nodes must fail closed, observed=${JSON.stringify(rejected)}`);
  assert.deepEqual(await Promise.all([harnessRecords(`outage-a-${runId}`), harnessRecords(`outage-b-${runId}`)]),
    [[], []], 'neither outage request may reach Harness');

  await execFileAsync('docker', ['unpause', container], { timeout: 10_000 });
  for (const port of [3034, 3035]) {
    const health = await waitReady(port, true);
    assert.equal(health.body.status, 'ready');
  }
  const recovered = await Promise.all([
    callGateway(3034, `recovered-a-${runId}`, `r34-recovered-a-${runId}`),
    callGateway(3035, `recovered-b-${runId}`, `r34-recovered-b-${runId}`),
  ]);
  assert.ok(recovered.every(result => result.status === 200 && result.body.status === 'execution_confirmed'),
    `both API nodes must resume normally after authority returns, observed=${JSON.stringify(recovered)}`);
  const recoveredRecords = await Promise.all([
    harnessRecords(`recovered-a-${runId}`), harnessRecords(`recovered-b-${runId}`),
  ]);
  assert.deepEqual(recoveredRecords.map(records => records.length), [1, 1]);

  const requests = await dataSource.manager.findBy(entities.GatewayRequestEntity, { projectId });
  assert.equal(requests.length, 2, 'only the two post-recovery requests create gateway records');
  assert.ok(requests.every(row => row.state === 'EXECUTION_CONFIRMED'));
  assert.equal(await dataSource.manager.count(entities.AutomationTaskEntity), 0);
  const chain = await dataSource.query('SELECT verify_audit_chain($1) AS valid', [projectId]);
  assert.equal(chain[0]?.valid, true);

  process.stdout.write(`${JSON.stringify({ evidence_id: 'EVD-34-001', run_id: runId,
    api_processes: 2, independent_api_ports: [3034, 3035], readiness_before_outage: ['ready', 'ready'],
    liveness_during_outage: ['ok', 'ok'], readiness_during_outage: ['unavailable', 'unavailable'],
    gateway_outage_responses: rejected.map(result => ({ status: result.status, code: result.body.code })),
    outage_harness_records: [0, 0], readiness_after_recovery: ['ready', 'ready'],
    post_recovery_successful_calls: recovered.map(result => result.status), harness_records_after_recovery: [1, 1],
    gateway_request_rows: requests.length, automation_tasks: 0, audit_chain_valid: chain[0].valid, passed: true })}\n`);
} finally {
  try { await execFileAsync('docker', ['unpause', container], { timeout: 5_000 }); } catch { /* only the test-owned container */ }
  await Promise.all(apiChildren.map(stopChild));
  await stopChild(harnessChild);
  if (initialized) await dataSource.destroy();
}
