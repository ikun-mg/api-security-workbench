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
  const policy = await m.save(e.PolicyVersionEntity, { id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
    allowedModel: model, maxRequestsPerMinute: 100, maxConcurrency: 10, maxInputChars: 128, effectiveAt: new Date(), createdBy: owner.id });

  Object.assign(process.env, { UPSTREAM_MODE: 'harness', ONLINE_RULE_ACTION_MODE: 'controlled-harness-auto-pause',
    ONLINE_RULE_HARNESS_PROJECT_ID: project.id });
  const firstStart = new Date(Math.floor(Date.now() / 60000) * 60000 - 6 * 60000);
  const secondStart = new Date(+firstStart + 60000);
  const event = (callId, start, kind) => db.query(`INSERT INTO online_rule_events
    (id,operation_key,project_id,gateway_request_id,entry_request_id,policy_version_id,policy_version,kind,gateway_inflight,window_start)
    VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,$9)`, [randomUUID(), randomUUID(), project.id, callId, randomUUID(),
    policy.id, kind, kind === 'ADMITTED' ? 1 : null, start]);
  let unknownId;
  for (const start of [firstStart, secondStart]) {
    for (let i = 0; i < 10; i++) {
      const unknown = start === secondStart && i === 9;
      const call = await m.save(e.GatewayRequestEntity, { id: randomUUID(), requestId: randomUUID(), projectId: project.id,
        projectTokenId: token.id, policyVersionId: policy.id, policyVersion: 1, idempotencyKey: randomUUID(), requestDigest: 'a'.repeat(64),
        state: unknown ? 'EXECUTION_UNKNOWN' : 'CONFIRMED_NOT_EXECUTED', model, maxOutputTokens: 8 });
      if (unknown) unknownId = call.id;
      await event(call.id, start, 'ADMITTED');
      if (i < 2) await event(call.id, start, 'IDEMPOTENCY_REPLAY');
    }
  }
  const worker = new OnlineRuleWorker(db);
  const window = async () => (await db.query('SELECT * FROM online_rule_windows WHERE project_id=$1 AND window_start=$2', [project.id, secondStart]))[0];
  assert.equal(await worker.runOne(), true);
  assert.equal(await worker.runOne(), true);
  assert.equal(await m.countBy(e.OnlineRuleActionEntity, { projectId: project.id }), 0);
  const before = await window();
  assert.equal(before.status, 'INSUFFICIENT_EVIDENCE');
  assert.ok(before.quality_codes.includes('MISSING_USAGE'));
  await m.update(e.GatewayRequestEntity, unknownId, { state: 'CONFIRMED_NOT_EXECUTED' });
  assert.equal(await worker.recheckOne(), true);
  if ((await window()).status !== 'LATE_REVISION') assert.equal(await worker.recheckOne(), true);
  assert.equal((await window()).status, 'LATE_REVISION');
  const work = await Promise.all([worker.runOne(), new OnlineRuleWorker(db).runOne()]);
  assert.equal(work.filter(Boolean).length, 1);
  const after = await window();
  assert.equal(after.id, before.id);
  assert.equal(after.status, 'COMPLETE');
  assert.equal(after.summary.confirmed_not_executed_count, 10);
  assert.equal(after.summary.known_average_total_tokens, null);
  assert.notEqual(after.source_hash, before.source_hash);
  assert.equal(await worker.runOne(), false);
  const actions = await m.findBy(e.OnlineRuleActionEntity, { projectId: project.id });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].secondSourceHash, after.source_hash);
  assert.equal((await m.findOneByOrFail(e.ChannelStateEntity, { projectId: project.id })).status, 'AUTO_PAUSED');
  console.log('PostgreSQL late outcome: fresh hash, closed adjacent pair, one action across concurrent workers');
});
