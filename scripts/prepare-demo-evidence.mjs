// Local classroom fixtures. Calls go through the running gateway, never a real upstream.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import ds from '/workspace/apps/api/dist/database/data-source.js';
import * as e from '/workspace/apps/api/dist/access/access.entities.js';
import { issueOpaqueToken, tokenDigest } from '/workspace/apps/api/dist/security/secrets.js';

assert.equal(process.env.UPSTREAM_MODE, 'harness');
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'postgres');
const run = `demo-${randomUUID()}`;
const model = 'gpt-4.1-mini-2025-04-14';
const projectId = randomUUID();
const projectName = `课堂演示 · ${new Date().toISOString().slice(0, 19)}`;
const token = issueOpaqueToken('prj');
const results = [];
let passed = false;
await ds.initialize();
const m = ds.manager;
async function control(clientId, scenario) {
  const response = await fetch(`http://harness:4100/_control/${scenario ? 'scenarios/' : 'clients/'}${clientId}`, {
    method: scenario ? 'PUT' : 'GET', signal: AbortSignal.timeout(3000),
    headers: { authorization: `Bearer ${process.env.HARNESS_CONTROL_TOKEN ?? 'local-compose-control-token'}`, 'content-type': 'application/json' },
    ...(scenario ? { body: JSON.stringify({ scenario }) } : {}),
  });
  assert.equal(response.status, 200);
  return response.json();
}
async function call(label, options = {}) {
  const key = options.key ?? `${run}-${label}`;
  const clientId = options.clientId ?? key;
  const response = await fetch(`http://${options.secondary ? 'api-secondary' : 'api'}:3000/api/v1/gateway/responses`, {
    method: 'POST', signal: AbortSignal.timeout(12000),
    headers: { authorization: `Bearer ${token}`, 'idempotency-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ model, input: 'classroom safe text', max_output_tokens: 32, client_request_id: clientId, ...options.body }),
  });
  const body = await response.json();
  const result = { scenario: label, http: response.status, request_id: body.request_id, status: body.status, code: body.code, replayed: body.replayed, client_request_id: clientId };
  results.push(result);
  return result;
}
async function waitFor(fn) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('Demo reconciliation did not complete in time');
}
try {
  const owner = await m.findOneByOrFail(e.UserEntity, { email: 'admin@example.test', status: 'ACTIVE', systemRole: 'SYSTEM_ADMIN' });
  await ds.transaction(async tx => {
    await tx.save(e.ProjectEntity, tx.create(e.ProjectEntity, { id: projectId, slug: run, name: projectName, createdBy: owner.id, status: 'ACTIVE' }));
    await tx.save(e.MembershipEntity, tx.create(e.MembershipEntity, { id: randomUUID(), projectId, userId: owner.id, role: 'PROJECT_OWNER', createdBy: owner.id }));
    await tx.save(e.UpstreamServiceEntity, tx.create(e.UpstreamServiceEntity, { id: randomUUID(), projectId, kind: 'OPENAI_RESPONSES', baseUrl: 'https://api.openai.com/v1', allowedModel: model, updatedBy: owner.id }));
    await tx.save(e.PolicyVersionEntity, tx.create(e.PolicyVersionEntity, { id: randomUUID(), projectId, version: 1, allowedEndpoint: '/v1/responses', allowedModel: model, maxRequestsPerMinute: 100, maxConcurrency: 10, maxInputChars: 128, effectiveAt: new Date(), createdBy: owner.id }));
    await tx.save(e.ProjectTokenEntity, tx.create(e.ProjectTokenEntity, { id: randomUUID(), projectId, name: 'local-classroom-fixture', tokenDigest: tokenDigest(token, process.env.TOKEN_PEPPER), displayPrefix: token.slice(0, 12), displaySuffix: token.slice(-6), expiresAt: new Date(Date.now() + 900000), createdBy: owner.id }));
    await tx.save(e.AuditEventEntity, tx.create(e.AuditEventEntity, { id: randomUUID(), projectId, actorUserId: owner.id, requestId: randomUUID(), action: 'LOCAL_DEMO_FIXTURE_CREATED', outcome: 'SUCCESS', resourceType: 'PROJECT', resourceId: projectId, metadata: { source: 'local-fixture', upstream: 'SIMULATED_HARNESS' } }));
  });
  const normal = await call('normal');
  assert.equal(normal.http, 200);
  const replay = await call('cross-instance-replay', { key: `${run}-normal`, clientId: `${run}-normal`, secondary: true });
  assert.equal(replay.request_id, normal.request_id); assert.equal(replay.replayed, true);
  assert.equal((await control(`${run}-normal`)).length, 1);
  const conflict = await call('idempotency-conflict', { key: `${run}-normal`, clientId: `${run}-normal`, body: { input: 'different content' } });
  assert.equal(conflict.http, 409);
  for (const label of ['normal-2', 'normal-3']) assert.equal((await call(label)).http, 200);
  for (const [label, body, expected] of [
    ['input-too-long', { input: 'x'.repeat(129) }, 403],
    ['model-denied', { model: 'not-allowed-model' }, 400],
    ['unknown-field', { tools: [] }, 400],
  ]) {
    assert.equal((await call(label, { body })).http, expected);
    assert.equal((await control(`${run}-${label}`)).length, 0);
  }
  await control(`${run}-trusted-timeout`, 'timeout_after_execution');
  const trusted = await call('trusted-timeout');
  assert.equal(trusted.http, 202);
  await waitFor(async () => {
    const request = await m.findOneBy(e.GatewayRequestEntity, { requestId: trusted.request_id });
    const task = request && await m.findOneBy(e.AutomationTaskEntity, { gatewayRequestId: request.id });
    return request?.state === 'EXECUTION_CONFIRMED' && task?.status === 'SUCCEEDED';
  });
  assert.equal((await control(`${run}-trusted-timeout`)).length, 1);
  await control(`${run}-no-trusted-id`, 'timeout_without_response_id');
  const unknown = await call('no-trusted-id');
  assert.equal(unknown.http, 202);
  const request = await m.findOneByOrFail(e.GatewayRequestEntity, { requestId: unknown.request_id });
  const task = await m.findOneByOrFail(e.AutomationTaskEntity, { gatewayRequestId: request.id });
  assert.equal(task.status, 'MANUAL_REQUIRED'); assert.equal(task.attemptCount, 0);
  assert.equal((await control(`${run}-no-trusted-id`)).length, 1);
  const calls = await m.find(e.GatewayRequestEntity, { where: { projectId }, order: { createdAt: 'ASC' } });
  const tasks = await m.find(e.AutomationTaskEntity, { where: { projectId } });
  const denied = await m.countBy(e.AuditEventEntity, { projectId, outcome: 'DENIED' });
  assert.equal(calls.length, 5); assert.equal(tasks.length, 2);
  passed = true;
  console.log(JSON.stringify({ passed: true, project_id: projectId, project_name: projectName, run, results, calls: calls.map(row => ({ request_id: row.requestId, state: row.state })), tasks: tasks.map(row => ({ id: row.id, status: row.status, attempts: row.attemptCount })), denied_events: denied, real_upstream: false }, null, 2));
} finally {
  await m.createQueryBuilder().update(e.ProjectTokenEntity).set({ status: 'DISABLED', revokedAt: new Date() }).where('project_id = :projectId', { projectId }).execute();
  if (!passed) await m.update(e.ProjectEntity, { id: projectId }, { status: 'DISABLED' });
  await ds.destroy();
}
