// Disposable loopback PostgreSQL and controlled local Harness only.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import dataSource from '../apps/api/dist/database/data-source.js';
import {
  AuditEventEntity, AutomationTaskEntity, ChannelStateEntity, GatewayRequestEntity,
  OnlineRuleEventEntity, OnlineRuleWindowEntity, PolicyVersionEntity, ProjectEntity,
  ProjectTokenEntity, UpstreamServiceEntity, UserEntity,
} from '../apps/api/dist/access/access.entities.js';
import { AutomationService } from '../apps/api/dist/automation/automation.service.js';
import { GatewayService } from '../apps/api/dist/gateway/gateway.service.js';
import { OnlineRuleWorker } from '../apps/api/dist/online-rules/online-rule-worker.js';

assert.equal(process.env.ROUND25_LOCAL_REGRESSION, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5438');
assert.equal(database.pathname, '/gateway_round25');
assert.equal(process.env.ONLINE_RULE_MODE, 'observe');
assert.equal(process.env.UPSTREAM_MODE, 'harness');
assert.equal(process.env.HARNESS_BASE_URL, 'http://127.0.0.1:4105');
assert.ok(process.env.HARNESS_CONTROL_TOKEN?.startsWith('round25-local-'));

const harness = process.env.HARNESS_BASE_URL;
const control = { authorization: `Bearer ${process.env.HARNESS_CONTROL_TOKEN}`, 'content-type': 'application/json' };
const model = 'gpt-4.1-mini-2025-04-14';
const runId = randomUUID();
const owner = randomUUID();
const secondSource = new DataSource(dataSource.options);
let initialized = false;
let secondReady = false;
try {
  await dataSource.initialize();
  initialized = true;
  await dataSource.runMigrations();
  await secondSource.initialize();
  secondReady = true;
  const manager = dataSource.manager;
  await manager.save(UserEntity, manager.create(UserEntity, { id: owner,
    email: `${runId}@example.invalid`, passwordHash: 'NO_LOGIN_LOCAL_FIXTURE',
    status: 'DISABLED', systemRole: 'NONE' }));
  async function fixture(label) {
    const project = await manager.save(ProjectEntity, manager.create(ProjectEntity, {
      id: randomUUID(), slug: `r25-${label}-${randomUUID()}`, name: `round25-${label}`, createdBy: owner,
    }));
    await manager.save(UpstreamServiceEntity, manager.create(UpstreamServiceEntity, {
      id: randomUUID(), projectId: project.id, kind: 'OPENAI_RESPONSES', baseUrl: harness,
      allowedModel: model, updatedBy: owner,
    }));
    await manager.save(PolicyVersionEntity, manager.create(PolicyVersionEntity, {
      id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
      allowedModel: model, maxRequestsPerMinute: 20, maxConcurrency: 4,
      maxInputChars: 1000, effectiveAt: new Date(), createdBy: owner,
    }));
    const token = await manager.save(ProjectTokenEntity, manager.create(ProjectTokenEntity, {
      id: randomUUID(), projectId: project.id, name: `round25-${label}`,
      tokenDigest: randomBytes(32), displayPrefix: 'round25', displaySuffix: 'fake',
      expiresAt: new Date(Date.now() + 600_000), createdBy: owner,
    }));
    return { project, context: { project, token } };
  }
  const normal = await fixture('normal');
  const other = await fixture('other');
  const unknown = await fixture('unknown');
  const open = await fixture('open');
  const noEvent = await fixture('no-event');
  const rollback = await fixture('rollback');
  const request = { model, input: `round25-synthetic-${runId}`, max_output_tokens: 32 };
  const automation = new AutomationService(dataSource);
  const gateway = new GatewayService(dataSource.getRepository(GatewayRequestEntity),
    dataSource.getRepository(AuditEventEntity), dataSource, automation);
  const observer = new OnlineRuleWorker(dataSource);
  async function recheckUntil(windowId, expectedStatus = 'LATE_REVISION') {
    const startedAt = new Date();
    await manager.query(`UPDATE online_rule_windows
      SET last_verified_at=clock_timestamp()-interval '1 minute' WHERE id=$1`, [windowId]);
    for (let attempt = 0; attempt < 16; attempt++) {
      const checked = await observer.recheckOne();
      const window = await manager.findOneByOrFail(OnlineRuleWindowEntity, { id: windowId });
      if (window.status === expectedStatus && window.lastVerifiedAt >= startedAt) return window;
      assert.equal(checked, true, 'fair recheck did not reach the target window');
    }
    throw new Error('round25_recheck_starved');
  }

  async function call(item, label, extra = {}) {
    const result = await gateway.create(item.context, `round25-entry-${label}-${runId}`,
      `round25-key-${label}-${runId}`, { ...request, ...extra });
    const stored = await manager.findOneByOrFail(GatewayRequestEntity, { projectId: item.project.id });
    return { result, stored };
  }
  const normalCall = await call(normal, 'normal');
  assert.equal(normalCall.result.httpStatus, 200);
  await call(other, 'other');
  await call(rollback, 'rollback');
  const unknownClientId = `r25-unknown-${runId}`;
  const scenario = await fetch(`${harness}/_control/scenarios/${unknownClientId}`, {
    method: 'PUT', headers: control, body: JSON.stringify({ scenario: 'timeout_without_response_id' }),
  });
  assert.equal(scenario.status, 200);
  const unknownCall = await call(unknown, 'unknown', { client_request_id: unknownClientId });
  assert.equal(unknownCall.stored.state, 'EXECUTION_UNKNOWN');
  await call(open, 'open');
  process.env.ONLINE_RULE_MODE = 'disabled';
  let noEventCall;
  try { noEventCall = await call(noEvent, 'no-event'); }
  finally { process.env.ONLINE_RULE_MODE = 'observe'; }
  assert.equal(await manager.countBy(OnlineRuleEventEntity, { projectId: noEvent.project.id }), 0);

  const published = [normal, other, unknown, rollback];
  for (const item of published) {
    await manager.query(`UPDATE online_rule_events SET window_start = date_trunc('minute',now()) - interval '5 minutes'
      WHERE project_id=$1`, [item.project.id]);
    await manager.query(`UPDATE online_rule_windows SET window_start = date_trunc('minute',now()) - interval '5 minutes'
      WHERE project_id=$1`, [item.project.id]);
  }
  // The transaction's now() predates the assessment, but its result change commits after it.
  const longTx = dataSource.createQueryRunner();
  await longTx.connect();
  await longTx.startTransaction();
  const txStart = new Date((await longTx.query('SELECT now() AS t'))[0].t);
  try {
    for (let i = 0; i < published.length; i++) assert.equal(await observer.runOne(), true);
    assert.equal(await observer.runOne(), false);
    const prior = await manager.findOneByOrFail(OnlineRuleWindowEntity, { projectId: normal.project.id });
    const otherPrior = await manager.findOneByOrFail(OnlineRuleWindowEntity, { projectId: other.project.id });
    const unknownPrior = await manager.findOneByOrFail(OnlineRuleWindowEntity, { projectId: unknown.project.id });
    assert.equal(prior.status, 'COMPLETE');
    assert.equal(unknownPrior.status, 'INSUFFICIENT_EVIDENCE');
    assert.ok(txStart < prior.assessedAt);
    const oldSummary = prior.summary;
    const oldHash = prior.sourceHash;
    const oldAssessedAt = prior.assessedAt;
    const oldTokens = Number(normalCall.stored.usage.total_tokens);
    await longTx.query(`UPDATE gateway_requests SET usage=jsonb_set(usage,'{total_tokens}',to_jsonb($2::integer)),
      updated_at=now() WHERE id=$1`, [normalCall.stored.id, oldTokens + 1]);
    await longTx.commitTransaction();
    const changed = await manager.findOneByOrFail(GatewayRequestEntity, { id: normalCall.stored.id });
    assert.ok(changed.updatedAt < oldAssessedAt);
    // The old timestamp predicate missed this; the independent hash sweep must not.
    const revised = await recheckUntil(prior.id);
    assert.equal(revised.status, 'LATE_REVISION');
    assert.ok(revised.qualityCodes.includes('LATE_OUTCOME'));
    assert.deepEqual(revised.summary, oldSummary);
    assert.equal(revised.sourceHash, oldHash);
    assert.deepEqual(revised.assessedAt, oldAssessedAt);
    assert.equal((await manager.findOneByOrFail(OnlineRuleWindowEntity, { id: otherPrior.id })).status, 'COMPLETE');

    // OPEN windows are not falsely described as revised.
    const openRequest = await manager.findOneByOrFail(GatewayRequestEntity, { projectId: open.project.id });
    await manager.query(`UPDATE gateway_requests SET usage=jsonb_set(usage,'{total_tokens}',to_jsonb(777::integer))
      WHERE id=$1`, [openRequest.id]);
    assert.equal((await manager.findOneByOrFail(OnlineRuleWindowEntity, { projectId: open.project.id })).status, 'OPEN');

    const unknownTasksBefore = await manager.countBy(AutomationTaskEntity, { projectId: unknown.project.id });
    await manager.query(`UPDATE gateway_requests SET state='EXECUTION_CONFIRMED',
      usage='{"input_tokens":3,"output_tokens":4,"total_tokens":7}'::jsonb WHERE id=$1`, [unknownCall.stored.id]);
    const unknownRevised = await recheckUntil(unknownPrior.id);
    assert.equal(unknownRevised.status, 'LATE_REVISION');
    assert.ok(unknownRevised.qualityCodes.includes('LATE_OUTCOME'));
    assert.equal(await manager.countBy(AutomationTaskEntity, { projectId: unknown.project.id }), unknownTasksBefore);

    await manager.query(`UPDATE gateway_requests SET usage=jsonb_set(usage,'{total_tokens}',to_jsonb(888::integer))
      WHERE id=$1`, [normalCall.stored.id]);
    const again = await manager.findOneByOrFail(OnlineRuleWindowEntity, { id: prior.id });
    assert.equal(again.qualityCodes.filter((code) => code === 'LATE_OUTCOME').length, 1);

    // A rolled-back source change must not cause an observation revision.
    const rollbackRequest = await manager.findOneByOrFail(GatewayRequestEntity, { projectId: rollback.project.id });
    const rollbackWindow = await manager.findOneByOrFail(OnlineRuleWindowEntity, { projectId: rollback.project.id });
    const rollbackTx = secondSource.createQueryRunner();
    await rollbackTx.connect();
    try {
      await rollbackTx.startTransaction();
      await rollbackTx.query(`UPDATE gateway_requests SET usage=jsonb_set(usage,'{total_tokens}',to_jsonb(999::integer))
        WHERE id=$1`, [rollbackRequest.id]);
      await rollbackTx.rollbackTransaction();
    } finally { await rollbackTx.release(); }
    await recheckUntil(rollbackWindow.id, 'COMPLETE');
    assert.equal((await manager.findOneByOrFail(OnlineRuleWindowEntity, { id: rollbackWindow.id })).status, 'COMPLETE');

    // No event in disabled mode means result changes cannot invent an observation window.
    await manager.query(`UPDATE gateway_requests SET usage=jsonb_set(usage,'{total_tokens}',to_jsonb(111::integer))
      WHERE id=$1`, [noEventCall.stored.id]);
    assert.equal(await manager.countBy(OnlineRuleWindowEntity, { projectId: noEvent.project.id }), 0);

    // Assessment owns the observation row first; authority updates must NOT wait on it.
    const afterAssessment = await fixture('after-assessment');
    const afterCall = await call(afterAssessment, 'after-assessment');
    const afterWindow = await manager.findOneByOrFail(OnlineRuleWindowEntity,
      { projectId: afterAssessment.project.id });
    const assessmentTx = secondSource.createQueryRunner();
    await assessmentTx.connect();
    await assessmentTx.startTransaction();
    let outcomeFinished = false;
    try {
      await assessmentTx.query('SELECT id FROM online_rule_windows WHERE id=$1 FOR UPDATE', [afterWindow.id]);
      const lateOutcome = manager.query(`UPDATE gateway_requests
        SET usage=jsonb_set(usage,'{total_tokens}',to_jsonb(333::integer)) WHERE id=$1`,
      [afterCall.stored.id]).then(() => { outcomeFinished = true; });
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(outcomeFinished, true);
      await assessmentTx.query(`UPDATE online_rule_windows SET status='COMPLETE',
        summary='{"fixture":"assessed-before-outcome-commit"}'::jsonb,
        source_hash=$2, assessed_at=clock_timestamp() WHERE id=$1`, [afterWindow.id, 'b'.repeat(64)]);
      await assessmentTx.commitTransaction();
      await lateOutcome;
    } finally {
      if (assessmentTx.isTransactionActive) await assessmentTx.rollbackTransaction();
      await assessmentTx.release();
    }
    const afterRevised = await recheckUntil(afterWindow.id);
    assert.equal(afterRevised.status, 'LATE_REVISION');
    assert.deepEqual(afterRevised.summary, { fixture: 'assessed-before-outcome-commit' });

    // Outcome is uncommitted while Worker reads a prior MVCC version; recheck detects it later.
    const beforeAssessment = await fixture('before-assessment');
    const beforeCall = await call(beforeAssessment, 'before-assessment');
    await manager.query(`UPDATE online_rule_events SET window_start=date_trunc('minute',now())-interval '5 minutes'
      WHERE project_id=$1`, [beforeAssessment.project.id]);
    await manager.query(`UPDATE online_rule_windows SET window_start=date_trunc('minute',now())-interval '5 minutes'
      WHERE project_id=$1`, [beforeAssessment.project.id]);
    const resultTx = secondSource.createQueryRunner();
    await resultTx.connect();
    await resultTx.startTransaction();
    try {
      await resultTx.query(`UPDATE gateway_requests
        SET usage=jsonb_set(usage,'{total_tokens}',to_jsonb(444::integer)) WHERE id=$1`,
      [beforeCall.stored.id]);
      assert.equal(await observer.runOne(), true);
      await resultTx.commitTransaction();
    } finally {
      if (resultTx.isTransactionActive) await resultTx.rollbackTransaction();
      await resultTx.release();
    }
    assert.equal(await observer.runOne(), false);
    const beforeWindow = await manager.findOneByOrFail(OnlineRuleWindowEntity,
      { projectId: beforeAssessment.project.id });
    const beforeRevised = await recheckUntil(beforeWindow.id);
    assert.equal(beforeRevised.status, 'LATE_REVISION');
    assert.notEqual(beforeRevised.summary.known_average_total_tokens, 444);

    const harnessNormal = await fetch(`${harness}/_control/runs/${normalCall.result.payload.request_id}`,
      { headers: control }).then((response) => response.json());
    assert.equal(harnessNormal.length, 1);
    assert.equal(await manager.countBy(ChannelStateEntity, { projectId: normal.project.id }), 0);
    console.log(JSON.stringify({ evidence_id: 'EVD-25-001', run_id: runId,
      source: 'ISOLATED_POSTGRES_AND_CONTROLLED_LOCAL_HARNESS',
      transaction_started_before_assessment: txStart < oldAssessedAt,
      updated_at_before_assessment: changed.updatedAt < oldAssessedAt,
      late_complete_status: revised.status, late_unknown_status: unknownRevised.status,
      other_project_unchanged: otherPrior.status === 'COMPLETE', open_window_not_revised: true,
      rollback_kept_complete: true, no_event_no_window: true,
      original_summary_preserved: true, duplicate_quality_code: false,
      both_commit_orders_rechecked: true, authoritative_result_not_blocked_by_observer_lock: true,
      normal_upstream_posts: harnessNormal.length, no_new_channel_action: true, passed: true }));
  } finally {
    if (longTx.isTransactionActive) await longTx.rollbackTransaction();
    await longTx.release();
  }
} finally {
  if (secondReady) await secondSource.destroy();
  if (initialized) await dataSource.destroy();
}
