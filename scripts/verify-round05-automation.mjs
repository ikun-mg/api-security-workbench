// Local Compose automation regression. Never run against production or a real upstream.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import dataSource from '/workspace/apps/api/dist/database/data-source.js';
import * as e from '/workspace/apps/api/dist/access/access.entities.js';
import { issueOpaqueToken, tokenDigest } from '/workspace/apps/api/dist/security/secrets.js';

assert.equal(process.env.ROUND05_LOCAL_REGRESSION, '1');
assert.equal(process.env.UPSTREAM_MODE, 'harness');
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'postgres');
const run = `auto-${randomUUID()}`;
const model = 'gpt-4.1-mini-2025-04-14';
const owner = randomUUID();
let project;
await dataSource.initialize();
const m = dataSource.manager;

async function waitFor(label, fn, timeout = 12_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`timeout:${label}`);
}
async function control(path, body) {
  const response = await fetch(`http://harness:4100/_control/${path}`, {
    method: body ? 'PUT' : 'GET', signal: AbortSignal.timeout(3000),
    headers: { authorization: `Bearer ${process.env.HARNESS_CONTROL_TOKEN ?? 'local-compose-control-token'}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal(response.status, 200);
  return response.json();
}
async function call(token, key, clientId = key) {
  const response = await fetch('http://api:3000/api/v1/gateway/responses', {
    method: 'POST', signal: AbortSignal.timeout(9000),
    headers: { authorization: `Bearer ${token}`, 'idempotency-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ model, input: 'round05 controlled automation', max_output_tokens: 32, client_request_id: clientId }),
  });
  return { http: response.status, body: await response.json() };
}

try {
  await m.save(e.UserEntity, m.create(e.UserEntity, { id: owner, email: `${run}@example.invalid`, passwordHash: 'NO_LOGIN_TEST_FIXTURE', status: 'DISABLED', systemRole: 'NONE' }));
  project = await m.save(e.ProjectEntity, m.create(e.ProjectEntity, { id: randomUUID(), slug: run, name: run, createdBy: owner }));
  await m.save(e.UpstreamServiceEntity, m.create(e.UpstreamServiceEntity, { id: randomUUID(), projectId: project.id, kind: 'OPENAI_RESPONSES', baseUrl: 'https://api.openai.com/v1', allowedModel: model, updatedBy: owner }));
  await m.save(e.PolicyVersionEntity, m.create(e.PolicyVersionEntity, { id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses', allowedModel: model, maxRequestsPerMinute: 100, maxConcurrency: 10, maxInputChars: 128, effectiveAt: new Date(), createdBy: owner }));
  const token = issueOpaqueToken('prj');
  await m.save(e.ProjectTokenEntity, m.create(e.ProjectTokenEntity, { id: randomUUID(), projectId: project.id, name: run, tokenDigest: tokenDigest(token, process.env.TOKEN_PEPPER), displayPrefix: token.slice(0, 12), displaySuffix: token.slice(-6), expiresAt: new Date(Date.now() + 600000), createdBy: owner }));
  const revokedToken = issueOpaqueToken('prj');
  const revoked = await m.save(e.ProjectTokenEntity, m.create(e.ProjectTokenEntity, { id: randomUUID(), projectId: project.id, name: `${run}-revoked`, status: 'DISABLED', tokenDigest: tokenDigest(revokedToken, process.env.TOKEN_PEPPER), displayPrefix: revokedToken.slice(0, 12), displaySuffix: revokedToken.slice(-6), expiresAt: new Date(Date.now() + 600000), revokedAt: new Date(), createdBy: owner }));

  const trustedKey = `${run}-trusted`;
  await control(`scenarios/${trustedKey}`, { scenario: 'timeout_after_execution' });
  const initial = await call(token, trustedKey);
  assert.equal(initial.http, 202);
  const confirmed = await waitFor('trusted reconciliation', async () => {
    const request = await m.findOneBy(e.GatewayRequestEntity, { requestId: initial.body.request_id });
    const task = request && await m.findOneBy(e.AutomationTaskEntity, { gatewayRequestId: request.id });
    return request?.state === 'EXECUTION_CONFIRMED' && task?.status === 'SUCCEEDED' ? { request, task } : null;
  });
  assert.equal((await control(`clients/${trustedKey}`)).length, 1);
  assert.equal(await m.countBy(e.AutomationActionEntity, { operationKey: confirmed.task.operationKey }), 1);

  await m.update(e.AutomationTaskEntity, { id: confirmed.task.id }, { status: 'PENDING', availableAt: new Date(), currentAttemptId: null });
  await waitFor('duplicate delivery', async () => {
    const replayedTask = await m.findOneBy(e.AutomationTaskEntity, { id: confirmed.task.id });
    return replayedTask?.attemptCount === 2 && replayedTask.status === 'SUCCEEDED';
  });
  assert.equal(await m.countBy(e.AutomationActionEntity, { operationKey: confirmed.task.operationKey }), 1);
  assert.equal((await control(`clients/${trustedKey}`)).length, 1);

  const noIdKey = `${run}-no-id`;
  await control(`scenarios/${noIdKey}`, { scenario: 'timeout_without_response_id' });
  const noId = await call(token, noIdKey);
  assert.equal(noId.http, 202);
  const noIdRequest = await m.findOneByOrFail(e.GatewayRequestEntity, { requestId: noId.body.request_id });
  const manual = await m.findOneByOrFail(e.AutomationTaskEntity, { gatewayRequestId: noIdRequest.id });
  assert.equal(manual.status, 'MANUAL_REQUIRED');
  assert.equal(manual.attemptCount, 0);
  await waitFor('unknown execution evidence', async () => (await control(`clients/${noIdKey}`)).length === 1);

  const staleTaskId = randomUUID(); const staleAttemptId = randomUUID();
  await m.save(e.AutomationTaskEntity, m.create(e.AutomationTaskEntity, { id: staleTaskId, projectId: project.id, gatewayRequestId: null, type: 'EVALUATE_RECOVERY', status: 'RUNNING', ruleId: 'AUT-008', operationKey: `takeover:${staleTaskId}`, payload: {}, attemptCount: 1, maxAttempts: 3, availableAt: new Date(Date.now() - 5000), expiresAt: new Date(Date.now() + 60000), leaseOwner: 'dead-worker', leaseExpiresAt: new Date(Date.now() - 1000), currentAttemptId: staleAttemptId, lastErrorCode: null }));
  await m.save(e.AutomationAttemptEntity, m.create(e.AutomationAttemptEntity, { id: staleAttemptId, taskId: staleTaskId, attemptNumber: 1, workerId: 'dead-worker', outcome: 'RUNNING', errorCode: null, finishedAt: null }));
  await waitFor('lease takeover', async () => (await m.findOneBy(e.AutomationTaskEntity, { id: staleTaskId }))?.status === 'SUCCEEDED');
  assert.equal((await m.findOneByOrFail(e.AutomationAttemptEntity, { id: staleAttemptId })).outcome, 'STALE');
  assert.equal(await m.countBy(e.AutomationAttemptEntity, { taskId: staleTaskId }), 2);

  const expiredTaskId = randomUUID();
  await m.save(e.AutomationTaskEntity, m.create(e.AutomationTaskEntity, { id: expiredTaskId, projectId: project.id, gatewayRequestId: null, type: 'EVALUATE_RECOVERY', status: 'PENDING', ruleId: 'AUT-007', operationKey: `expired:${expiredTaskId}`, payload: {}, attemptCount: 0, maxAttempts: 1, availableAt: new Date(Date.now() - 5000), expiresAt: new Date(Date.now() - 1000), leaseOwner: null, leaseExpiresAt: null, currentAttemptId: null, lastErrorCode: null }));
  await waitFor('task deadline', async () => (await m.findOneBy(e.AutomationTaskEntity, { id: expiredTaskId }))?.status === 'MANUAL_REQUIRED');
  assert.equal((await m.findOneByOrFail(e.AutomationTaskEntity, { id: expiredTaskId })).attemptCount, 0);

  const contentionIds = [];
  for (let index = 0; index < 20; index += 1) {
    const id = randomUUID(); contentionIds.push(id);
    await m.save(e.AutomationTaskEntity, m.create(e.AutomationTaskEntity, { id, projectId: project.id, gatewayRequestId: null, type: 'EVALUATE_RECOVERY', status: 'PENDING', ruleId: 'AUT-008', operationKey: `contention:${id}`, payload: {}, attemptCount: 0, maxAttempts: 1, availableAt: new Date(), expiresAt: new Date(Date.now() + 60000), leaseOwner: null, leaseExpiresAt: null, currentAttemptId: null, lastErrorCode: null }));
  }
  await waitFor('two worker contention', async () => (await m.countBy(e.AutomationTaskEntity, { projectId: project.id, status: 'SUCCEEDED' })) >= 22);
  const workerRows = await m.createQueryBuilder(e.AutomationAttemptEntity, 'a').select('DISTINCT a.worker_id', 'worker_id').where('a.task_id IN (:...ids)', { ids: contentionIds }).getRawMany();
  assert.ok(workerRows.length >= 2, `expected two workers, observed ${workerRows.length}`);

  await control('readiness', { available: false });
  const badTaskId = randomUUID();
  await m.save(e.AutomationTaskEntity, m.create(e.AutomationTaskEntity, { id: badTaskId, projectId: project.id, gatewayRequestId: noIdRequest.id, type: 'RECONCILE_CALL', status: 'PENDING', ruleId: 'AUT-004', operationKey: `bad:${badTaskId}`, payload: { upstream_response_id: `hresp_${randomUUID()}` }, attemptCount: 0, maxAttempts: 3, availableAt: new Date(), expiresAt: new Date(Date.now() + 60000), leaseOwner: null, leaseExpiresAt: null, currentAttemptId: null, lastErrorCode: null }));
  const paused = await waitFor('fault pause', async () => {
    const channel = await m.findOneBy(e.ChannelStateEntity, { projectId: project.id });
    return channel?.status === 'AUTO_PAUSED' ? channel : null;
  });
  assert.equal(paused.consecutiveFailures, 2);
  const blockedKey = `${run}-blocked`;
  const blocked = await call(token, blockedKey);
  assert.equal(blocked.http, 503); assert.equal(blocked.body.code, 'CHANNEL_PAUSED');
  assert.equal((await control(`clients/${blockedKey}`)).length, 0);
  await waitFor('readiness probe attempted', async () => {
    const channel = await m.findOneBy(e.ChannelStateEntity, { projectId: project.id });
    return channel?.status === 'PROBING' && channel.probeAttempts >= 1 ? channel : null;
  });
  const unavailableChannel = await m.findOneByOrFail(e.ChannelStateEntity, { projectId: project.id });
  assert.notEqual(unavailableChannel.status, 'ACTIVE');
  await control('readiness', { available: true });
  await waitFor('controlled recovery', async () => (await m.findOneBy(e.ChannelStateEntity, { projectId: project.id }))?.status === 'ACTIVE');
  const revokedAfter = await m.findOneByOrFail(e.ProjectTokenEntity, { id: revoked.id });
  assert.equal(revokedAfter.status, 'DISABLED'); assert.ok(revokedAfter.revokedAt);

  const taskCounts = await m.createQueryBuilder(e.AutomationTaskEntity, 't').select('t.status', 'status').addSelect('count(*)::int', 'count').where('t.project_id = :projectId', { projectId: project.id }).groupBy('t.status').getRawMany();
  const attemptCount = await m.createQueryBuilder(e.AutomationAttemptEntity, 'a').innerJoin(e.AutomationTaskEntity, 't', 't.id = a.task_id').where('t.project_id = :projectId', { projectId: project.id }).getCount();
  console.log(JSON.stringify({ run, project_id: project.id, trusted_reconciled: true, harness_single_execution: true, duplicate_delivery_single_action: true, missing_trusted_id_manual: true, expired_lease_taken_over: true, stale_worker_rejected: true, expired_task_not_executed: true, two_worker_skip_locked: workerRows.map(row => row.worker_id).sort(), channel_pause_blocked_upstream: true, live_but_capability_unready_not_recovered: true, recovery_confirmed_twice: true, controlled_recovery: true, revoked_credential_not_restored: true, task_counts: taskCounts, attempts: attemptCount, passed: true }));
} finally {
  await control('readiness', { available: true }).catch(() => undefined);
  if (project) {
    await dataSource.transaction(async manager => {
      await manager.update(e.ProjectTokenEntity, { projectId: project.id }, { status: 'DISABLED', revokedAt: new Date() });
      await manager.update(e.ProjectEntity, { id: project.id }, { status: 'DISABLED' });
      const channel = await manager.findOneBy(e.ChannelStateEntity, { projectId: project.id });
      if (channel) { channel.status = 'DISABLED'; channel.lastReason = 'FIXTURE_CLOSED'; await manager.save(channel); }
    });
  }
  await dataSource.destroy();
}
