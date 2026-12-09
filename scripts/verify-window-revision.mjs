import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { withIsolatedPostgres } from './lib/isolated-postgres.mjs';
import { OnlineRuleWorker } from '../apps/api/dist/online-rules/online-rule-worker.js';
import * as e from '../apps/api/dist/access/access.entities.js';

process.env.ONLINE_RULE_MODE = 'observe';
process.env.ONLINE_RULE_ACTION_MODE = 'disabled';
await withIsolatedPostgres('window-revision-', async db => {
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

  const call = await m.save(e.GatewayRequestEntity, { id: randomUUID(), requestId: randomUUID(), projectId: project.id,
      projectTokenId: token.id, policyVersionId: policy.id, policyVersion: 1, idempotencyKey: randomUUID(), requestDigest: 'a'.repeat(64),
      state: 'EXECUTION_UNKNOWN', model, maxOutputTokens: 8 });
  await db.query(`INSERT INTO online_rule_events (id, operation_key, project_id, gateway_request_id, entry_request_id,
    policy_version_id,policy_version,kind,gateway_inflight,window_start)
    VALUES ($1,$2,$3,$4,$5,$6,1,'ADMITTED',1,date_trunc('minute',now())-interval '5 minutes')`,
    [randomUUID(), randomUUID(), project.id, call.id, randomUUID(), policy.id]);
  const worker = new OnlineRuleWorker(db);
  const window = async () => (await db.query('SELECT * FROM online_rule_windows WHERE project_id=$1', [project.id]))[0];
  assert.equal(await worker.runOne(), true);
  const before = await window();
  assert.equal(before.status, 'INSUFFICIENT_EVIDENCE');
  assert.ok(before.quality_codes.includes('MISSING_USAGE'));
  await m.update(e.GatewayRequestEntity, call.id, { state: 'CONFIRMED_NOT_EXECUTED' });
  assert.equal(await worker.recheckOne(), true);
  assert.equal((await window()).status, 'LATE_REVISION');
  const work = await Promise.all([worker.runOne(), new OnlineRuleWorker(db).runOne()]);
  assert.equal(work.filter(Boolean).length, 1);
  const after = await window();
  assert.equal(after.id, before.id);
  assert.equal(after.status, 'COMPLETE');
  assert.equal(after.summary.confirmed_not_executed_count, 1);
  assert.equal(after.summary.known_average_total_tokens, null);
  assert.notEqual(after.source_hash, before.source_hash);
  assert.equal(await worker.runOne(), false);
  console.log('PostgreSQL late outcome: fresh hash, closed window, one writer, repeat idle');
});
