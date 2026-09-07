// Local Compose audit and recovery fixture. Never run against production.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import dataSource from '/workspace/apps/api/dist/database/data-source.js';
import * as e from '/workspace/apps/api/dist/access/access.entities.js';

assert.equal(process.env.ROUND08_LOCAL_RECOVERY, '1');
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'postgres');
const [command, fixtureId] = process.argv.slice(2);
await dataSource.initialize();
const m = dataSource.manager;

try {
  if (command === 'start') {
    const id = randomUUID();
    const userId = randomUUID();
    const policyId = randomUUID();
    const tokenId = randomUUID();
    const gatewayId = randomUUID();
    const taskId = randomUUID();
    await m.save(e.UserEntity, m.create(e.UserEntity, { id: userId, email: `recovery-${id}@example.invalid`,
      passwordHash: 'NO_LOGIN_RECOVERY_FIXTURE', status: 'DISABLED', systemRole: 'NONE' }));
    await m.save(e.ProjectEntity, m.create(e.ProjectEntity, { id, slug: `recovery-${id}`, name: `recovery-${id}`, status: 'ACTIVE', createdBy: userId }));
    await m.save(e.MembershipEntity, m.create(e.MembershipEntity, { id: randomUUID(), projectId: id, userId, role: 'PROJECT_OWNER', createdBy: userId }));
    await m.save(e.ProjectTokenEntity, m.create(e.ProjectTokenEntity, { id: tokenId, projectId: id, name: 'revoked-recovery-token', status: 'DISABLED',
      tokenDigest: randomBytes(32), displayPrefix: 'prj_fixture', displaySuffix: 'closed', expiresAt: new Date(Date.now() + 600_000), revokedAt: new Date(), createdBy: userId }));
    await m.save(e.UpstreamServiceEntity, m.create(e.UpstreamServiceEntity, { id: randomUUID(), projectId: id, kind: 'OPENAI_RESPONSES',
      baseUrl: 'https://api.openai.com/v1', allowedModel: 'gpt-4.1-mini-2025-04-14', status: 'ACTIVE', updatedBy: userId }));
    await m.save(e.PolicyVersionEntity, m.create(e.PolicyVersionEntity, { id: policyId, projectId: id, version: 1, allowedEndpoint: '/v1/responses',
      allowedModel: 'gpt-4.1-mini-2025-04-14', maxRequestsPerMinute: 10, maxConcurrency: 2, maxInputChars: 128, effectiveAt: new Date(), createdBy: userId }));
    await m.save(e.GatewayRequestEntity, m.create(e.GatewayRequestEntity, { id: gatewayId, requestId: `recovery-${id}`, projectId: id,
      projectTokenId: tokenId, idempotencyKey: `recovery-${id}`, requestDigest: 'a'.repeat(64), model: 'gpt-4.1-mini-2025-04-14', maxOutputTokens: 32,
      clientRequestId: null, policyVersionId: policyId, policyVersion: 1, state: 'EXECUTION_UNKNOWN', upstreamResponseId: null,
      outputText: null, usage: null, errorCode: 'UPSTREAM_RESULT_UNKNOWN' }));
    await m.save(e.AutomationTaskEntity, m.create(e.AutomationTaskEntity, { id: taskId, projectId: id, gatewayRequestId: gatewayId,
      type: 'RECONCILE_CALL', status: 'MANUAL_REQUIRED', ruleId: 'AUT-004', operationKey: `recovery-${id}`, payload: {}, attemptCount: 0,
      maxAttempts: 3, availableAt: new Date(), expiresAt: new Date(Date.now() + 600_000), leaseOwner: null, leaseExpiresAt: null,
      currentAttemptId: null, lastErrorCode: 'TRUSTED_RESPONSE_ID_MISSING' }));

    await Promise.all(Array.from({ length: 20 }, (_, index) => m.insert(e.AuditEventEntity, {
      id: randomUUID(), projectId: id, actorUserId: userId, requestId: `audit-${id}-${index}`,
      action: 'RECOVERY_FIXTURE', outcome: 'SUCCESS', resourceType: 'PROJECT', resourceId: id, metadata: { index },
    })));
    const rows = await m.find(e.AuditEventEntity, { where: { projectId: id }, order: { chainSequence: 'ASC' } });
    assert.deepEqual(rows.map(row => Number(row.chainSequence)), Array.from({ length: 20 }, (_, index) => index + 1));
    const [{ valid }] = await m.query('SELECT verify_audit_chain($1::uuid) AS valid', [id]);
    assert.equal(valid, true);
    const [{ invalid_scopes: invalidScopes, scope_count: scopeCount }] = await m.query(`
      SELECT count(*) FILTER (WHERE NOT verify_audit_chain(project_id))::int AS invalid_scopes,
             count(*)::int AS scope_count
      FROM (SELECT DISTINCT project_id FROM audit_events) scopes`);
    assert.equal(invalidScopes, 0);
    assert.ok(scopeCount >= 1);
    let updateRejected = false; let deleteRejected = false;
    try { await m.query('UPDATE audit_events SET action = $1 WHERE id = $2', ['TAMPERED', rows[5].id]); }
    catch (error) { updateRejected = String(error).includes('append-only'); }
    try { await m.query('DELETE FROM audit_events WHERE id = $1', [rows[7].id]); }
    catch (error) { deleteRejected = String(error).includes('append-only'); }
    assert.equal(updateRejected, true); assert.equal(deleteRejected, true);
    const [snapshot] = await m.query(`SELECT
      (SELECT count(*)::int FROM projects WHERE id=$1) AS projects,
      (SELECT count(*)::int FROM project_tokens WHERE project_id=$1 AND status='DISABLED' AND revoked_at IS NOT NULL) AS revoked_tokens,
      (SELECT count(*)::int FROM policy_versions WHERE project_id=$1) AS policies,
      (SELECT count(*)::int FROM gateway_requests WHERE project_id=$1) AS requests,
      (SELECT count(*)::int FROM automation_tasks WHERE project_id=$1) AS tasks,
      (SELECT count(*)::int FROM audit_events WHERE project_id=$1) AS audits,
      (SELECT encode(last_hash,'hex') FROM audit_chain_heads WHERE scope_key=$1::text) AS head_hash`, [id]);
    console.log(JSON.stringify({ project_id: id, user_id: userId, snapshot,
      concurrent_chain_verified: true, all_scope_chains_verified: true, verified_scope_count: scopeCount,
      update_rejected: true, delete_rejected: true }));
  } else if (command === 'finish') {
    assert.match(fixtureId ?? '', /^[0-9a-f-]{36}$/);
    const project = await m.findOneByOrFail(e.ProjectEntity, { id: fixtureId });
    await m.update(e.ProjectTokenEntity, { projectId: fixtureId }, { status: 'DISABLED', revokedAt: new Date() });
    await m.update(e.ProjectEntity, { id: fixtureId }, { status: 'DISABLED' });
    await m.update(e.UserEntity, { id: project.createdBy }, { status: 'DISABLED' });
    console.log(JSON.stringify({ fixture_disabled: true }));
  } else {
    throw new Error('Expected start or finish command');
  }
} finally {
  await dataSource.destroy();
}
