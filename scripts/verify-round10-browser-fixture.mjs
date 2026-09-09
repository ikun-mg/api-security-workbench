import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import dataSource from '/workspace/apps/api/dist/database/data-source.js';
import * as e from '/workspace/apps/api/dist/access/access.entities.js';
import { encryptValue, hashPassword, issueOpaqueToken, tokenDigest } from '/workspace/apps/api/dist/security/secrets.js';
import { issueTotpSecret } from '/workspace/apps/api/dist/security/totp.js';

assert.equal(process.env.ROUND10_BROWSER_FIXTURE, '1');
const [mode, password, userId, projectId, taskId, requestId] = process.argv.slice(2);
await dataSource.initialize(); const m = dataSource.manager;
try {
  if (mode === 'start') {
    assert.ok(password?.length >= 20);
    const ids = { user: randomUUID(), project: randomUUID(), token: randomUUID(), policy: randomUUID(), request: randomUUID(), task: randomUUID() };
    const run = `manual-browser-${randomUUID()}`; const email = `${run}@example.invalid`; const secret = issueTotpSecret();
    const encrypted = encryptValue(secret, process.env.CREDENTIAL_MASTER_KEY);
    const projectToken = issueOpaqueToken('prj');
    await dataSource.transaction(async manager => {
      await manager.save(manager.create(e.UserEntity, { id: ids.user, email, passwordHash: await hashPassword(password), status: 'ACTIVE', systemRole: 'NONE',
        mfaCiphertext: encrypted.ciphertext, mfaNonce: encrypted.nonce, mfaAuthTag: encrypted.authTag, mfaConfirmedAt: new Date(), mfaLastStep: null }));
      await manager.save(manager.create(e.ProjectEntity, { id: ids.project, slug: run, name: `人工处置验证-${run}`, status: 'ACTIVE', createdBy: ids.user }));
      await manager.save(manager.create(e.MembershipEntity, { id: randomUUID(), projectId: ids.project, userId: ids.user, role: 'PROJECT_OWNER', createdBy: ids.user }));
      await manager.save(manager.create(e.ProjectTokenEntity, { id: ids.token, projectId: ids.project, name: run, status: 'ACTIVE', tokenDigest: tokenDigest(projectToken, process.env.TOKEN_PEPPER),
        displayPrefix: projectToken.slice(0, 12), displaySuffix: projectToken.slice(-6), expiresAt: new Date(Date.now() + 600_000), revokedAt: null, createdBy: ids.user }));
      await manager.save(manager.create(e.PolicyVersionEntity, { id: ids.policy, projectId: ids.project, version: 1, allowedEndpoint: '/v1/responses',
        allowedModel: 'gpt-4.1-mini-2025-04-14', maxRequestsPerMinute: 100, maxConcurrency: 10, maxInputChars: 256, effectiveAt: new Date(), createdBy: ids.user }));
      await manager.save(manager.create(e.GatewayRequestEntity, { id: ids.request, requestId: randomUUID(), projectId: ids.project, projectTokenId: ids.token,
        idempotencyKey: run, requestDigest: 'b'.repeat(64), model: 'gpt-4.1-mini-2025-04-14', maxOutputTokens: 32, clientRequestId: null,
        policyVersionId: ids.policy, policyVersion: 1, state: 'EXECUTION_UNKNOWN', upstreamResponseId: null, outputText: null, usage: null, errorCode: 'UPSTREAM_RESULT_UNKNOWN' }));
      await manager.save(manager.create(e.AutomationTaskEntity, { id: ids.task, projectId: ids.project, gatewayRequestId: ids.request, type: 'RECONCILE_CALL', status: 'MANUAL_REQUIRED',
        ruleId: 'AUT-007', operationKey: `${run}:task`, payload: { reason: 'BROWSER_MANUAL_TEST' }, attemptCount: 0, maxAttempts: 3, availableAt: new Date(),
        expiresAt: new Date(Date.now() + 600_000), leaseOwner: null, leaseExpiresAt: null, currentAttemptId: null, lastErrorCode: 'BROWSER_MANUAL_TEST' }));
    });
    process.stdout.write(JSON.stringify({ user_id: ids.user, project_id: ids.project, task_id: ids.task, request_id: ids.request, email, secret, project_name: `人工处置验证-${run}` }));
  } else if (mode === 'finish') {
    for (const value of [userId, projectId, taskId, requestId]) assert.match(value ?? '', /^[0-9a-f-]{36}$/i);
    let task; let request; let dispositionCount; let successAuditCount;
    try {
      task = await m.findOneByOrFail(e.AutomationTaskEntity, { id: taskId });
      request = await m.findOneByOrFail(e.GatewayRequestEntity, { id: requestId });
      dispositionCount = await m.countBy(e.ManualDispositionEntity, { taskId });
      successAuditCount = await m.countBy(e.AuditEventEntity, { projectId, action: 'AUTOMATION_MANUAL_DISPOSITION', outcome: 'SUCCESS' });
    } finally {
      await m.update(e.ProjectTokenEntity, { projectId }, { status: 'DISABLED', revokedAt: new Date() });
      await m.update(e.ProjectEntity, { id: projectId }, { status: 'DISABLED' });
      await m.update(e.UserEntity, { id: userId }, { status: 'DISABLED' });
      await m.createQueryBuilder().update(e.UserSessionEntity).set({ revokedAt: new Date() }).where('user_id = :userId', { userId }).execute();
    }
    assert.equal(task.status, 'CANCELLED'); assert.equal(request.state, 'MANUAL_REVIEW');
    assert.equal(dispositionCount, 1); assert.equal(successAuditCount, 1);
    process.stdout.write(JSON.stringify({ browser_manual_disposition_persisted: true, fixture_disabled: true }));
  } else throw new Error('Use start or finish.');
} finally { await dataSource.destroy(); }
