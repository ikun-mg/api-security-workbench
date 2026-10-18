// Measure the existing gap scan against a disposable PostgreSQL, never the demo stack.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { createVerificationOutput } from './verification-output.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runId = randomUUID();
const ownerLabel = 'codex-r74-gap-scaling';
const dbPort = 5474;
const image = 'postgres:18.1-alpine';
const scaleSteps = [1_000, 10_000, 100_000];
const missingOffset = 99_998;
const localLimitMs = 1_000;
const docker = args => execFileSync('docker', args,
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

async function portFree(port) {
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

function frozenCandidateQuery() {
  const sourcePath = path.join(root, 'apps/api/src/online-rules/online-rule-worker.ts');
  const compiledPath = path.join(root, 'apps/api/dist/online-rules/online-rule-worker.js');
  assert.ok(statSync(compiledPath).mtimeMs >= statSync(sourcePath).mtimeMs,
    'API build predates Worker source; rebuild before benchmarking');
  const source = readFileSync(sourcePath, 'utf8');
  const marker = 'const pairs = await manager.query<GapAnchorPair[]>(`';
  const start = source.indexOf(marker);
  assert.ok(start >= 0, 'Candidate SQL marker changed; do not benchmark a different query');
  const end = source.indexOf('`);', start + marker.length);
  assert.ok(end > start, 'Candidate SQL terminator changed');
  const sql = source.slice(start + marker.length, end);
  assert.match(sql, /WITH ordered AS/);
  assert.match(sql, /LIMIT 1/);
  const sha256 = value => createHash('sha256').update(value).digest('hex');
  return { sql, queryHash: sha256(sql), sourceHash: sha256(source) };
}

async function main() {
  const { sql, queryHash, sourceHash } = frozenCandidateQuery();
  const output = createVerificationOutput(process.argv.slice(2), root, runId);
  const fixturePassword = randomBytes(24).toString('hex');
  const dbUrl = `postgresql://postgres:${fixturePassword}@127.0.0.1:${dbPort}/gateway_round74`;
  const containerName = `codex-r74-${runId.slice(0, 8)}`;
  let containerId, source, client, result, failure;
  const scales = [];
  try {
    await portFree(dbPort);
    assert.ok(docker(['image', 'inspect', image, '--format', '{{.Id}}']));
    const childEnv = { ...process.env, POSTGRES_PASSWORD: fixturePassword };
    containerId = execFileSync('docker', ['run', '--detach', '--rm', '--name', containerName,
      '--label', `codex.owner=${ownerLabel}`, '--publish', `127.0.0.1:${dbPort}:5432`,
      '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_DB=gateway_round74', image],
    { encoding: 'utf8', env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
    Object.assign(process.env, {
      NODE_ENV: 'development', APP_ROLE: 'worker', DATABASE_ENABLED: 'true', DATABASE_URL: dbUrl,
      DATABASE_SSL: 'false', JWT_SECRET: randomBytes(48).toString('base64'),
      TOKEN_PEPPER: randomBytes(48).toString('base64'),
      CREDENTIAL_MASTER_KEY: randomBytes(32).toString('base64'), BOOTSTRAP_ENABLED: 'false',
      UPSTREAM_MODE: 'harness', HARNESS_BASE_URL: 'http://127.0.0.1:9',
      ONLINE_RULE_MODE: 'observe', ONLINE_RULE_ACTION_MODE: 'disabled',
    });
    const { Client } = await import('pg');
    await waitReady(async () => {
      const probe = new Client({ connectionString: dbUrl, connectionTimeoutMillis: 800 });
      try { await probe.connect(); await probe.end(); return true; }
      catch { try { await probe.end(); } catch { /* No connection established. */ } return false; }
    }, 'Disposable PostgreSQL');

    const { default: dataSource } = await import('../apps/api/dist/database/data-source.js');
    const e = await import('../apps/api/dist/access/access.entities.js');
    const { OnlineRuleWorker } = await import('../apps/api/dist/online-rules/online-rule-worker.js');
    source = dataSource;
    await source.initialize();
    await source.runMigrations();
    const migrations = await source.query('SELECT count(*)::int AS count FROM migrations');
    assert.equal(migrations[0].count, 16);
    client = new Client({ connectionString: dbUrl });
    await client.connect();
    await client.query('SET statement_timeout=0'); // Only fixture loading/EXPLAIN; Worker retains its 2s timeout.

    const user = await source.manager.save(e.UserEntity, source.manager.create(e.UserEntity, {
      id: randomUUID(), email: `r74-${runId}@example.invalid`, passwordHash: 'DISABLED_FIXTURE_ACCOUNT',
      status: 'DISABLED', systemRole: 'NONE',
    }));
    const project = await source.manager.save(e.ProjectEntity, source.manager.create(e.ProjectEntity, {
      id: randomUUID(), slug: `r74-${runId.slice(0, 8)}`, name: '第74轮合成容量夹具',
      status: 'ACTIVE', createdBy: user.id,
    }));
    const policy = await source.manager.save(e.PolicyVersionEntity, source.manager.create(e.PolicyVersionEntity, {
      id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
      allowedModel: 'fixture-model', maxRequestsPerMinute: 20, maxConcurrency: 4,
      maxInputChars: 1000, effectiveAt: new Date('2025-12-01T00:00:00Z'), createdBy: user.id,
    }));
    const worker = new OnlineRuleWorker(source);
    let seededThrough = 0;
    for (const target of scaleSteps) {
      await client.query(`INSERT INTO online_rule_windows
        (id,project_id,policy_version_id,window_start,rule_version,status)
        SELECT gen_random_uuid(),$1::uuid,$2::uuid,
          timestamptz '2026-01-01 00:00:00+00' + n * interval '1 minute',
          'online-observer-v0','OPEN'
        FROM generate_series($3::integer,$4::integer) AS n
        WHERE n<>$5::integer`, [project.id, policy.id, seededThrough, target - 1, missingOffset]);
      seededThrough = target;
      await client.query('ANALYZE online_rule_windows');
      const explain = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`);
      const plan = explain.rows[0]['QUERY PLAN'][0];
      const before = await client.query('SELECT count(*)::int AS count FROM online_rule_windows WHERE project_id=$1', [project.id]);
      assert.equal(before.rows[0].count, target === 100_000 ? target - 1 : target);
      const runs = [];
      for (let index = 0; index < 6; index += 1) {
        const start = performance.now();
        const recorded = await worker.recordOneGap();
        runs.push({ elapsed_ms: Number((performance.now() - start).toFixed(3)), recorded });
      }
      assert.equal(runs.filter(run => run.recorded).length, target === 100_000 ? 1 : 0);
      const gapRows = await client.query(`SELECT g.status,g.from_inclusive,g.until_exclusive,
          older.window_start AS older_start,newer.window_start AS newer_start
        FROM online_observation_gaps g JOIN online_rule_windows older ON older.id=g.older_window_id
          JOIN online_rule_windows newer ON newer.id=g.newer_window_id
        WHERE g.project_id=$1 ORDER BY g.detected_at`, [project.id]);
      assert.equal(gapRows.rowCount, target === 100_000 ? 1 : 0);
      if (target === 100_000) {
        const row = gapRows.rows[0];
        assert.equal(row.status, 'RECORDED');
        assert.equal(row.from_inclusive.getTime() - row.older_start.getTime(), 60_000);
        assert.equal(row.until_exclusive.getTime() - row.from_inclusive.getTime(), 60_000);
        assert.equal(row.newer_start.getTime(), row.until_exclusive.getTime());
      }
      scales.push({ windows: before.rows[0].count, requested_window_slots: target,
        candidate_explain: plan, scan_runs: runs,
        idle_max_ms: Math.max(...runs.filter(run => !run.recorded).map(run => run.elapsed_ms)),
        gap_records: gapRows.rowCount });
    }
    const counts = await client.query(`SELECT
      (SELECT count(*)::int FROM online_rule_windows WHERE project_id=$1) AS windows,
      (SELECT count(*)::int FROM online_observation_gaps WHERE project_id=$1) AS gaps,
      (SELECT count(*)::int FROM online_rule_actions WHERE project_id=$1) AS actions,
      (SELECT count(*)::int FROM gateway_requests WHERE project_id=$1) AS calls`, [project.id]);
    assert.deepEqual(counts.rows[0], { windows: 99_999, gaps: 1, actions: 0, calls: 0 });
    const idleMax = scales.at(-1).idle_max_ms;
    result = { passed: idleMax < localLimitMs, run_id: runId, baseline_commit:
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim(),
      environment: 'DISPOSABLE_POSTGRESQL_18_SYNTHETIC_WINDOWS', migration_count: 16,
      worker_source_sha256: sourceHash, candidate_sql_sha256: queryHash,
      threshold_ms: localLimitMs, last_scale_idle_max_ms: idleMax,
      scales, counts: counts.rows[0], upstream_calls: 0, main_compose_touched: false };
  } catch (error) {
    failure = error;
    result = { passed: false, run_id: runId, environment: 'DISPOSABLE_POSTGRESQL_18_SYNTHETIC_WINDOWS',
      worker_source_sha256: sourceHash, candidate_sql_sha256: queryHash,
      failure_code: typeof error?.code === 'string' ? error.code : error?.name ?? 'UNKNOWN',
      scales,
      main_compose_touched: false };
  } finally {
    if (client) await client.end().catch(() => {});
    if (source?.isInitialized) await source.destroy().catch(() => {});
    if (containerId) {
      try {
        const label = docker(['inspect', '--format', '{{ index .Config.Labels "codex.owner" }}', containerId]);
        if (label === ownerLabel) docker(['stop', '--time', '5', containerId]);
      } catch { /* Owned ephemeral container may already be gone. */ }
    }
  }
  if (containerId) {
    await waitReady(() => docker(['ps', '-a', '-q', '--filter', `id=${containerId}`]) === '',
      'Disposable PostgreSQL removal');
    result.disposable_database_removed = true;
  }
  writeFileSync(output.result, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  process.stdout.write(`${JSON.stringify({ passed: result.passed, run_id: runId,
    scales: result.scales?.map(scale => ({ windows: scale.windows, idle_max_ms: scale.idle_max_ms,
      explain_ms: scale.candidate_explain['Execution Time'] })) ?? [],
    failure_code: result.failure_code ?? null, disposable_database_removed: result.disposable_database_removed })}\n`);
  if (failure) throw failure;
  if (!result.passed) process.exitCode = 1;
}

await main();
