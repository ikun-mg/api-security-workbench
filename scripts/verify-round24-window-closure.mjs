// This run is restricted to disposable loopback PostgreSQL and the local controlled Harness.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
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
import { appendAdmissionEvent } from '../apps/api/dist/online-rules/online-rule-events.js';

assert.equal(process.env.ROUND24_LOCAL_REGRESSION, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5437');
assert.equal(database.pathname, '/gateway_round24');
assert.equal(process.env.ONLINE_RULE_MODE, 'observe');
assert.equal(process.env.UPSTREAM_MODE, 'harness');
assert.equal(process.env.HARNESS_BASE_URL, 'http://127.0.0.1:4104');
assert.ok(process.env.HARNESS_CONTROL_TOKEN?.startsWith('round24-local-'));

const harness = process.env.HARNESS_BASE_URL;
const control = { authorization: `Bearer ${process.env.HARNESS_CONTROL_TOKEN}` };
const execFileAsync = promisify(execFile);
const model = 'gpt-4.1-mini-2025-04-14';
const runId = randomUUID();
const owner = randomUUID();
let initialized = false;
const secondSource = new DataSource(dataSource.options);
let secondReady = false;
try {
  await dataSource.initialize();
  initialized = true;
  await dataSource.runMigrations();
  const manager = dataSource.manager;
  await manager.save(UserEntity, manager.create(UserEntity, { id: owner,
    email: `${runId}@example.invalid`, passwordHash: 'NO_LOGIN_LOCAL_FIXTURE', status: 'DISABLED', systemRole: 'NONE' }));
  async function fixture(label) {
    const project = await manager.save(ProjectEntity, manager.create(ProjectEntity, {
      id: randomUUID(), slug: `r24-${label}-${randomUUID()}`, name: `round24-${label}`, createdBy: owner,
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
      id: randomUUID(), projectId: project.id, name: `round24-${label}`,
      tokenDigest: randomBytes(32), displayPrefix: 'round24', displaySuffix: 'fake',
      expiresAt: new Date(Date.now() + 600_000), createdBy: owner,
    }));
    return { project, policy, context: { project, token } };
  }
  const a = await fixture('a');
  const b = await fixture('b');
  const reject = await fixture('reject');
  const automation = new AutomationService(dataSource);
  const gateway = new GatewayService(dataSource.getRepository(GatewayRequestEntity),
    dataSource.getRepository(AuditEventEntity), dataSource, automation);
  const request = { model, input: `round24-private-${runId}`, max_output_tokens: 32 };
  const idempotencyA = `round24-a-${runId}`;
  const normalA = await gateway.create(a.context, `entry-a-${runId}`, idempotencyA, request);
  assert.equal(normalA.httpStatus, 200);
  const normalB = await gateway.create(b.context, `entry-b-${runId}`, `round24-b-${runId}`, request);
  assert.equal(normalB.httpStatus, 200);
  const replayEntry = `same-entry-${runId}`;
  const [replay1, replay2] = await Promise.all([
    gateway.create(a.context, replayEntry, idempotencyA, request),
    gateway.create(a.context, replayEntry, idempotencyA, request),
  ]);
  assert.equal(replay1.payload.replayed, true);
  assert.equal(replay2.payload.replayed, true);
  const harnessA = await fetch(`${harness}/_control/runs/${normalA.payload.request_id}`, { headers: control }).then((r) => r.json());
  assert.equal(harnessA.length, 1);
  assert.deepEqual((await manager.findBy(OnlineRuleEventEntity, { projectId: a.project.id })).map((row) => row.kind).sort(),
    ['ADMITTED', 'IDEMPOTENCY_REPLAY']);
  assert.equal(await manager.countBy(OnlineRuleWindowEntity, { projectId: a.project.id }), 1);
  const observer = new OnlineRuleWorker(dataSource);
  assert.equal(await observer.runOne(), false);
  assert.equal((await manager.findOneByOrFail(OnlineRuleWindowEntity, { projectId: a.project.id })).status, 'OPEN');

  // Compress only this disposable fixture's clock to test the three-minute eligibility gate.
  await manager.query(`UPDATE online_rule_events SET window_start = date_trunc('minute',now()) - interval '5 minutes'
    WHERE project_id IN ($1,$2)`, [a.project.id, b.project.id]);
  await manager.query(`UPDATE online_rule_windows SET window_start = date_trunc('minute',now()) - interval '5 minutes'
    WHERE project_id IN ($1,$2)`, [a.project.id, b.project.id]);
  async function workerProcess() {
    const { stdout } = await execFileAsync(process.execPath, ['scripts/verify-round24-worker-once.mjs'],
      { cwd: process.cwd(), env: process.env, timeout: 60_000 });
    return JSON.parse(stdout.trim()).claimed;
  }
  const claims = await Promise.all([workerProcess(), workerProcess()]);
  assert.deepEqual(claims.sort(), [true, true]);
  assert.equal(await observer.runOne(), false);
  const oldWindows = await manager.find(OnlineRuleWindowEntity, { where: [{ projectId: a.project.id }, { projectId: b.project.id }] });
  assert.equal(oldWindows.length, 2);
  assert.ok(oldWindows.every((row) => row.status === 'COMPLETE' && row.summary.decision === 'OBSERVATION_ONLY'));

  // Force an already published current-minute window to exercise a late admission without waiting three minutes.
  await gateway.create(a.context, `late-first-${runId}`, idempotencyA, request);
  const currentWindow = await manager.findOneOrFail(OnlineRuleWindowEntity, {
    where: { projectId: a.project.id, status: 'OPEN' }, order: { windowStart: 'DESC' },
  });
  const fixtureSummary = { fixture: 'published-before-late-event' };
  await manager.update(OnlineRuleWindowEntity, { id: currentWindow.id }, {
    status: 'COMPLETE', summary: fixtureSummary, assessedAt: new Date(), sourceHash: 'a'.repeat(64), qualityCodes: [],
  });
  await gateway.create(a.context, `late-second-${runId}`, idempotencyA, request);
  const lateWindow = await manager.findOneByOrFail(OnlineRuleWindowEntity, { id: currentWindow.id });
  assert.equal(lateWindow.status, 'LATE_REVISION');
  assert.deepEqual(lateWindow.summary, fixtureSummary);
  assert.ok(lateWindow.qualityCodes.includes('LATE_EVENT'));
  assert.equal(lateWindow.sourceHash, 'a'.repeat(64));

  // Controlled row-lock interleaving: an event that commits after assessment invalidates the old verdict.
  const second = await manager.query('SELECT EXTRACT(SECOND FROM clock_timestamp()) AS second');
  if (Number(second[0].second) > 40) {
    await new Promise((resolve) => setTimeout(resolve, Math.ceil((61 - Number(second[0].second)) * 1_000)));
  }
  const race = await fixture('race');
  const normalRace = await gateway.create(race.context, `race-first-${runId}`, `race-key-${runId}`, request);
  assert.equal(normalRace.httpStatus, 200);
  const raceRequest = await manager.findOneByOrFail(GatewayRequestEntity, { projectId: race.project.id });
  const raceWindow = await manager.findOneByOrFail(OnlineRuleWindowEntity, { projectId: race.project.id });
  await secondSource.initialize();
  secondReady = true;
  let releaseWindowLock = () => {};
  let signalLocked = () => {};
  const windowLocked = new Promise((resolve) => { signalLocked = resolve; });
  const release = new Promise((resolve) => { releaseWindowLock = resolve; });
  const assessment = dataSource.transaction(async (tx) => {
    await tx.query('SELECT id FROM online_rule_windows WHERE id=$1 FOR UPDATE', [raceWindow.id]);
    signalLocked();
    await release;
    await tx.query(`UPDATE online_rule_windows SET status='COMPLETE',
      summary='{"fixture":"assessed-before-event-commit"}'::jsonb,
      source_hash=$2, assessed_at=clock_timestamp() WHERE id=$1`, [raceWindow.id, 'b'.repeat(64)]);
  });
  await windowLocked;
  let appendFinished = false;
  const lateAppend = secondSource.transaction((tx) => appendAdmissionEvent(tx, raceRequest,
    `race-late-${runId}`, 'IDEMPOTENCY_REPLAY')).then(() => { appendFinished = true; });
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(appendFinished, false);
  } finally {
    releaseWindowLock();
  }
  await Promise.all([assessment, lateAppend]);
  const raced = await manager.findOneByOrFail(OnlineRuleWindowEntity, { id: raceWindow.id });
  assert.equal(raced.status, 'LATE_REVISION');
  assert.deepEqual(raced.summary, { fixture: 'assessed-before-event-commit' });
  assert.ok(raced.qualityCodes.includes('LATE_EVENT'));

  await manager.query(`CREATE FUNCTION round24_reject_event() RETURNS trigger AS $$ BEGIN
    IF NEW.project_id = '${reject.project.id}'::uuid THEN RAISE EXCEPTION 'round24_fixture_reject'; END IF;
    RETURN NEW; END; $$ LANGUAGE plpgsql`);
  await manager.query(`CREATE TRIGGER round24_reject_before_insert BEFORE INSERT ON online_rule_events
    FOR EACH ROW EXECUTE FUNCTION round24_reject_event()`);
  const rejectedClientId = `round24-rejected-${runId}`;
  await assert.rejects(gateway.create(reject.context, randomUUID(), `round24-failed-${runId}`,
    { ...request, client_request_id: rejectedClientId }));
  assert.equal(await manager.countBy(GatewayRequestEntity, { projectId: reject.project.id }), 0);
  const rejectedHarness = await fetch(`${harness}/_control/clients/${rejectedClientId}`, { headers: control }).then((r) => r.json());
  assert.equal(rejectedHarness.length, 0);
  await manager.query('DROP TRIGGER round24_reject_before_insert ON online_rule_events');
  await manager.query('DROP FUNCTION round24_reject_event()');

  assert.equal(await manager.countBy(AutomationTaskEntity, { projectId: a.project.id }), 0);
  assert.equal(await manager.countBy(ChannelStateEntity, { projectId: a.project.id }), 0);
  console.log(JSON.stringify({ evidence_id: 'EVD-24-001', run_id: runId,
    source: 'ISOLATED_POSTGRES_AND_CONTROLLED_LOCAL_HARNESS', duplicate_entry_replay: true,
    normal_upstream_posts: harnessA.length, prebuilt_open_not_early: true,
    dual_worker_process_claims: claims, old_windows_complete: oldWindows.length,
    late_event_status: lateWindow.status, old_summary_unchanged: true,
    row_lock_interleaving_status: raced.status,
    insert_failure_zero_send: true, no_new_automation_or_channel_action: true, passed: true }));
} finally {
  if (secondReady) await secondSource.destroy();
  if (initialized) await dataSource.destroy();
}
