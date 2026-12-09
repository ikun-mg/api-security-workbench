import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { withIsolatedPostgres } from './lib/isolated-postgres.mjs';
import { ObservabilityService } from '../apps/api/dist/observability/observability.service.js';
import * as e from '../apps/api/dist/access/access.entities.js';

await withIsolatedPostgres('call-evidence-', async db => {
  const m = db.manager;
  const owner = await m.save(e.UserEntity, { id: randomUUID(), email: 'owner@example.invalid', passwordHash: 'NO_LOGIN', systemRole: 'SYSTEM_ADMIN' });
  const project = await m.save(e.ProjectEntity, { id: randomUUID(), slug: 'repeat-outage', name: 'repeat outage', createdBy: owner.id });
  const model = 'fixture';
  const token = await m.save(e.ProjectTokenEntity, { id: randomUUID(), projectId: project.id, name: 'fixture',
    tokenDigest: randomBytes(32), displayPrefix: 'fixture', displaySuffix: 'test', expiresAt: new Date(Date.now() + 600_000), createdBy: owner.id });
  await m.save(e.UpstreamServiceEntity, { id: randomUUID(), projectId: project.id, kind: 'OPENAI_RESPONSES',
    baseUrl: 'https://api.openai.com/v1', allowedModel: model, updatedBy: owner.id });
  const policy = await m.save(e.PolicyVersionEntity, { id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
    allowedModel: model, maxRequestsPerMinute: 100, maxConcurrency: 10, maxInputChars: 128, effectiveAt: new Date(), createdBy: owner.id });

  const repo = name => db.getRepository(e[name + 'Entity']);
  const service = new ObservabilityService(...['Project', 'Membership', 'GatewayRequest', 'CallTransition',
    'AutomationTask', 'AutomationAttempt', 'ChannelState', 'AuditEvent', 'NodeHeartbeat', 'ManualDisposition'].map(repo));
  const context = { user: owner };
  const other = await repo('Project').save({ id: randomUUID(), name: 'Other', slug: 'other', createdBy: owner.id });
  const checkScope = async expected => {
    assert.equal((await service.overview(context, project.id, randomUUID())).data_scope.upstream, expected);
    const exported = await service.export(context, project.id, 'json', randomUUID());
    assert.equal(JSON.parse(exported.body).upstream_source, expected);
  };
  await checkScope('MISSING');
  for (const [upstreamResponseId, expected] of [[null, 'MISSING'], ['unknown', 'MISSING'], ['resp_fixture', 'PROVIDER_RESPONSE_ID'], ['hresp_fixture', 'SIMULATED_HARNESS']]) {
    const call = await repo('GatewayRequest').save({ id: randomUUID(), requestId: randomUUID(), projectId: project.id,
      projectTokenId: token.id, policyVersionId: policy.id, policyVersion: 1, idempotencyKey: randomUUID(), requestDigest: 'a'.repeat(64),
      state: 'EXECUTION_CONFIRMED', model, maxOutputTokens: 8, upstreamResponseId });
    const entry = randomUUID();
    const audit = { actorUserId: owner.id, projectId: project.id, requestId: entry, resourceType: 'GATEWAY_REQUEST', action: 'GATEWAY_ADMITTED', outcome: 'SUCCESS', metadata: {} };
    const linked = await repo('AuditEvent').save({ ...audit, id: randomUUID(), resourceId: call.id });
    await repo('AuditEvent').save({ ...audit, id: randomUUID(), resourceId: randomUUID(), requestId: call.requestId });
    await repo('AuditEvent').save({ ...audit, id: randomUUID(), projectId: other.id, resourceId: call.id });
    const detail = await service.callDetail(context, project.id, call.requestId, randomUUID());
    assert.deepEqual(detail.audit_events.map(row => row.id), [linked.id]);
    assert.equal(detail.audit_events[0].request_id, entry);
    assert.equal(detail.evidence_scope.upstream, expected);
    await checkScope(expected === 'SIMULATED_HARNESS' ? 'MIXED' : expected);
  }
  assert.equal((await service.overview(context, other.id, randomUUID())).data_scope.upstream, 'MISSING');
  console.log('PostgreSQL receipt classification: detail, overview and exported rows agree');
});
