// Local Compose-only manual-disposition regression. Never use against production.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import dataSource from '/workspace/apps/api/dist/database/data-source.js';
import * as e from '/workspace/apps/api/dist/access/access.entities.js';
import { issueOpaqueToken, tokenDigest } from '/workspace/apps/api/dist/security/secrets.js';

assert.equal(process.env.ROUND10_LOCAL_REGRESSION, '1');
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'postgres');
const run = `manual-${randomUUID()}`;
const ids = { admin: randomUUID(), owner: randomUUID(), member: randomUUID(), auditor: randomUUID(), outsider: randomUUID(), project: randomUUID(), token: randomUUID(), policy: randomUUID() };
const tokens = new Map();
await dataSource.initialize(); const m = dataSource.manager;

function session(userId, recent = true) {
  const opaque = issueOpaqueToken('usr'); tokens.set(`${userId}:${recent}`, opaque);
  return m.create(e.UserSessionEntity, { id: randomUUID(), userId, tokenDigest: tokenDigest(opaque, process.env.TOKEN_PEPPER),
    expiresAt: new Date(Date.now() + 600_000), revokedAt: null, reauthenticatedAt: recent ? new Date() : new Date(0), lastSeenAt: new Date() });
}
async function api(base, token, path, body) {
  const response = await fetch(`${base}/api/v1${path}`, { method: 'POST', signal: AbortSignal.timeout(10_000), headers: {
    authorization: `Bearer ${token}`, 'content-type': 'application/json',
  }, body: JSON.stringify(body) });
  const text = await response.text(); return { status: response.status, body: text ? JSON.parse(text) : null };
}
async function fixture(index, withCall = true) {
  const request = withCall ? await m.save(m.create(e.GatewayRequestEntity, {
    id: randomUUID(), requestId: randomUUID(), projectId: ids.project, projectTokenId: ids.token,
    idempotencyKey: `${run}-${index}`, requestDigest: 'a'.repeat(64), model: 'gpt-4.1-mini-2025-04-14',
    maxOutputTokens: 32, clientRequestId: null, policyVersionId: ids.policy, policyVersion: 1,
    state: 'EXECUTION_UNKNOWN', upstreamResponseId: null, outputText: null, usage: null, errorCode: 'UPSTREAM_RESULT_UNKNOWN',
  })) : null;
  const task = await m.save(m.create(e.AutomationTaskEntity, {
    id: randomUUID(), projectId: ids.project, gatewayRequestId: request?.id ?? null, type: 'RECONCILE_CALL',
    status: 'MANUAL_REQUIRED', ruleId: 'AUT-007', operationKey: `${run}:task:${index}`,
    payload: { reason: 'EVIDENCE_REQUIRED' }, attemptCount: 0, maxAttempts: 3, availableAt: new Date(),
    expiresAt: new Date(Date.now() + 600_000), leaseOwner: null, leaseExpiresAt: null, currentAttemptId: null, lastErrorCode: 'EVIDENCE_REQUIRED',
  }));
  return { request, task };
}

try {
  await m.save(e.UserEntity, Object.entries(ids).filter(([key]) => ['admin','owner','member','auditor','outsider'].includes(key)).map(([key, id]) =>
    m.create(e.UserEntity, { id, email: `${run}-${key}@example.invalid`, passwordHash: 'NO_LOGIN_TEST_FIXTURE', status: 'ACTIVE', systemRole: key === 'admin' ? 'SYSTEM_ADMIN' : 'NONE', mfaConfirmedAt: new Date() })));
  await m.save(e.UserSessionEntity, [session(ids.admin), session(ids.owner, true), session(ids.owner, false), session(ids.member), session(ids.auditor), session(ids.outsider)]);
  await m.save(e.ProjectEntity, m.create(e.ProjectEntity, { id: ids.project, slug: run, name: run, status: 'ACTIVE', createdBy: ids.owner }));
  await m.save(e.MembershipEntity, [
    m.create(e.MembershipEntity, { id: randomUUID(), projectId: ids.project, userId: ids.owner, role: 'PROJECT_OWNER', createdBy: ids.owner }),
    m.create(e.MembershipEntity, { id: randomUUID(), projectId: ids.project, userId: ids.member, role: 'PROJECT_MEMBER', createdBy: ids.owner }),
    m.create(e.MembershipEntity, { id: randomUUID(), projectId: ids.project, userId: ids.auditor, role: 'AUDITOR', createdBy: ids.owner }),
  ]);
  const projectToken = issueOpaqueToken('prj');
  await m.save(e.ProjectTokenEntity, m.create(e.ProjectTokenEntity, { id: ids.token, projectId: ids.project, name: run, status: 'ACTIVE',
    tokenDigest: tokenDigest(projectToken, process.env.TOKEN_PEPPER), displayPrefix: projectToken.slice(0, 12), displaySuffix: projectToken.slice(-6),
    expiresAt: new Date(Date.now() + 600_000), revokedAt: null, createdBy: ids.owner }));
  await m.save(e.PolicyVersionEntity, m.create(e.PolicyVersionEntity, { id: ids.policy, projectId: ids.project, version: 1,
    allowedEndpoint: '/v1/responses', allowedModel: 'gpt-4.1-mini-2025-04-14', maxRequestsPerMinute: 100, maxConcurrency: 10,
    maxInputChars: 256, effectiveAt: new Date(), createdBy: ids.owner }));

  const executed = await fixture(1); const notExecuted = await fixture(2); const cancelled = await fixture(3); const raced = await fixture(4); const noCall = await fixture(5, false); const adminCancelled = await fixture(6, false);
  const path = task => `/projects/${ids.project}/automation-tasks/${task.id}/disposition`;
  const cancelBody = { decision: 'CANCEL', reason: 'Evidence is insufficient; keep the call in manual review.' };
  for (const [actor, key] of [[ids.member,'true'],[ids.auditor,'true'],[ids.outsider,'true']]) {
    assert.equal((await api('http://api:3000', tokens.get(`${actor}:${key}`), path(cancelled.task), cancelBody)).status, 404);
  }
  assert.equal((await api('http://api:3000', tokens.get(`${ids.owner}:false`), path(cancelled.task), cancelBody)).status, 403);
  assert.equal((await api('http://api:3000', tokens.get(`${ids.owner}:true`), path(cancelled.task), { decision: 'CANCEL', reason: 'too short' })).status, 400);
  assert.equal((await api('http://api:3000', tokens.get(`${ids.owner}:true`), path(noCall.task), { decision: 'CONFIRM_EXECUTED', reason: 'This conclusion has a documented evidence reference.', evidence_reference: 'EVD-10-NO-CALL' })).status, 400);

  const marker = '<img src=x onerror=alert(1)> =CMD()';
  const executedBody = { decision: 'CONFIRM_EXECUTED', reason: `Operator reviewed independent evidence ${marker}`, evidence_reference: 'EVD-10-EXECUTED' };
  const first = await api('http://api:3000', tokens.get(`${ids.owner}:true`), path(executed.task), executedBody);
  assert.equal(first.status, 201); assert.equal(first.body.replay, false);
  const replay = await api('http://api-secondary:3000', tokens.get(`${ids.owner}:true`), path(executed.task), executedBody);
  assert.equal(replay.status, 201); assert.equal(replay.body.id, first.body.id); assert.equal(replay.body.replay, true);
  assert.equal((await api('http://api-secondary:3000', tokens.get(`${ids.owner}:true`), path(executed.task), { ...executedBody, decision: 'CANCEL' })).status, 409);
  const executedRequest = await m.findOneByOrFail(e.GatewayRequestEntity, { id: executed.request.id });
  assert.equal(executedRequest.state, 'CLOSED'); assert.equal(executedRequest.upstreamResponseId, null);
  assert.equal(executedRequest.outputText, null); assert.equal(executedRequest.usage, null);

  const notResult = await api('http://api-secondary:3000', tokens.get(`${ids.owner}:true`), path(notExecuted.task), {
    decision: 'CONFIRM_NOT_EXECUTED', reason: 'Independent provider evidence confirms that execution did not occur.', evidence_reference: 'EVD-10-NOT-EXECUTED' });
  assert.equal(notResult.status, 201);
  assert.equal((await m.findOneByOrFail(e.GatewayRequestEntity, { id: notExecuted.request.id })).state, 'CONFIRMED_NOT_EXECUTED');
  assert.equal((await api('http://api:3000', tokens.get(`${ids.owner}:true`), path(cancelled.task), cancelBody)).status, 201);
  assert.equal((await m.findOneByOrFail(e.GatewayRequestEntity, { id: cancelled.request.id })).state, 'MANUAL_REVIEW');
  assert.equal((await api('http://api-secondary:3000', tokens.get(`${ids.admin}:true`), path(adminCancelled.task), cancelBody)).status, 201);

  const raceBodies = [
    { decision: 'CONFIRM_NOT_EXECUTED', reason: 'First independent evidence supports a non-execution conclusion.', evidence_reference: 'EVD-10-RACE-A' },
    { decision: 'CONFIRM_EXECUTED', reason: 'Conflicting independent evidence supports an execution conclusion.', evidence_reference: 'EVD-10-RACE-B' },
  ];
  const raceResults = await Promise.all(raceBodies.map((body, index) => api(index ? 'http://api-secondary:3000' : 'http://api:3000', tokens.get(`${ids.owner}:true`), path(raced.task), body)));
  assert.deepEqual(raceResults.map(result => result.status).sort(), [201, 409]);
  assert.equal(await m.countBy(e.ManualDispositionEntity, { taskId: raced.task.id }), 1);

  assert.equal(await m.countBy(e.ManualDispositionEntity, { projectId: ids.project }), 5);
  assert.equal(await m.countBy(e.AutomationActionEntity, { actionType: 'CONFIRM_EXECUTED' }) >= 1, true);
  assert.equal(await m.countBy(e.AuditEventEntity, { projectId: ids.project, action: 'AUTOMATION_MANUAL_DISPOSITION', outcome: 'SUCCESS' }), 5);
  assert.equal(await m.countBy(e.AuditEventEntity, { projectId: ids.project, action: 'AUTOMATION_MANUAL_DISPOSITION', outcome: 'DENIED' }), 3);
  const transitionText = JSON.stringify(await m.findBy(e.CallTransitionEntity, { projectId: ids.project }));
  assert.equal(transitionText.includes(marker), false);
  let updateRejected = false; let deleteRejected = false;
  try { await m.query('UPDATE manual_dispositions SET reason = $1 WHERE project_id = $2', ['tampered disposition reason', ids.project]); } catch (error) { updateRejected = String(error).includes('append-only'); }
  try { await m.query('DELETE FROM manual_dispositions WHERE project_id = $1', [ids.project]); } catch (error) { deleteRejected = String(error).includes('append-only'); }
  assert.equal(updateRejected, true); assert.equal(deleteRejected, true);
  assert.equal(await m.query('SELECT verify_audit_chain($1) AS valid', [ids.project]).then(rows => rows[0].valid), true);

  console.log(JSON.stringify({ owner_and_system_admin_allowed: true, unauthorized_and_stale_denied: true, decision_semantics: true, no_fabricated_upstream_result: true,
    identical_replay_idempotent: true, conflicting_concurrency_single_winner: true, disposition_append_only: true,
    reason_absent_from_transition_metadata: true, audit_chain_valid: true, passed: true }));
} finally {
  const userIds = [ids.admin, ids.owner, ids.member, ids.auditor, ids.outsider];
  await m.createQueryBuilder().update(e.UserSessionEntity).set({ revokedAt: new Date() }).where('user_id IN (:...userIds)', { userIds }).execute();
  await m.update(e.ProjectTokenEntity, { id: ids.token }, { status: 'DISABLED', revokedAt: new Date() });
  await m.update(e.ProjectEntity, { id: ids.project }, { status: 'DISABLED' });
  await m.createQueryBuilder().update(e.UserEntity).set({ status: 'DISABLED' }).where('id IN (:...userIds)', { userIds }).execute();
  await dataSource.destroy();
}
