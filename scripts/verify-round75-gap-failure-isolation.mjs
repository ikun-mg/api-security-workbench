// Exercise one real Worker tick with a blocked gap row in a disposable PostgreSQL.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createVerificationOutput } from './verification-output.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runId = randomUUID();
const owner = 'codex-r75-gap-failure-isolation';
const port = 5475;
const docker = args => execFileSync('docker', args,
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

async function portFree() {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve()));
  });
}

async function waitReady(check, label) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if (await check()) return; } catch { /* Disposable dependency is starting or stopping. */ }
    await delay(500);
  }
  throw new Error(`${label} did not settle in 30 seconds`);
}

async function main() {
  const output = createVerificationOutput(process.argv.slice(2), root, runId);
  const sourcePath = path.join(root, 'apps/api/src/online-rules/online-rule-worker.ts');
  const buildPath = path.join(root, 'apps/api/dist/online-rules/online-rule-worker.js');
  assert.ok(statSync(buildPath).mtimeMs >= statSync(sourcePath).mtimeMs, 'Rebuild API before integration test');
  const sourceBytes = readFileSync(sourcePath);
  assert.match(sourceBytes.toString('utf8'), /online_observation_gap_scan_failed/);
  const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
  const workerSourceHash = sha256(sourceBytes);
  const workerCompiledHash = sha256(readFileSync(buildPath));
  const password = randomBytes(24).toString('hex');
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/gateway_round75`;
  let containerId, dataSource, client, blocker, result, failure;
  let lockHeld = false;
  try {
    await portFree();
    assert.ok(docker(['image', 'inspect', 'postgres:18.1-alpine', '--format', '{{.Id}}']));
    containerId = execFileSync('docker', ['run', '--detach', '--rm', '--name', `codex-r75-${runId.slice(0, 8)}`,
      '--label', `codex.owner=${owner}`, '--publish', `127.0.0.1:${port}:5432`,
      '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_DB=gateway_round75', 'postgres:18.1-alpine'],
    { encoding: 'utf8', env: { ...process.env, POSTGRES_PASSWORD: password },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
    Object.assign(process.env, {
      NODE_ENV: 'development', APP_ROLE: 'worker', DATABASE_ENABLED: 'true', DATABASE_URL: url,
      DATABASE_SSL: 'false', JWT_SECRET: randomBytes(48).toString('base64'),
      TOKEN_PEPPER: randomBytes(48).toString('base64'),
      CREDENTIAL_MASTER_KEY: randomBytes(32).toString('base64'), BOOTSTRAP_ENABLED: 'false',
      UPSTREAM_MODE: 'harness', HARNESS_BASE_URL: 'http://127.0.0.1:9',
      ONLINE_RULE_MODE: 'observe', ONLINE_RULE_ACTION_MODE: 'disabled',
    });
    const { Client } = await import('pg');
    await waitReady(async () => {
      const probe = new Client({ connectionString: url, connectionTimeoutMillis: 800 });
      try { await probe.connect(); await probe.end(); return true; }
      catch { await probe.end().catch(() => {}); return false; }
    }, 'Disposable PostgreSQL');
    const { default: source } = await import('../apps/api/dist/database/data-source.js');
    const e = await import('../apps/api/dist/access/access.entities.js');
    const { OnlineRuleWorker } = await import('../apps/api/dist/online-rules/online-rule-worker.js');
    dataSource = source;
    await source.initialize();
    await source.runMigrations();
    const migrations = await source.query('SELECT count(*)::int AS n FROM migrations');
    assert.equal(migrations[0].n, 16);
    client = new Client({ connectionString: url });
    blocker = new Client({ connectionString: url });
    await Promise.all([client.connect(), blocker.connect()]);

    const user = await source.manager.save(e.UserEntity, source.manager.create(e.UserEntity, {
      id: randomUUID(), email: `r75-${runId}@example.invalid`, passwordHash: 'DISABLED_FIXTURE_ACCOUNT',
      status: 'DISABLED', systemRole: 'NONE',
    }));
    const project = await source.manager.save(e.ProjectEntity, source.manager.create(e.ProjectEntity, {
      id: randomUUID(), slug: `r75-${runId.slice(0, 8)}`, name: '第75轮故障隔离夹具',
      status: 'ACTIVE', createdBy: user.id,
    }));
    const policy = await source.manager.save(e.PolicyVersionEntity, source.manager.create(e.PolicyVersionEntity, {
      id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
      allowedModel: 'fixture-model', maxRequestsPerMinute: 20, maxConcurrency: 4,
      maxInputChars: 1000, effectiveAt: new Date('2025-12-01T00:00:00Z'), createdBy: user.id,
    }));
    const windows = [0, 1, 3].map(offset => ({ id: randomUUID(),
      start: new Date(Date.UTC(2026, 0, 1, 0, offset, 0)) }));
    for (const window of windows) {
      await client.query(`INSERT INTO online_rule_windows
        (id,project_id,policy_version_id,window_start,rule_version,status,source_hash,assessed_at)
        VALUES ($1,$2,$3,$4,'online-observer-v0','COMPLETE',$5,clock_timestamp()-interval '1 minute')`,
      [window.id, project.id, policy.id, window.start, 'f'.repeat(64)]);
    }
    const gapId = randomUUID();
    await client.query(`INSERT INTO online_observation_gaps
      (id,project_id,policy_version_id,rule_version,older_window_id,newer_window_id,
        from_inclusive,until_exclusive)
      VALUES ($1,$2,$3,'online-observer-v0',$4,$5,$6,$7)`,
    [gapId, project.id, policy.id, windows[0].id, windows[2].id,
      new Date(windows[0].start.getTime() + 60_000), windows[2].start]);
    await blocker.query('BEGIN');
    lockHeld = true;
    await blocker.query('SELECT id FROM online_observation_gaps WHERE id=$1 FOR UPDATE', [gapId]);

    const worker = new OnlineRuleWorker(source);
    const captured = [];
    const originalWrite = process.stderr.write;
    process.stderr.write = function(chunk, ...args) {
      captured.push(String(chunk));
      return true;
    };
    const begin = performance.now();
    let lockWait = null;
    const tickPromise = worker.tick();
    try {
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const waiting = await client.query(`SELECT wait_event_type,wait_event FROM pg_stat_activity
          WHERE pid<>pg_backend_pid() AND state='active' AND wait_event_type='Lock'
            AND query LIKE '%UPDATE online_observation_gaps g SET status%' LIMIT 1`);
        if (waiting.rows[0]) { lockWait = waiting.rows[0]; break; }
        await delay(50);
      }
      assert.ok(lockWait, 'PostgreSQL did not expose the targeted gap row lock wait');
      await tickPromise;
    }
    finally {
      try { await tickPromise; }
      finally { process.stderr.write = originalWrite; }
    }
    const tickMs = Number((performance.now() - begin).toFixed(3));
    assert.ok(tickMs >= 1_800, 'Expected the configured 2-second statement timeout');
    const events = captured.map(line => JSON.parse(line));
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], { level: 'error', event: 'online_observation_gap_scan_failed',
      error: 'QueryFailedError' });
    const afterTimeout = await client.query(`SELECT status,last_verified_at IS NOT NULL AS rechecked
      FROM online_rule_windows WHERE project_id=$1 ORDER BY window_start`, [project.id]);
    assert.equal(afterTimeout.rowCount, 3);
    assert.ok(afterTimeout.rows.every(row => row.status === 'LATE_REVISION' && row.rechecked),
      'Gap timeout must not skip independent source rechecks');
    const beforeRelease = await client.query(`SELECT status FROM online_observation_gaps WHERE id=$1`, [gapId]);
    assert.equal(beforeRelease.rows[0].status, 'RECORDED');
    await blocker.query('ROLLBACK');
    lockHeld = false;
    assert.equal(await new OnlineRuleWorker(source).recordOneGap(), true);

    const counts = await client.query(`SELECT
      (SELECT count(*)::int FROM online_rule_windows WHERE project_id=$1) AS windows,
      (SELECT count(*)::int FROM online_observation_gaps WHERE project_id=$1) AS gaps,
      (SELECT count(*)::int FROM online_observation_gaps WHERE project_id=$1 AND status='RECORDED') AS current_gaps,
      (SELECT count(*)::int FROM online_observation_gaps WHERE project_id=$1 AND status='SUPERSEDED') AS superseded_gaps,
      (SELECT count(*)::int FROM online_rule_actions WHERE project_id=$1) AS actions,
      (SELECT count(*)::int FROM gateway_requests WHERE project_id=$1) AS calls`, [project.id]);
    assert.deepEqual(counts.rows[0], { windows: 3, gaps: 2, current_gaps: 1,
      superseded_gaps: 1, actions: 0, calls: 0 });
    result = { passed: true, run_id: runId,
      baseline_commit: execFileSync('git', ['rev-parse', 'HEAD'],
        { cwd: root, encoding: 'utf8', windowsHide: true }).trim(),
      environment: 'DISPOSABLE_POSTGRESQL_18_LOCK_TIMEOUT', migration_count: migrations[0].n,
      worker_source_sha256: workerSourceHash, worker_compiled_sha256: workerCompiledHash,
      simulated_upstream_calls: 0, main_compose_touched: false, tick_elapsed_ms: tickMs,
      observed_postgres_lock_wait: lockWait,
      gap_failure_event: events[0], rechecked_windows_after_gap_failure: afterTimeout.rows,
      gap_status_before_lock_release: beforeRelease.rows[0].status, independent_counts: counts.rows[0] };
  } catch (error) {
    failure = error;
    result = { passed: false, run_id: runId, environment: 'DISPOSABLE_POSTGRESQL_18_LOCK_TIMEOUT',
      failure_code: typeof error?.code === 'string' ? error.code : error?.name ?? 'UNKNOWN',
      main_compose_touched: false };
  } finally {
    if (lockHeld) await blocker?.query('ROLLBACK').catch(() => {});
    await blocker?.end().catch(() => {});
    await client?.end().catch(() => {});
    if (dataSource?.isInitialized) await dataSource.destroy().catch(() => {});
    if (containerId) {
      try {
        const label = docker(['inspect', '--format', '{{ index .Config.Labels "codex.owner" }}', containerId]);
        if (label === owner) docker(['stop', '--time', '5', containerId]);
      } catch { /* Owned disposable container may already be gone. */ }
    }
  }
  if (containerId) {
    await waitReady(() => docker(['ps', '-a', '-q', '--filter', `id=${containerId}`]) === '',
      'Disposable PostgreSQL removal');
    result.disposable_database_removed = true;
  }
  writeFileSync(output.result, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  process.stdout.write(`${JSON.stringify({ passed: result.passed, run_id: runId,
    tick_elapsed_ms: result.tick_elapsed_ms, independent_counts: result.independent_counts,
    failure_code: result.failure_code ?? null,
    disposable_database_removed: result.disposable_database_removed })}\n`);
  if (failure) throw failure;
}

await main();
