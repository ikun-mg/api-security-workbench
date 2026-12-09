import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { withIsolatedPostgres } from './lib/isolated-postgres.mjs';
import * as e from '../apps/api/dist/access/access.entities.js';
import { encryptValue, hashPassword, issueOpaqueToken, tokenDigest } from '../apps/api/dist/security/secrets.js';
import { issueTotpSecret, totpAt } from '../apps/api/dist/security/totp.js';

await withIsolatedPostgres('manual-hold-', async db => {
  Object.assign(process.env, { APP_ROLE: 'api', NODE_ENV: 'test', DATABASE_ENABLED: 'true', BOOTSTRAP_ENABLED: 'false',
    UPSTREAM_MODE: 'openai', UPSTREAM_WF08_REF: 'WF08-LOCAL-TEST', JWT_SECRET: randomBytes(48).toString('hex'),
    ONLINE_RULE_MODE: 'disabled', ONLINE_RULE_ACTION_MODE: 'disabled', FIXED_RULE_SEARCH_ENABLED: 'false' });
  const clientFetch = globalThis.fetch;
  let upstreamAttempts = 0;
  globalThis.fetch = async () => { upstreamAttempts++; throw new Error('upstream network forbidden in this regression'); };
  const { AppModule } = await import('../apps/api/dist/app.module.js');
  const { configureApplication } = await import('../apps/api/dist/bootstrap.js');
  const app = await NestFactory.create(AppModule, { logger: false, bodyParser: false, abortOnError: false });
  try {
    configureApplication(app);
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const m = db.manager;
    const password = randomUUID();
    const passwordHash = await hashPassword(password);
    async function actor(label, systemRole = 'NONE') {
      const secret = issueTotpSecret();
      const encrypted = encryptValue(secret, process.env.CREDENTIAL_MASTER_KEY);
      const user = await m.save(e.UserEntity, { id: randomUUID(), email: label + '@example.invalid', status: 'ACTIVE',
        systemRole, passwordHash, mfaConfirmedAt: new Date(), mfaCiphertext: encrypted.ciphertext,
        mfaNonce: encrypted.nonce, mfaAuthTag: encrypted.authTag });
      const token = issueOpaqueToken('usr');
      await m.save(e.UserSessionEntity, { id: randomUUID(), userId: user.id, tokenDigest: tokenDigest(token, process.env.TOKEN_PEPPER),
        lastSeenAt: new Date(), expiresAt: new Date(Date.now() + 600_000) });
      return { user, token, secret };
    }
    const admin = await actor('admin', 'SYSTEM_ADMIN'), owner = await actor('owner'), outsider = await actor('other-owner');
    const member = await actor('member'), auditor = await actor('auditor');
    async function project(slug, lead) {
      const row = await m.save(e.ProjectEntity, { id: randomUUID(), name: slug, slug, createdBy: lead.user.id });
      await membership(row, lead, 'PROJECT_OWNER');
      await m.save(e.ChannelStateEntity, { id: randomUUID(), projectId: row.id, status: 'MANUAL_HOLD',
        lastReason: 'AUTOMATION_ATTEMPT_FAILED', consecutiveFailures: 3, probeAttempts: 0 });
      return row;
    }
    async function membership(row, person, role) {
      await m.save(e.MembershipEntity, { id: randomUUID(), projectId: row.id, userId: person.user.id, role, createdBy: admin.user.id });
    }
    const target = await project('target', owner), other = await project('other', outsider);
    await membership(target, member, 'PROJECT_MEMBER');
    await membership(target, auditor, 'AUDITOR');
    const body = { reason: 'Operator reviewed incident evidence and approved channel admission.', evidence_reference: 'fixture/incident-91' };
    const route = '/projects/' + target.id + '/channel/';
    async function post(path, person, input, key) {
      const res = await clientFetch(base + '/api/v1' + path, { method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json', ...(key ? { 'x-client-request-id': key } : {}),
          ...(person ? { authorization: 'Bearer ' + person.token } : {}) }, body: JSON.stringify(input) });
      return { status: res.status, data: await res.json() };
    }
    const resume = (person, key = randomUUID(), input = body) => post(route + 'resume-openai-hold', person, input, key);
    const state = projectId => m.findOneByOrFail(e.ChannelStateEntity, { projectId });
    const statuses = {};
    async function expect(label, request, status) {
      const result = await request;
      assert.equal(result.status, status, label + ': ' + JSON.stringify(result.data));
      statuses[label] = result.status;
      return result.data;
    }
    await expect('noSession', resume(null), 401);
    await expect('noRecentMfa', resume(admin), 403);
    for (const person of [admin, owner, outsider, member, auditor]) {
      assert.equal((await post('/auth/reauth', person, { password, otp: totpAt(person.secret, Date.now()) })).status, 201);
    }
    for (const [label, person] of Object.entries({ owner, outsider, member, auditor })) {
      await expect(label, resume(person), 404);
    }
    await expect('invalidEvidence', resume(admin, randomUUID(), { ...body, evidence_reference: '' }), 400);
    await expect('fixedRuleRouteOnHold', post(route + 'resume', admin, body), 409);
    const requestToken = await m.save(e.ProjectTokenEntity, { id: randomUUID(), projectId: target.id, name: 'fixture', status: 'DISABLED',
      tokenDigest: randomBytes(32), displayPrefix: 'test', displaySuffix: 'test', expiresAt: new Date(), createdBy: admin.user.id });
    const policy = await m.save(e.PolicyVersionEntity, { id: randomUUID(), projectId: target.id, version: 1, allowedEndpoint: '/v1/responses',
      allowedModel: 'fixture', maxRequestsPerMinute: 5, maxConcurrency: 1, maxInputChars: 50, effectiveAt: new Date(), createdBy: admin.user.id });
    const unknown = await m.save(e.GatewayRequestEntity, { id: randomUUID(), projectId: target.id, projectTokenId: requestToken.id,
      requestId: randomUUID(), idempotencyKey: randomUUID(), requestDigest: 'a'.repeat(64), model: 'fixture', maxOutputTokens: 4,
      policyVersionId: policy.id, policyVersion: 1, state: 'EXECUTION_UNKNOWN' });
    const task = await m.save(e.AutomationTaskEntity, { id: randomUUID(), projectId: target.id, type: 'RECONCILE_CALL',
      gatewayRequestId: unknown.id, status: 'RETRY_WAIT', ruleId: 'AUT-003', operationKey: 'reconcile:' + unknown.id,
      payload: {}, availableAt: new Date(), expiresAt: new Date(Date.now() + 600_000) });
    await expect('pendingReconciliation', resume(admin), 409);
    await m.update(e.AutomationTaskEntity, task.id, { status: 'MANUAL_REQUIRED' });
    await m.update(e.ChannelStateEntity, { projectId: target.id }, { lastReason: 'EVIDENCE_CONFLICT' });
    await expect('unknownHoldCause', resume(admin), 409);
    await m.update(e.ChannelStateEntity, { projectId: target.id }, { lastReason: 'AUTOMATION_ATTEMPT_FAILED' });
    assert.equal((await state(target.id)).status, 'MANUAL_HOLD');
    assert.equal(await m.count(e.OnlineRuleActionEntity), 0);
    const key = randomUUID();
    const concurrent = await Promise.all([resume(admin, key), resume(admin, key)]);
    assert.deepEqual(concurrent.map(r => r.status), [201, 201]);
    assert.deepEqual(concurrent.map(r => r.data.replay).sort(), [false, true]);
    assert.equal(concurrent[0].data.action_id, concurrent[1].data.action_id);
    await expect('conflictingReplay', resume(admin, key, { ...body, evidence_reference: 'fixture/other' }), 409);
    await expect('alreadyActiveNewKey', resume(admin), 409);
    await m.update(e.UserEntity, admin.user.id, { systemRole: 'NONE' });
    await expect('demotedReplay', resume(admin, key), 404);
    const active = await state(target.id);
    assert.equal(active.status, 'ACTIVE');
    assert.equal(active.lastReason, 'MANUAL_OPENAI_RESUME');
    assert.equal(active.consecutiveFailures, 0);
    assert.equal((await state(other.id)).status, 'MANUAL_HOLD');
    assert.equal((await m.findOneByOrFail(e.GatewayRequestEntity, { id: unknown.id })).state, 'EXECUTION_UNKNOWN');
    assert.equal(await m.count(e.GatewayRequestEntity), 1);
    assert.equal((await m.findOneByOrFail(e.AutomationTaskEntity, { id: task.id })).status, 'MANUAL_REQUIRED');
    assert.equal(await m.count(e.AutomationTaskEntity), 1);
    const ledger = await m.find(e.OnlineRuleActionEntity);
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].actorUserId, admin.user.id);
    assert.equal(ledger[0].reason, body.reason);
    assert.equal(ledger[0].evidenceReference, body.evidence_reference);
    const success = await m.findBy(e.AuditEventEntity, { projectId: target.id, action: 'CHANNEL_MANUAL_RESUME', outcome: 'SUCCESS' });
    assert.equal(success.length, 1);
    assert.equal(success[0].metadata.action_id, ledger[0].id);
    const denied = await m.findBy(e.AuditEventEntity, { projectId: target.id, action: 'CHANNEL_MANUAL_RESUME', outcome: 'DENIED' });
    assert.equal(denied.length, 5);
    // A replay acknowledges the old action even if a later incident has frozen the channel again.
    await m.update(e.UserEntity, admin.user.id, { systemRole: 'SYSTEM_ADMIN' });
    await m.update(e.ChannelStateEntity, { projectId: target.id }, { status: 'MANUAL_HOLD', lastReason: 'AUTOMATION_ATTEMPT_FAILED' });
    const replay = await expect('replayAfterNewHold', resume(admin, key), 201);
    assert.equal(replay.replay, true);
    assert.equal((await state(target.id)).status, 'MANUAL_HOLD');
    assert.equal(await m.count(e.OnlineRuleActionEntity), 1);
    // The existing fixed-rule release remains scoped to its own pause reason.
    process.env.UPSTREAM_MODE = 'harness';
    process.env.HARNESS_BASE_URL = 'http://127.0.0.1';
    await expect('otherModeOnHold', resume(admin), 409);
    await m.update(e.ChannelStateEntity, { projectId: target.id }, { status: 'AUTO_PAUSED', lastReason: 'ONLINE_FIXED_RULE_CONFIRMED' });
    await expect('ownerFixedRuleRelease', post(route + 'resume', owner, body), 201);
    assert.equal(upstreamAttempts, 0);
    console.log(JSON.stringify({ postgres: (await db.query('SHOW server_version'))[0].server_version,
      statuses, adminConcurrent: concurrent.map(r => ({ http: r.status, replay: r.data.replay })),
      afterAdminRelease: active.status, otherProject: (await state(other.id)).status, openAiActionRows: ledger.length,
      successfulAudits: success.length, deniedAudits: denied.length, upstreamAttempts }, null, 2));
  } finally {
    globalThis.fetch = clientFetch;
    await app.close();
  }
});
