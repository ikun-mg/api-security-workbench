// Local Compose evidence-workbench regression. Never run against production.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import dataSource from '/workspace/apps/api/dist/database/data-source.js';
import * as e from '/workspace/apps/api/dist/access/access.entities.js';
import { issueOpaqueToken, tokenDigest } from '/workspace/apps/api/dist/security/secrets.js';

assert.equal(process.env.ROUND06_LOCAL_REGRESSION, '1');
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'postgres');
const run = `evidence-${randomUUID()}`;
const ids = { owner: randomUUID(), member: randomUUID(), auditor: randomUUID(), outsider: randomUUID(), project: randomUUID(), otherProject: randomUUID() };
const tokens = {};
await dataSource.initialize();
const m = dataSource.manager;

async function session(userId) {
  const token = issueOpaqueToken('usr');
  await m.save(e.UserSessionEntity, m.create(e.UserSessionEntity, {
    id: randomUUID(), userId, tokenDigest: tokenDigest(token, process.env.TOKEN_PEPPER),
    expiresAt: new Date(Date.now() + 600_000), revokedAt: null, reauthenticatedAt: null, lastSeenAt: new Date(),
  }));
  return token;
}

async function api(token, path) {
  const response = await fetch(`http://api:3000/api/v1${path}`, {
    headers: { authorization: `Bearer ${token}`, 'x-client-request-id': `round06-${randomUUID()}` },
    signal: AbortSignal.timeout(5_000),
  });
  const text = await response.text();
  const isJson = response.headers.get('content-type')?.includes('json');
  return { status: response.status, body: text, json: text && isJson ? JSON.parse(text) : null, headers: response.headers };
}

try {
  for (const [name, id] of Object.entries({ owner: ids.owner, member: ids.member, auditor: ids.auditor, outsider: ids.outsider })) {
    await m.save(e.UserEntity, m.create(e.UserEntity, { id, email: `${run}-${name}@example.invalid`, passwordHash: 'NO_LOGIN_FIXTURE', status: 'ACTIVE', systemRole: 'NONE' }));
    tokens[name] = await session(id);
  }
  for (const [id, suffix, creator] of [[ids.project, 'target', ids.owner], [ids.otherProject, 'other', ids.outsider]]) {
    await m.save(e.ProjectEntity, m.create(e.ProjectEntity, { id, slug: `${run}-${suffix}`, name: `${run}-${suffix}`, status: 'ACTIVE', createdBy: creator }));
  }
  for (const [userId, role] of [[ids.owner, 'PROJECT_OWNER'], [ids.member, 'PROJECT_MEMBER'], [ids.auditor, 'AUDITOR']]) {
    await m.save(e.MembershipEntity, m.create(e.MembershipEntity, { id: randomUUID(), projectId: ids.project, userId, role, createdBy: ids.owner }));
  }
  await m.save(e.MembershipEntity, m.create(e.MembershipEntity, { id: randomUUID(), projectId: ids.otherProject, userId: ids.outsider, role: 'PROJECT_OWNER', createdBy: ids.outsider }));

  const projectTokenId = randomUUID();
  await m.save(e.ProjectTokenEntity, m.create(e.ProjectTokenEntity, {
    id: projectTokenId, projectId: ids.project, name: run, tokenDigest: Buffer.from(randomUUID().replaceAll('-', '').padEnd(64, '0'), 'hex'),
    displayPrefix: 'prj_fixture', displaySuffix: 'closed', expiresAt: new Date(Date.now() + 600_000), revokedAt: null, createdBy: ids.owner,
  }));
  const policyId = randomUUID();
  await m.save(e.PolicyVersionEntity, m.create(e.PolicyVersionEntity, {
    id: policyId, projectId: ids.project, version: 1, allowedEndpoint: '/v1/responses', allowedModel: '=HYPERLINK("https://invalid")',
    maxRequestsPerMinute: 10, maxConcurrency: 2, maxInputChars: 100, effectiveAt: new Date(), createdBy: ids.owner,
  }));
  const gatewayId = randomUUID();
  const evidenceRequestId = randomUUID();
  await m.save(e.GatewayRequestEntity, m.create(e.GatewayRequestEntity, {
    id: gatewayId, requestId: evidenceRequestId, projectId: ids.project, projectTokenId,
    idempotencyKey: run, requestDigest: 'a'.repeat(64), model: '=HYPERLINK("https://invalid")', maxOutputTokens: 32,
    clientRequestId: '<script>must-not-execute</script>', policyVersionId: policyId, policyVersion: 1,
    state: 'EXECUTION_UNKNOWN', upstreamResponseId: 'hresp_fixture', outputText: 'SECRET_OUTPUT_MUST_NOT_EXPORT',
    usage: { input_tokens: 4 }, errorCode: 'UPSTREAM_TIMEOUT',
  }));
  await m.save(e.CallTransitionEntity, m.create(e.CallTransitionEntity, {
    id: randomUUID(), gatewayRequestId: gatewayId, projectId: ids.project, fromState: 'SENDING', toState: 'EXECUTION_UNKNOWN',
    operationId: `${run}:transition`, metadata: { instance_id: 'api-a', input: 'SECRET_INPUT_MUST_NOT_EXPORT', nested: { token: 'SECRET_TOKEN' } },
  }));
  const taskId = randomUUID();
  await m.save(e.AutomationTaskEntity, m.create(e.AutomationTaskEntity, {
    id: taskId, projectId: ids.project, gatewayRequestId: gatewayId, type: 'RECONCILE_CALL', status: 'MANUAL_REQUIRED',
    ruleId: 'AUT-004', operationKey: `${run}:task`, payload: { upstream_api_key: 'SECRET_TASK_MUST_NOT_EXPORT' },
    attemptCount: 1, maxAttempts: 1, availableAt: new Date(), expiresAt: new Date(Date.now() + 60_000),
    leaseOwner: null, leaseExpiresAt: null, currentAttemptId: null, lastErrorCode: 'TRUSTED_ID_MISSING',
  }));
  await m.save(e.AutomationAttemptEntity, m.create(e.AutomationAttemptEntity, {
    id: randomUUID(), taskId, attemptNumber: 1, workerId: 'worker-a', outcome: 'MANUAL_REQUIRED',
    errorCode: 'TRUSTED_ID_MISSING', finishedAt: new Date(),
  }));
  await m.save(e.AuditEventEntity, m.create(e.AuditEventEntity, {
    id: randomUUID(), projectId: ids.project, actorUserId: ids.owner, requestId: evidenceRequestId,
    action: '=HYPERLINK("https://invalid")', outcome: 'DENIED', resourceType: 'GATEWAY_REQUEST', resourceId: gatewayId,
    metadata: { token: 'SECRET_AUDIT_MUST_NOT_EXPORT' },
  }));

  const overview = await api(tokens.member, `/projects/${ids.project}/observability/overview`);
  assert.equal(overview.status, 200);
  assert.equal(overview.json.counts.calls, 1);
  assert.equal(overview.json.counts.execution_unknown, 1);
  assert.equal(overview.json.counts.manual_required, 1);
  assert.equal(overview.json.data_scope.authority, 'REAL_POSTGRESQL');
  assert.equal(overview.json.data_scope.upstream, 'SIMULATED_HARNESS');

  const calls = await api(tokens.member, `/projects/${ids.project}/calls?limit=10`);
  assert.equal(calls.status, 200);
  assert.equal(calls.json.items.length, 1);
  assert.equal(Object.hasOwn(calls.json.items[0], 'output_text'), false);
  assert.equal(Object.hasOwn(calls.json.items[0], 'usage'), false);
  const detail = await api(tokens.member, `/projects/${ids.project}/calls/${evidenceRequestId}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.json.transitions[0].metadata, { instance_id: 'api-a' });
  assert.equal(detail.json.tasks.length, 0);
  assert.deepEqual(detail.json.restricted_sections, ['automation_tasks']);
  assert.equal(JSON.stringify(detail.json).includes('SECRET_'), false);
  const auditorDetail = await api(tokens.auditor, `/projects/${ids.project}/calls/${evidenceRequestId}`);
  assert.equal(auditorDetail.status, 200);
  assert.equal(auditorDetail.json.tasks[0].attempts.length, 1);
  assert.deepEqual(auditorDetail.json.restricted_sections, []);
  assert.match(auditorDetail.json.audit_events[0].event_hash, /^[0-9a-f]{64}$/);
  assert.ok(Number(auditorDetail.json.audit_events[0].chain_sequence) >= 1);

  const memberTasks = await api(tokens.member, `/projects/${ids.project}/automation-tasks`);
  assert.equal(memberTasks.status, 404);
  const memberExport = await api(tokens.member, `/projects/${ids.project}/evidence/export?format=json`);
  assert.equal(memberExport.status, 404);
  const auditorTasks = await api(tokens.auditor, `/projects/${ids.project}/automation-tasks`);
  assert.equal(auditorTasks.status, 200);
  assert.equal(auditorTasks.json.items[0].status, 'MANUAL_REQUIRED');
  assert.equal(JSON.stringify(auditorTasks.json).includes('SECRET_TASK'), false);

  const crossProject = await api(tokens.outsider, `/projects/${ids.project}/calls/${evidenceRequestId}`);
  assert.equal(crossProject.status, 404);
  const crossOverview = await api(tokens.outsider, `/projects/${ids.project}/observability/overview`);
  assert.equal(crossOverview.status, 404);
  assert.equal((await api(tokens.owner, `/projects/${ids.project}/calls?limit=101`)).status, 400);
  assert.equal((await api(tokens.owner, `/projects/${ids.project}/evidence/export?format=xml`)).status, 400);

  const jsonExport = await api(tokens.auditor, `/projects/${ids.project}/evidence/export?format=json`);
  assert.equal(jsonExport.status, 200);
  assert.equal(jsonExport.body.includes('SECRET_'), false);
  assert.equal(jsonExport.body.includes('output_text'), false);
  const jsonDigest = createHash('sha256').update(jsonExport.body, 'utf8').digest('hex');
  assert.equal(jsonExport.headers.get('x-content-sha256'), jsonDigest);
  assert.equal(jsonExport.headers.get('cache-control'), 'no-store');
  assert.ok(jsonExport.headers.get('content-disposition')?.includes(`evidence-${ids.project}.json`));

  const csvExport = await api(tokens.owner, `/projects/${ids.project}/evidence/export?format=csv`);
  assert.equal(csvExport.status, 200);
  assert.ok(csvExport.body.includes('"\'=HYPERLINK(""https://invalid"")"'));
  assert.equal(csvExport.body.includes('SECRET_'), false);
  const csvDigest = createHash('sha256').update(csvExport.body, 'utf8').digest('hex');
  assert.equal(csvExport.headers.get('x-content-sha256'), csvDigest);

  const nodes = await api(tokens.auditor, `/projects/${ids.project}/nodes`);
  assert.equal(nodes.status, 200);
  assert.ok(nodes.json.items.some(node => node.role === 'api' && node.freshness === 'CURRENT'));
  assert.ok(nodes.json.items.some(node => node.role === 'worker' && node.freshness === 'CURRENT'));
  assert.ok(await m.countBy(e.AuditEventEntity, { projectId: ids.project, action: 'EVIDENCE_EXPORT', outcome: 'SUCCESS' }) >= 2);
  assert.ok(await m.countBy(e.AuditEventEntity, { projectId: ids.project, outcome: 'DENIED' }) >= 4);

  console.log(JSON.stringify({
    run, project_id: ids.project, project_member_summary_and_calls: true, security_view_role_enforced: true,
    cross_project_not_found: true, detail_allowlist_and_secret_redaction: true, json_export_digest_verified: true,
    csv_formula_neutralized_and_digest_verified: true, export_audited: true,
    current_node_roles: [...new Set(nodes.json.items.filter(node => node.freshness === 'CURRENT').map(node => node.role))].sort(),
    passed: true,
  }));
} finally {
  const fixtureUsers = Object.values(ids).slice(0, 4);
  await m.createQueryBuilder().update(e.UserSessionEntity).set({ revokedAt: new Date() })
    .where('user_id IN (:...fixtureUsers)', { fixtureUsers }).execute();
  await m.update(e.UserEntity, [{ id: ids.owner }, { id: ids.member }, { id: ids.auditor }, { id: ids.outsider }], { status: 'DISABLED' });
  await m.update(e.ProjectTokenEntity, { projectId: ids.project }, { status: 'DISABLED', revokedAt: new Date() });
  await m.update(e.ProjectEntity, [{ id: ids.project }, { id: ids.otherProject }], { status: 'DISABLED' });
  const activeSessions = await m.createQueryBuilder(e.UserSessionEntity, 'session')
    .where('session.user_id IN (:...fixtureUsers)', { fixtureUsers }).andWhere('session.revoked_at IS NULL').getCount();
  assert.equal(activeSessions, 0, 'round06 fixture sessions must be revoked');
  await dataSource.destroy();
}
