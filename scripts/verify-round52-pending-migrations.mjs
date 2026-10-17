// Rehearse the four migrations missing from the current demo DB on disposable PostgreSQL only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

assert.equal(process.env.ROUND52_LOCAL_REGRESSION, '1');
assert.match(process.env.DATABASE_URL ?? '', /^postgresql:\/\/[^@]+@127\.0\.0\.1:5461\/gateway_round52$/);
const { DataSource } = await import('typeorm');
const { default: configuredDataSource } = await import('../apps/api/dist/database/data-source.js');
const entities = await import('../apps/api/dist/access/access.entities.js');
const allOptions = configuredDataSource.options;
assert.equal(allOptions.migrations.length, 15, 'current source must register exactly fifteen migrations');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const evidenceDir = path.join(root, 'docs', 'evidence', '第52轮');
const baselineDataSource = new DataSource({ ...allOptions, migrations: allOptions.migrations.slice(0, 11) });
let baselineInitialized = false;
let currentInitialized = false;
let currentDataSource;
const runId = randomUUID();

async function coreCounts(dataSource) {
  const counts = {};
  for (const table of ['users', 'projects', 'gateway_requests', 'audit_events']) {
    const [row] = await dataSource.query(`SELECT count(*)::int AS count FROM ${table}`);
    counts[table] = row.count;
  }
  return counts;
}

try {
  await baselineDataSource.initialize(); baselineInitialized = true;
  const baselineMigrations = await baselineDataSource.runMigrations();
  assert.equal(baselineMigrations.length, 11);
  const [baselineHead] = await baselineDataSource.query('SELECT count(*)::int AS count FROM migrations');
  assert.equal(baselineHead.count, 11);

  const userId = randomUUID();
  const projectId = randomUUID();
  await baselineDataSource.manager.save(entities.UserEntity, baselineDataSource.manager.create(entities.UserEntity, {
    id: userId, email: `round52-${runId}@example.invalid`, passwordHash: 'test-only-not-a-credential',
    status: 'ACTIVE', systemRole: 'NONE',
  }));
  await baselineDataSource.manager.save(entities.ProjectEntity, baselineDataSource.manager.create(entities.ProjectEntity, {
    id: projectId, slug: `round52-${runId}`, name: 'Round52 disposable migration fixture', createdBy: userId,
  }));
  await baselineDataSource.manager.save(entities.AuditEventEntity, baselineDataSource.manager.create(entities.AuditEventEntity, {
    id: randomUUID(), projectId, actorUserId: userId, requestId: `round52-${runId}`,
    action: 'ROUND52_FIXTURE', outcome: 'SUCCESS', resourceType: 'PROJECT', resourceId: projectId, metadata: {},
  }));
  const beforeCounts = await coreCounts(baselineDataSource);
  const [initialChain] = await baselineDataSource.query('SELECT verify_audit_chain($1::uuid) AS valid', [projectId]);
  assert.equal(initialChain.valid, true);

  await baselineDataSource.destroy(); baselineInitialized = false;
  currentDataSource = new DataSource(allOptions);
  await currentDataSource.initialize(); currentInitialized = true;
  const pending = await currentDataSource.runMigrations();
  const pendingNames = pending.map(item => item.name);
  const expectedNames = [
    'OnlineRuleObservation1760800000000',
    'OnlineRuleHashRecheck1760900000000',
    'OnlineRuleProjectDenials1761000000000',
    'OnlineRuleActions1761100000000',
  ];
  assert.deepEqual(pendingNames, expectedNames, 'only the expected four online-observer migrations should run');
  const afterCounts = await coreCounts(currentDataSource);
  assert.deepEqual(afterCounts, beforeCounts, 'online migrations must not change core business row counts');
  const [migrationHead] = await currentDataSource.query('SELECT count(*)::int AS count FROM migrations');
  assert.equal(migrationHead.count, 15);
  const [tables] = await currentDataSource.query(`SELECT
    to_regclass('public.online_rule_events') IS NOT NULL AS events,
    to_regclass('public.online_rule_windows') IS NOT NULL AS windows,
    to_regclass('public.online_rule_actions') IS NOT NULL AS actions`);
  assert.deepEqual(tables, { events: true, windows: true, actions: true });
  const [constraint] = await currentDataSource.query(`SELECT
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname='online_rule_events_source_check') AS source_constraint,
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname='online_rule_events_kind_check') AS kind_constraint`);
  assert.deepEqual(constraint, { source_constraint: true, kind_constraint: true });
  const [finalChain] = await currentDataSource.query('SELECT verify_audit_chain($1::uuid) AS valid', [projectId]);
  assert.equal(finalChain.valid, true);

  const result = { evidence_id: 'EVD-52-001', run_id: runId,
    source: 'DISPOSABLE_POSTGRESQL_MIGRATION_11_TO_15',
    applied_from_baseline: 11, applied_pending: pendingNames, final_migration_count: 15,
    core_counts_before: beforeCounts, core_counts_after: afterCounts,
    observation_tables_created: tables, denial_source_constraints: constraint,
    audit_chain_before_and_after_valid: true, real_upstream_calls: 0, main_compose_touched: false, passed: true };
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(path.join(evidenceDir, 'EVD-52-001-迁移结果.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} finally {
  if (currentInitialized) await currentDataSource.destroy();
  if (baselineInitialized) await baselineDataSource.destroy();
}
