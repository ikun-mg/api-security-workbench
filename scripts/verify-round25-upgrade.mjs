// Verify upgrade from the pre-trigger schema in a fresh disposable loopback database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import dataSource from '../apps/api/dist/database/data-source.js';
import {
  OnlineRuleWindowEntity, PolicyVersionEntity, ProjectEntity, UserEntity,
} from '../apps/api/dist/access/access.entities.js';

assert.equal(process.env.ROUND25_LOCAL_REGRESSION, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5438');
assert.equal(database.pathname, '/gateway_round25');
const migrations = dataSource.options.migrations;
assert.ok(Array.isArray(migrations));
const oldSource = new DataSource({ ...dataSource.options, migrations: migrations.slice(0, -1) });
const runId = randomUUID();
const owner = randomUUID();
let oldReady = false;
let newReady = false;
try {
  await oldSource.initialize();
  oldReady = true;
  await oldSource.runMigrations();
  const old = oldSource.manager;
  await old.save(UserEntity, old.create(UserEntity, { id: owner,
    email: `${runId}@example.invalid`, passwordHash: 'NO_LOGIN_LOCAL_FIXTURE',
    status: 'DISABLED', systemRole: 'NONE' }));
  const project = await old.save(ProjectEntity, old.create(ProjectEntity, {
    id: randomUUID(), slug: `r25-legacy-${runId}`, name: 'round25-legacy', createdBy: owner,
  }));
  const policy = await old.save(PolicyVersionEntity, old.create(PolicyVersionEntity, {
    id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
    allowedModel: 'gpt-4.1-mini-2025-04-14', maxRequestsPerMinute: 20,
    maxConcurrency: 4, maxInputChars: 1000, effectiveAt: new Date(), createdBy: owner,
  }));
  const base = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 20 * 60_000);
  const ids = {};
  for (const [index, status] of ['COMPLETE', 'INSUFFICIENT_EVIDENCE', 'OPEN', 'LATE_REVISION'].entries()) {
    const id = randomUUID();
    ids[status] = id;
    // Raw insert is intentional: current entity metadata has last_verified_at,
    // while the pre-upgrade table must not have that column yet.
    await old.query(`INSERT INTO online_rule_windows
      (id, project_id, policy_version_id, window_start, rule_version, status,
        summary, quality_codes, source_hash, assessed_at)
      VALUES ($1,$2,$3,$4,'online-observer-v0',$5,$6::jsonb,$7::jsonb,$8,$9)`,
    [id, project.id, policy.id, new Date(base.getTime() + index * 60_000), status,
      JSON.stringify({ legacy: status }),
      JSON.stringify(status === 'LATE_REVISION' ? ['LATE_EVENT'] : []),
      'a'.repeat(64), status === 'OPEN' ? null : new Date()]);
  }
  assert.equal((await old.query(`SELECT count(*)::int AS n FROM information_schema.columns
    WHERE table_name='online_rule_windows' AND column_name='last_verified_at'`))[0].n, 0);
  await oldSource.destroy();
  oldReady = false;

  await dataSource.initialize();
  newReady = true;
  const applied = await dataSource.runMigrations();
  assert.deepEqual(applied.map((migration) => migration.name), ['OnlineRuleHashRecheck1760900000000']);
  for (const status of ['COMPLETE', 'INSUFFICIENT_EVIDENCE']) {
    const window = await dataSource.manager.findOneByOrFail(OnlineRuleWindowEntity, { id: ids[status] });
    assert.equal(window.status, 'LATE_REVISION');
    assert.deepEqual(window.summary, { legacy: status });
    assert.equal(window.sourceHash, 'a'.repeat(64));
    assert.ok(window.assessedAt);
    assert.deepEqual(window.qualityCodes, ['PRE_HASH_RECHECK_UNVERIFIED']);
    assert.equal(window.lastVerifiedAt, null);
  }
  assert.equal((await dataSource.manager.findOneByOrFail(OnlineRuleWindowEntity, { id: ids.OPEN })).status, 'OPEN');
  const existingLate = await dataSource.manager.findOneByOrFail(OnlineRuleWindowEntity, { id: ids.LATE_REVISION });
  assert.deepEqual(existingLate.qualityCodes, ['LATE_EVENT']);
  console.log(JSON.stringify({ evidence_id: 'EVD-25-001', run_id: runId,
    source: 'ISOLATED_POSTGRES_UPGRADE', legacy_published_invalidated: 2,
    old_summary_preserved: true, open_unchanged: true, existing_late_unchanged: true,
    applied_migrations: applied.map((migration) => migration.name), passed: true }));
} finally {
  if (newReady) await dataSource.destroy();
  if (oldReady) await oldSource.destroy();
}
