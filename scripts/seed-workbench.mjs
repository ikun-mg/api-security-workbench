// Runs inside the workbench API container. Creates the one allowlisted Harness project if it is missing.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import ds from '/workspace/apps/api/dist/database/data-source.js';
import * as e from '/workspace/apps/api/dist/access/access.entities.js';

const projectId = process.env.ONLINE_RULE_HARNESS_PROJECT_ID;
assert.equal(process.env.UPSTREAM_MODE, 'harness');
assert.notEqual(process.env.NODE_ENV, 'production');
assert.ok(projectId, 'Workbench project id is required');
const model = 'gpt-4.1-mini-2025-04-14';
await ds.initialize();
try {
  await ds.transaction(async tx => {
    if (await tx.findOneBy(e.ProjectEntity, { id: projectId })) return;
    const owner = await tx.findOneByOrFail(e.UserEntity, { systemRole: 'SYSTEM_ADMIN', status: 'ACTIVE' });
    await tx.save(e.ProjectEntity, { id: projectId, slug: 'workbench', name: '全流程工作台', createdBy: owner.id, status: 'ACTIVE' });
    await tx.save(e.MembershipEntity, { id: randomUUID(), projectId, userId: owner.id, role: 'PROJECT_OWNER', createdBy: owner.id });
    await tx.save(e.UpstreamServiceEntity, { id: randomUUID(), projectId, kind: 'OPENAI_RESPONSES', baseUrl: 'https://api.openai.com/v1', allowedModel: model, updatedBy: owner.id });
    await tx.save(e.PolicyVersionEntity, { id: randomUUID(), projectId, version: 1, allowedEndpoint: '/v1/responses', allowedModel: model,
      maxRequestsPerMinute: 60, maxConcurrency: 4, maxInputChars: 500, effectiveAt: new Date(), createdBy: owner.id });
    await tx.save(e.AuditEventEntity, tx.create(e.AuditEventEntity, { id: randomUUID(), projectId, actorUserId: owner.id, requestId: randomUUID(),
      action: 'LOCAL_WORKBENCH_PROJECT_CREATED', outcome: 'SUCCESS', resourceType: 'PROJECT', resourceId: projectId, metadata: { source: 'local-fixture', upstream: 'SIMULATED_HARNESS' } }));
  });
} finally { await ds.destroy(); }
