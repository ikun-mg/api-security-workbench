// Run inside a local API/Worker container via stdin. Read-only and no secret output.
import assert from 'node:assert/strict';
import ds from '/workspace/apps/api/dist/database/data-source.js';

assert.equal(process.env.UPSTREAM_MODE, 'harness');
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'postgres');
assert.equal(new URL(process.env.HARNESS_BASE_URL).hostname, 'harness');
const demoProjectId = process.env.DEMO_PROJECT_ID;
if (demoProjectId) assert.match(demoProjectId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
await ds.initialize();
const runner = ds.createQueryRunner();
await runner.connect();
await runner.startTransaction();
try {
  await runner.query('SET TRANSACTION READ ONLY');
  const migrations = await runner.query('SELECT name FROM migrations ORDER BY id');
  const [owner] = await runner.query('SELECT count(*)::int AS count FROM users WHERE email=$1 AND status=$2 AND system_role=$3', ['admin@example.test', 'ACTIVE', 'SYSTEM_ADMIN']);
  let demoRecords;
  if (demoProjectId) {
    const project = await runner.query('SELECT id, status FROM projects WHERE id=$1', [demoProjectId]);
    const tokens = await runner.query('SELECT status, (revoked_at IS NOT NULL) AS revoked FROM project_tokens WHERE project_id=$1', [demoProjectId]);
    const calls = await runner.query('SELECT state, count(*)::int AS count FROM gateway_requests WHERE project_id=$1 GROUP BY state ORDER BY state', [demoProjectId]);
    const tasks = await runner.query('SELECT status, count(*)::int AS count FROM automation_tasks WHERE project_id=$1 GROUP BY status ORDER BY status', [demoProjectId]);
    const [denials] = await runner.query("SELECT count(*)::int AS count FROM audit_events WHERE project_id=$1 AND outcome='DENIED'", [demoProjectId]);
    demoRecords = { project_id: demoProjectId, project_status: project[0]?.status ?? null,
      token_total: tokens.length, tokens_revoked: tokens.filter(row => row.status === 'DISABLED' && row.revoked).length,
      calls_by_state: calls, tasks_by_status: tasks, denied_events: denials.count };
  }
  console.log(JSON.stringify({
    checked_at: new Date().toISOString(), app_role: process.env.APP_ROLE, instance_id: process.env.APP_INSTANCE_ID,
    node_env: process.env.NODE_ENV, upstream_mode: process.env.UPSTREAM_MODE,
    online_mode: process.env.ONLINE_RULE_MODE ?? 'disabled', action_mode: process.env.ONLINE_RULE_ACTION_MODE ?? 'disabled',
    search_enabled: process.env.FIXED_RULE_SEARCH_ENABLED === 'true', harness_url_local: true,
    migration_count: migrations.length, migration_names: migrations.map(row => row.name),
    demo_owner_exists: owner.count === 1, ...(demoRecords ? { demo_records: demoRecords } : {}), database_write: false,
  }));
} finally { await runner.rollbackTransaction(); await runner.release(); await ds.destroy(); }
