// Deliberate fault injection in the disposable round25 database. Must never target a shared database.
import assert from 'node:assert/strict';
import dataSource from '../apps/api/dist/database/data-source.js';

assert.equal(process.env.ROUND25_LOCAL_REGRESSION, '1');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5438');
assert.equal(database.pathname, '/gateway_round25');
await dataSource.initialize();
try {
  const manager = dataSource.manager;
  const rows = await manager.query(`SELECT g.id, g.usage
    FROM gateway_requests g JOIN online_rule_events e ON e.gateway_request_id=g.id AND e.kind='ADMITTED'
    JOIN online_rule_windows w ON w.project_id=e.project_id AND w.policy_version_id=e.policy_version_id
      AND w.window_start=e.window_start AND w.status='COMPLETE'
    WHERE g.usage IS NOT NULL LIMIT 1`);
  assert.equal(rows.length, 1);
  const original = rows[0].usage;
  // Install only in this disposable database to reproduce the rejected synchronous candidate.
  await manager.query(`CREATE FUNCTION round25_candidate_result_coupling() RETURNS trigger
    LANGUAGE plpgsql AS $$ BEGIN
      UPDATE online_rule_windows w SET status='LATE_REVISION'
      FROM online_rule_events e WHERE e.gateway_request_id=NEW.id AND e.kind='ADMITTED'
        AND w.project_id=e.project_id AND w.policy_version_id=e.policy_version_id
        AND w.window_start=e.window_start AND w.status='COMPLETE';
      RETURN NEW; END $$`);
  await manager.query(`CREATE TRIGGER round25_candidate_result_coupling AFTER UPDATE OF usage ON gateway_requests
    FOR EACH ROW EXECUTE FUNCTION round25_candidate_result_coupling()`);
  await manager.query(`CREATE FUNCTION round25_reject_observation_update() RETURNS trigger
    LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'round25_observation_fixture_failure'; END $$`);
  await manager.query(`CREATE TRIGGER round25_reject_observation_update BEFORE UPDATE ON online_rule_windows
    FOR EACH ROW EXECUTE FUNCTION round25_reject_observation_update()`);
  try {
    await assert.rejects(manager.query(`UPDATE gateway_requests
      SET usage=jsonb_set(usage,'{total_tokens}',to_jsonb(999::integer)) WHERE id=$1`, [rows[0].id]),
    /round25_observation_fixture_failure/);
    const after = await manager.query('SELECT usage FROM gateway_requests WHERE id=$1', [rows[0].id]);
    assert.deepEqual(after[0].usage, original);
    await manager.query('DROP TRIGGER round25_candidate_result_coupling ON gateway_requests');
    const changed = Number(original.total_tokens) + 1;
    await manager.query(`UPDATE gateway_requests
      SET usage=jsonb_set(usage,'{total_tokens}',to_jsonb($2::integer)) WHERE id=$1`,
    [rows[0].id, changed]);
    const independent = await manager.query('SELECT usage FROM gateway_requests WHERE id=$1', [rows[0].id]);
    assert.equal(Number(independent[0].usage.total_tokens), changed);
    console.log(JSON.stringify({ evidence_id: 'EVD-25-001',
      source: 'ISOLATED_POSTGRES_FAULT_INJECTION',
      candidate_observation_fault_rolled_back_authoritative_result: true,
      final_independent_result_committed_despite_observation_fault: true,
      candidate_trigger_rejected: true }));
  } finally {
    await manager.query('DROP TRIGGER round25_reject_observation_update ON online_rule_windows');
    await manager.query('DROP FUNCTION round25_reject_observation_update()');
    await manager.query('DROP TRIGGER IF EXISTS round25_candidate_result_coupling ON gateway_requests');
    await manager.query('DROP FUNCTION round25_candidate_result_coupling()');
  }
} finally {
  await dataSource.destroy();
}
