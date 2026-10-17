// Disposable loopback PostgreSQL + real local Harness only. Never point this at the demonstration database.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import dataSource from '../apps/api/dist/database/data-source.js';
import {
  AuditEventEntity, GatewayRequestEntity, OnlineRuleEventEntity, OnlineRuleWindowEntity,
  PolicyVersionEntity, ProjectEntity, ProjectTokenEntity, UpstreamServiceEntity, UserEntity,
} from '../apps/api/dist/access/access.entities.js';
import { AutomationService } from '../apps/api/dist/automation/automation.service.js';
import { GatewayService } from '../apps/api/dist/gateway/gateway.service.js';
import { OnlineRuleWorker } from '../apps/api/dist/online-rules/online-rule-worker.js';

assert.equal(process.env.ROUND23_LOCAL_REGRESSION, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5436');
assert.equal(database.pathname, '/gateway_round23');
assert.equal(process.env.ONLINE_RULE_MODE, 'observe');
assert.equal(process.env.UPSTREAM_MODE, 'harness');
assert.equal(process.env.HARNESS_BASE_URL, 'http://127.0.0.1:4103');
assert.ok(process.env.HARNESS_CONTROL_TOKEN?.startsWith('round23-local-'));

const harness = process.env.HARNESS_BASE_URL;
const control = { authorization: `Bearer ${process.env.HARNESS_CONTROL_TOKEN}`, 'content-type': 'application/json' };
const model = 'gpt-4.1-mini-2025-04-14';
const execFileAsync = promisify(execFile);
const runId = randomUUID();
const owner = randomUUID();
let firstReady = false;
try {
  await dataSource.initialize();
  firstReady = true;
  await dataSource.runMigrations();
  const manager = dataSource.manager;
  await manager.save(UserEntity, manager.create(UserEntity, { id: owner,
    email: `${runId}@example.invalid`, passwordHash: 'NO_LOGIN_LOCAL_FIXTURE', status: 'DISABLED', systemRole: 'NONE' }));
  const automation = new AutomationService(dataSource);
  const gateway = new GatewayService(dataSource.getRepository(GatewayRequestEntity),
    dataSource.getRepository(AuditEventEntity), dataSource, automation);
  async function fixture(label) {
    const project = await manager.save(ProjectEntity, manager.create(ProjectEntity, {
      id: randomUUID(), slug: `r23-${label}-${randomUUID()}`, name: `round23-${label}`, createdBy: owner,
    }));
    await manager.save(UpstreamServiceEntity, manager.create(UpstreamServiceEntity, {
      id: randomUUID(), projectId: project.id, kind: 'OPENAI_RESPONSES', baseUrl: harness,
      allowedModel: model, updatedBy: owner,
    }));
    const policy = await manager.save(PolicyVersionEntity, manager.create(PolicyVersionEntity, {
      id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
      allowedModel: model, maxRequestsPerMinute: 20, maxConcurrency: 4,
      maxInputChars: 1000, effectiveAt: new Date(), createdBy: owner,
    }));
    const token = await manager.save(ProjectTokenEntity, manager.create(ProjectTokenEntity, {
      id: randomUUID(), projectId: project.id, name: `round23-${label}`,
      tokenDigest: randomBytes(32), displayPrefix: 'round23', displaySuffix: 'fake',
      expiresAt: new Date(Date.now() + 600_000), createdBy: owner,
    }));
    return { project, policy, token, context: { project, token } };
  }
  const normal = await fixture('normal');
  const unknown = await fixture('unknown');
  const failedInsert = await fixture('failed-insert');
  const request = { model, input: `round23-private-input-${runId}`, max_output_tokens: 32 };
  const normalKey = `round23-normal-${runId}`;
  let result = await gateway.create(normal.context, randomUUID(), normalKey, request);
  assert.equal(result.httpStatus, 200);
  const normalRequestId = result.payload.request_id;
  result = await gateway.create(normal.context, randomUUID(), normalKey, request);
  assert.equal(result.payload.replayed, true);
  const harnessNormal = await fetch(`${harness}/_control/runs/${normalRequestId}`, { headers: control }).then((r) => r.json());
  assert.equal(harnessNormal.length, 1);
  const normalEvents = await manager.findBy(OnlineRuleEventEntity, { projectId: normal.project.id });
  assert.deepEqual(normalEvents.map((event) => event.kind).sort(), ['ADMITTED', 'IDEMPOTENCY_REPLAY']);
  assert.equal(normalEvents[0].policyVersionId, normal.policy.id);

  const clientRequestId = `round23-timeout-${runId}`;
  const configured = await fetch(`${harness}/_control/scenarios/${clientRequestId}`, {
    method: 'PUT', headers: control, body: JSON.stringify({ scenario: 'timeout_without_response_id' }),
  });
  assert.equal(configured.status, 200);
  result = await gateway.create(unknown.context, randomUUID(), `round23-unknown-${runId}`,
    { ...request, client_request_id: clientRequestId });
  assert.equal(result.httpStatus, 202);
  const unknownRecord = await manager.findOneByOrFail(GatewayRequestEntity, { projectId: unknown.project.id });
  assert.equal(unknownRecord.state, 'EXECUTION_UNKNOWN');
  assert.equal(unknownRecord.usage, null);
  const harnessUnknown = await fetch(`${harness}/_control/runs/${unknownRecord.requestId}`, { headers: control }).then((r) => r.json());
  assert.equal(harnessUnknown.length, 1);

  await manager.query(`CREATE FUNCTION round23_reject_event() RETURNS trigger AS $$ BEGIN
    IF NEW.project_id = '${failedInsert.project.id}'::uuid THEN RAISE EXCEPTION 'round23_fixture_reject'; END IF;
    RETURN NEW; END; $$ LANGUAGE plpgsql`);
  await manager.query(`CREATE TRIGGER round23_reject_before_insert BEFORE INSERT ON online_rule_events
    FOR EACH ROW EXECUTE FUNCTION round23_reject_event()`);
  const rejectedKey = `round23-rejected-${runId}`;
  const rejectedClientId = `round23-rejected-client-${runId}`;
  await assert.rejects(gateway.create(failedInsert.context, randomUUID(), rejectedKey,
    { ...request, client_request_id: rejectedClientId }));
  assert.equal(await manager.countBy(GatewayRequestEntity, { projectId: failedInsert.project.id }), 0);
  assert.equal(await manager.countBy(OnlineRuleEventEntity, { projectId: failedInsert.project.id }), 0);
  const rejectedHarness = await fetch(`${harness}/_control/clients/${rejectedClientId}`, { headers: control }).then((r) => r.json());
  assert.equal(rejectedHarness.length, 0);
  await manager.query('DROP TRIGGER round23_reject_before_insert ON online_rule_events');
  await manager.query('DROP FUNCTION round23_reject_event()');

  // Compress only the fixture's DB event time to exercise the three-minute eligibility gate without waiting.
  await manager.query(`UPDATE online_rule_events SET window_start = date_trunc('minute', now()) - interval '5 minutes'
    WHERE project_id IN ($1,$2)`, [normal.project.id, unknown.project.id]);
  async function runWorkerProcess() {
    const { stdout } = await execFileAsync(process.execPath, ['scripts/verify-round23-worker-once.mjs'],
      { cwd: process.cwd(), env: process.env, timeout: 20_000 });
    return JSON.parse(stdout.trim()).claimed;
  }
  const claims = await Promise.all([runWorkerProcess(), runWorkerProcess()]);
  assert.deepEqual(claims.sort(), [true, true]);
  const workerA = new OnlineRuleWorker(dataSource);
  assert.equal(await workerA.runOne(), false);
  const windows = await manager.find(OnlineRuleWindowEntity, { order: { projectId: 'ASC' } });
  assert.equal(windows.length, 2);
  const normalWindow = windows.find((window) => window.projectId === normal.project.id);
  const unknownWindow = windows.find((window) => window.projectId === unknown.project.id);
  assert.equal(normalWindow.status, 'COMPLETE');
  assert.equal(normalWindow.summary.admitted_count, 1);
  assert.equal(normalWindow.summary.idempotency_replay_count, 1);
  assert.equal(normalWindow.summary.decision, 'OBSERVATION_ONLY');
  assert.equal(unknownWindow.status, 'INSUFFICIENT_EVIDENCE');
  assert.ok(unknownWindow.qualityCodes.includes('UNKNOWN_OUTCOME'));
  assert.equal(unknownWindow.summary.known_average_total_tokens, null);
  const sourceRows = await manager.query(`SELECT e.operation_key,e.entry_request_id,e.kind,w.summary::text
    FROM online_rule_events e JOIN online_rule_windows w ON w.project_id=e.project_id
    WHERE e.project_id IN ($1,$2)`, [normal.project.id, unknown.project.id]);
  const serialized = JSON.stringify(sourceRows);
  assert.ok(!serialized.includes(request.input));
  assert.ok(!serialized.includes(normalKey));
  assert.ok(!serialized.includes(rejectedKey));
  assert.equal(await manager.countBy(OnlineRuleWindowEntity, { projectId: normal.project.id }), 1);
  assert.equal(await manager.countBy(OnlineRuleWindowEntity, { projectId: unknown.project.id }), 1);

  await manager.update(GatewayRequestEntity, { id: unknownRecord.id }, { usage: { total_tokens: 7 } });
  assert.equal(await workerA.runOne(), false);
  const revised = await manager.findOneByOrFail(OnlineRuleWindowEntity, { id: unknownWindow.id });
  assert.equal(revised.status, 'LATE_REVISION');
  assert.ok(revised.qualityCodes.includes('LATE_OUTCOME'));

  console.log(JSON.stringify({ evidence_id: 'EVD-23-001', run_id: runId,
    source: 'ISOLATED_POSTGRES_AND_REAL_LOCAL_HARNESS', normal_upstream_posts: harnessNormal.length,
    unknown_upstream_posts: harnessUnknown.length, events: normalEvents.length + 1,
    windows: windows.length, dual_worker_claims: claims, normal_status: normalWindow.status,
    unknown_status: unknownWindow.status, late_status: revised.status,
    insert_failure_zero_send: true, secrets_absent: true, observation_only: true, passed: true }));
} finally {
  if (firstReady) await dataSource.destroy();
}
