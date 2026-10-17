// Run only against an isolated, disposable local PostgreSQL database. All provider calls are stubbed.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import dataSource from '../apps/api/dist/database/data-source.js';
import {
  AutomationTaskEntity, GatewayRequestEntity, IdempotencyRecordEntity, PolicyVersionEntity,
  ProjectEntity, ProjectTokenEntity, UpstreamCredentialEntity, UpstreamServiceEntity, UserEntity,
} from '../apps/api/dist/access/access.entities.js';
import { AutomationService } from '../apps/api/dist/automation/automation.service.js';
import { GatewayService } from '../apps/api/dist/gateway/gateway.service.js';
import { encryptValue } from '../apps/api/dist/security/secrets.js';

assert.equal(process.env.ROUND20_LOCAL_REGRESSION, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.pathname, '/gateway_round20');
assert.equal(process.env.UPSTREAM_MODE, 'openai');
assert.equal(process.env.UPSTREAM_WF08_REF, 'WF08-LOCAL-FAKE');

const masterKey = process.env.CREDENTIAL_MASTER_KEY;
assert.equal(Buffer.from(masterKey ?? '', 'base64').length, 32);
const model = 'gpt-4.1-mini-2025-04-14';
const savedFetch = globalThis.fetch;
const network = [];
let scenario = 'completed';
let currentKey = '';
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  const method = options.method;
  assert.ok(target === 'https://api.openai.com/v1/responses' || /^https:\/\/api\.openai\.com\/v1\/responses\/resp_[A-Za-z0-9_-]+$/.test(target));
  assert.ok(method === 'POST' || method === 'GET');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.authorization, `Bearer ${currentKey}`);
  network.push({ method, target, scenario });
  if (scenario === 'http_503') return new Response('synthetic upstream error', { status: 503 });
  const id = scenario === 'in_progress' ? 'resp_pending' : scenario === 'rotate' ? 'resp_rotate' : `resp_${scenario}`;
  return Response.json({ id, object: 'response', status: method === 'POST' && scenario !== 'completed' ? 'in_progress' : 'completed',
    output: method === 'POST' && scenario !== 'completed' ? [] : [
      { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'local fake result' }] },
    ],
    usage: method === 'POST' && scenario !== 'completed' ? null : { input_tokens: 3, output_tokens: 3, total_tokens: 6 },
  });
};

const runId = randomUUID();
const owner = randomUUID();
const automation = new AutomationService(dataSource);
let initialized = false;
try {
  await dataSource.initialize();
  initialized = true;
  await dataSource.runMigrations();
  const manager = dataSource.manager;
  await manager.save(UserEntity, manager.create(UserEntity, {
    id: owner, email: `${runId}@example.invalid`, passwordHash: 'NO_LOGIN_LOCAL_FIXTURE',
    status: 'DISABLED', systemRole: 'NONE',
  }));
  const gateway = new GatewayService(dataSource.getRepository(GatewayRequestEntity),
    dataSource.getRepository((await import('../apps/api/dist/access/access.entities.js')).AuditEventEntity), dataSource, automation);
  async function project(label, withCredential = true) {
    const project = await manager.save(ProjectEntity, manager.create(ProjectEntity, {
      id: randomUUID(), slug: `r20-${label}-${randomUUID()}`, name: `round20-${label}`, createdBy: owner,
    }));
    const upstream = await manager.save(UpstreamServiceEntity, manager.create(UpstreamServiceEntity, {
      id: randomUUID(), projectId: project.id, kind: 'OPENAI_RESPONSES',
      baseUrl: 'https://api.openai.com/v1', allowedModel: model, updatedBy: owner,
    }));
    await manager.save(PolicyVersionEntity, manager.create(PolicyVersionEntity, {
      id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
      allowedModel: model, maxRequestsPerMinute: 20, maxConcurrency: 4,
      maxInputChars: 1000, effectiveAt: new Date(), createdBy: owner,
    }));
    const token = await manager.save(ProjectTokenEntity, manager.create(ProjectTokenEntity, {
      id: randomUUID(), projectId: project.id, name: `round20-${label}`,
      tokenDigest: randomBytes(32), displayPrefix: 'round20', displaySuffix: 'fake',
      expiresAt: new Date(Date.now() + 600_000), createdBy: owner,
    }));
    const key = ['sk', `local-fixture-${label}-never-valid`].join('-');
    const credential = withCredential ? await manager.save(UpstreamCredentialEntity, manager.create(UpstreamCredentialEntity, {
      id: randomUUID(), projectId: project.id, upstreamServiceId: upstream.id,
      ...encryptValue(key, masterKey), rotatedBy: owner, keyVersion: 1,
    })) : null;
    return { project, token, key, credential, context: { project, token } };
  }
  const a = await project('a');
  const b = await project('b');
  const noKey = await project('no-key', false);
  const request = { model, input: 'local course-only text', max_output_tokens: 32 };

  currentKey = a.key;
  scenario = 'completed';
  let result = await gateway.create(a.context, randomUUID(), `r20-success-${runId}`, request);
  assert.equal(result.httpStatus, 200);
  assert.equal(result.payload.status, 'execution_confirmed');
  const afterFirst = network.length;
  result = await gateway.create(a.context, randomUUID(), `r20-success-${runId}`, request);
  assert.equal(result.payload.replayed, true);
  assert.equal(network.length, afterFirst);

  currentKey = b.key;
  result = await gateway.create(b.context, randomUUID(), `r20-other-${runId}`, request);
  assert.equal(result.httpStatus, 200);
  assert.equal(network.length, afterFirst + 1);

  currentKey = noKey.key;
  const beforeDenied = network.length;
  await assert.rejects(gateway.create(noKey.context, randomUUID(), `r20-denied-${runId}`, request));
  assert.equal(network.length, beforeDenied);
  assert.equal(await manager.countBy(GatewayRequestEntity, { projectId: noKey.project.id }), 0);

  currentKey = a.key;
  scenario = 'http_503';
  result = await gateway.create(a.context, randomUUID(), `r20-http-${runId}`, request);
  assert.equal(result.httpStatus, 202);
  const manualRequest = await manager.findOneByOrFail(GatewayRequestEntity, { requestId: result.payload.request_id });
  const manualTask = await manager.findOneByOrFail(AutomationTaskEntity, { gatewayRequestId: manualRequest.id });
  assert.equal(manualTask.status, 'MANUAL_REQUIRED');
  assert.equal(manualRequest.state, 'EXECUTION_UNKNOWN');

  scenario = 'in_progress';
  result = await gateway.create(a.context, randomUUID(), `r20-pending-${runId}`, request);
  assert.equal(result.httpStatus, 202);
  const pendingRequest = await manager.findOneByOrFail(GatewayRequestEntity, { requestId: result.payload.request_id });
  let pendingTask = await manager.findOneByOrFail(AutomationTaskEntity, { gatewayRequestId: pendingRequest.id });
  assert.equal(pendingTask.status, 'PENDING');
  assert.equal(pendingTask.payload.credential_id, a.credential.id);
  process.env.APP_INSTANCE_ID = 'round20-worker';
  assert.equal(await automation.runOne(), true);
  pendingTask = await manager.findOneByOrFail(AutomationTaskEntity, { id: pendingTask.id });
  assert.equal(pendingTask.status, 'SUCCEEDED');
  const confirmed = await manager.findOneByOrFail(GatewayRequestEntity, { id: pendingRequest.id });
  assert.equal(confirmed.state, 'EXECUTION_CONFIRMED');
  assert.equal(confirmed.outputText, 'local fake result');
  assert.equal(network.at(-1).method, 'GET');

  scenario = 'rotate';
  result = await gateway.create(a.context, randomUUID(), `r20-rotate-${runId}`, request);
  assert.equal(result.httpStatus, 202);
  const rotatedRequest = await manager.findOneByOrFail(GatewayRequestEntity, { requestId: result.payload.request_id });
  const rotateTask = await manager.findOneByOrFail(AutomationTaskEntity, { gatewayRequestId: rotatedRequest.id });
  await manager.update(UpstreamCredentialEntity, { id: a.credential.id }, { supersededAt: new Date() });
  const beforeRotationCheck = network.length;
  assert.equal(await automation.runOne(), true);
  const checkedRotation = await manager.findOneByOrFail(AutomationTaskEntity, { id: rotateTask.id });
  assert.equal(checkedRotation.status, 'MANUAL_REQUIRED');
  assert.equal(network.length, beforeRotationCheck);
  assert.equal((await manager.findOneByOrFail(GatewayRequestEntity, { id: rotatedRequest.id })).state, 'EXECUTION_UNKNOWN');

  const requests = await manager.countBy(GatewayRequestEntity, { projectId: a.project.id });
  const bindings = await manager.countBy(IdempotencyRecordEntity, { projectId: a.project.id });
  const methods = network.reduce((counts, call) => ({ ...counts, [call.method]: (counts[call.method] ?? 0) + 1 }), {});
  assert.equal(methods.GET, 1);
  assert.equal(methods.POST, 5);
  console.log(JSON.stringify({ run_id: runId, source: 'ISOLATED_POSTGRES_AND_FAKE_NETWORK',
    projects: 3, a_requests: requests, a_idempotency_bindings: bindings, methods,
    replay_no_resend: true, cross_project_key_isolation: true, missing_key_zero_send: true,
    http_error_manual: true, known_id_get_only: true, rotation_manual_zero_get: true, passed: true }));
} finally {
  globalThis.fetch = savedFetch;
  if (initialized) await dataSource.destroy();
}
