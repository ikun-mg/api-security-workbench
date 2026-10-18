// Disposable PostgreSQL, two independent Worker processes, real auth/API and Edge.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createVerificationOutput } from './verification-output.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerOnly = process.argv[2] === '--worker-only';
const runId = workerOnly ? null : randomUUID();
const ownerLabel = 'codex-r73-online-gap-ledger';
const dbPort = 5473;
const apiPort = 3073;
const webPort = 5178;
const docker = args => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

async function runWorkerOnly() {
  const { default: source } = await import('../apps/api/dist/database/data-source.js');
  const { OnlineRuleWorker } = await import('../apps/api/dist/online-rules/online-rule-worker.js');
  await source.initialize();
  try { process.stdout.write(`${JSON.stringify({ pid: process.pid, recorded: await new OnlineRuleWorker(source).recordOneGap() })}\n`); }
  finally { await source.destroy(); }
}

async function portFree(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve()));
  });
}
async function waitReady(check, label) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if (await check()) return; } catch { /* Dependency is starting or being removed. */ }
    await delay(500);
  }
  throw new Error(`${label} did not settle in 30 seconds`);
}

async function runMain() {
  const output = createVerificationOutput(process.argv.slice(2), root, runId);
  const dbPassword = randomBytes(24).toString('hex');
  const dbUrl = `postgresql://postgres:${dbPassword}@127.0.0.1:${dbPort}/gateway_round73`;
  const containerName = `codex-r73-${runId.slice(0, 8)}`;
  let containerId, source, app, vite, browser, result;
  try {
    await Promise.all([dbPort, apiPort, webPort].map(portFree));
    assert.ok(docker(['image', 'inspect', 'postgres:18.1-alpine', '--format', '{{.Id}}']));
    const priorPassword = process.env.POSTGRES_PASSWORD;
    process.env.POSTGRES_PASSWORD = dbPassword;
    try {
      containerId = docker(['run', '--detach', '--rm', '--name', containerName,
        '--label', `codex.owner=${ownerLabel}`, '--publish', `127.0.0.1:${dbPort}:5432`,
        '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_DB=gateway_round73', 'postgres:18.1-alpine']);
    } finally {
      if (priorPassword === undefined) delete process.env.POSTGRES_PASSWORD;
      else process.env.POSTGRES_PASSWORD = priorPassword;
    }
    Object.assign(process.env, {
      NODE_ENV: 'development', APP_ROLE: 'api', PORT: String(apiPort), HOST: '127.0.0.1',
      DATABASE_ENABLED: 'true', DATABASE_URL: dbUrl, DATABASE_SSL: 'false',
      JWT_SECRET: randomBytes(48).toString('base64'), TOKEN_PEPPER: randomBytes(48).toString('base64'),
      CREDENTIAL_MASTER_KEY: randomBytes(32).toString('base64'), BOOTSTRAP_ENABLED: 'false',
      UPSTREAM_MODE: 'harness', HARNESS_BASE_URL: 'http://127.0.0.1:9',
      ONLINE_RULE_MODE: 'observe', ONLINE_RULE_ACTION_MODE: 'disabled',
      VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
    });
    const { Client } = await import('pg');
    await waitReady(async () => {
      const client = new Client({ connectionString: dbUrl, connectionTimeoutMillis: 800 });
      try { await client.connect(); await client.end(); return true; }
      catch { try { await client.end(); } catch { /* no connection */ } return false; }
    }, 'Disposable PostgreSQL');

    const { default: dataSource } = await import('../apps/api/dist/database/data-source.js');
    const e = await import('../apps/api/dist/access/access.entities.js');
    const { appendProjectDeniedEvent } = await import('../apps/api/dist/online-rules/online-rule-events.js');
    const { hashPassword } = await import('../apps/api/dist/security/secrets.js');
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('../apps/api/dist/app.module.js');
    const { configureApplication } = await import('../apps/api/dist/bootstrap.js');
    const { createServer } = await import('vite');
    const { chromium } = await import('playwright-core');
    source = dataSource;
    await source.initialize();
    await source.runMigrations();
    const migrations = await source.query('SELECT count(*)::int AS count FROM migrations');
    assert.equal(migrations[0].count, 16);
    const manager = source.manager;
    const ownerEmail = `r73-owner-${runId}@example.invalid`;
    const ownerPassword = `R73-${randomUUID()}!aA9`;
    const memberEmail = `r73-member-${runId}@example.invalid`;
    const memberPassword = `R73-${randomUUID()}!bB8`;
    const owner = await manager.save(e.UserEntity, manager.create(e.UserEntity, {
      id: randomUUID(), email: ownerEmail, passwordHash: await hashPassword(ownerPassword),
      status: 'ACTIVE', systemRole: 'NONE',
    }));
    const member = await manager.save(e.UserEntity, manager.create(e.UserEntity, {
      id: randomUUID(), email: memberEmail, passwordHash: await hashPassword(memberPassword),
      status: 'ACTIVE', systemRole: 'NONE',
    }));
    const project = await manager.save(e.ProjectEntity, manager.create(e.ProjectEntity, {
      id: randomUUID(), slug: `r73-${runId.slice(0, 8)}`, name: '第73轮隔离缺口账本验证',
      status: 'ACTIVE', createdBy: owner.id,
    }));
    for (const [user, role] of [[owner, 'PROJECT_OWNER'], [member, 'PROJECT_MEMBER']]) {
      await manager.save(e.MembershipEntity, manager.create(e.MembershipEntity, {
        id: randomUUID(), projectId: project.id, userId: user.id, role, createdBy: owner.id,
      }));
    }
    const policy = await manager.save(e.PolicyVersionEntity, manager.create(e.PolicyVersionEntity, {
      id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
      allowedModel: 'fixture-model', maxRequestsPerMinute: 20, maxConcurrency: 4, maxInputChars: 1000,
      effectiveAt: new Date(Date.now() - 20 * 60_000), createdBy: owner.id,
    }));
    const base = Math.floor(Date.now() / 60_000) * 60_000;
    const minute = offset => new Date(base + offset * 60_000);
    const older = await manager.save(e.OnlineRuleWindowEntity, manager.create(e.OnlineRuleWindowEntity, {
      id: randomUUID(), projectId: project.id, policyVersionId: policy.id,
      windowStart: minute(-10), ruleVersion: 'online-observer-v0', status: 'OPEN',
    }));
    const newer = await manager.save(e.OnlineRuleWindowEntity, manager.create(e.OnlineRuleWindowEntity, {
      id: randomUUID(), projectId: project.id, policyVersionId: policy.id,
      windowStart: minute(-7), ruleVersion: 'online-observer-v0', status: 'OPEN',
    }));

    const childEnv = { ...process.env, APP_ROLE: 'worker' };
    const workerArgs = [fileURLToPath(import.meta.url), '--worker-only'];
    const outcomes = await Promise.all([0, 1].map(async () => {
      const { stdout } = await promisify(execFile)(process.execPath, workerArgs,
        { cwd: root, env: childEnv, windowsHide: true, timeout: 30_000 });
      return JSON.parse(stdout.trim());
    }));
    assert.equal(new Set(outcomes.map(item => item.pid)).size, 2);
    assert.equal(outcomes.filter(item => item.recorded).length, 1);
    const recorded = await manager.query(`SELECT id,status,older_window_id,newer_window_id,
      from_inclusive,until_exclusive FROM online_observation_gaps WHERE project_id=$1`, [project.id]);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].status, 'RECORDED');
    assert.equal(recorded[0].older_window_id, older.id);
    assert.equal(recorded[0].newer_window_id, newer.id);
    assert.equal(recorded[0].from_inclusive.getTime(), minute(-9).getTime());
    assert.equal(recorded[0].until_exclusive.getTime(), minute(-7).getTime());
    assert.equal(await manager.countBy(e.OnlineRuleWindowEntity, { projectId: project.id }), 2);
    assert.equal(await manager.countBy(e.OnlineRuleActionEntity, { projectId: project.id }), 0);

    app = await NestFactory.create(AppModule, { logger: false, bodyParser: false });
    configureApplication(app);
    await app.listen(apiPort, '127.0.0.1');
    const baseUrl = `http://127.0.0.1:${apiPort}/api/v1`;
    const login = async (email, password) => {
      const response = await fetch(`${baseUrl}/auth/login`, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
      assert.equal(response.status, 201);
      return (await response.json()).token;
    };
    const ownerToken = await login(ownerEmail, ownerPassword);
    const memberToken = await login(memberEmail, memberPassword);
    const read = token => fetch(`${baseUrl}/projects/${project.id}/online-rule-windows?limit=10`,
      { headers: token ? { authorization: `Bearer ${token}` } : {} });
    const beforeResponse = await read(ownerToken);
    assert.equal(beforeResponse.status, 200);
    assert.match(beforeResponse.headers.get('cache-control') ?? '', /no-store/);
    const beforeBody = await beforeResponse.json();
    assert.equal(beforeBody.coverage_gaps.length, 1);
    assert.equal(beforeBody.coverage_gaps[0].evidence_state, 'PERSISTED_UNOBSERVED');
    assert.equal(beforeBody.coverage_gaps[0].missing_minutes, 2);
    assert.equal((await read(memberToken)).status, 404);
    assert.equal((await read(null)).status, 401);

    // A synthetic backdated, policy-scoped denial exercises the real atomic append path.
    await source.transaction(async txn => {
      const auditRows = await txn.query(`INSERT INTO audit_events
        (id,project_id,actor_user_id,request_id,action,outcome,resource_type,resource_id,metadata,created_at)
        VALUES ($1,$2::uuid,NULL,$3,'GATEWAY_REQUEST','DENIED','PROJECT',$2::uuid::text,$4::jsonb,$5)
        RETURNING *`, [randomUUID(), project.id, `r73-late:${runId}`, JSON.stringify({ code: 'POLICY_DENIED' }), minute(-9)]);
      const audit = txn.create(e.AuditEventEntity, {
        id: auditRows[0].id, projectId: project.id, actorUserId: null,
        requestId: auditRows[0].request_id, action: auditRows[0].action,
        outcome: auditRows[0].outcome, resourceType: auditRows[0].resource_type,
        resourceId: auditRows[0].resource_id, metadata: auditRows[0].metadata,
        createdAt: auditRows[0].created_at,
      });
      await appendProjectDeniedEvent(txn, audit, { id: policy.id, version: 1 });
    });
    const oldRecord = await manager.query('SELECT status FROM online_observation_gaps WHERE id=$1', [recorded[0].id]);
    assert.equal(oldRecord[0].status, 'SUPERSEDED');
    const middle = await manager.query(`SELECT id FROM online_rule_windows
      WHERE project_id=$1 AND policy_version_id=$2 AND window_start=$3`, [project.id, policy.id, minute(-9)]);
    assert.equal(middle.length, 1);
    const afterLateResponse = await read(ownerToken);
    assert.equal(afterLateResponse.status, 200);
    const afterLateBody = await afterLateResponse.json();
    assert.equal(afterLateBody.coverage_gaps.length, 1);
    assert.equal(afterLateBody.coverage_gaps[0].missing_minutes, 1);
    assert.equal(afterLateBody.coverage_gaps[0].evidence_state, 'READ_DERIVED_UNOBSERVED');
    assert.equal(afterLateBody.coverage_gaps[0].from_inclusive, minute(-8).toISOString());
    const thirdWorker = await promisify(execFile)(process.execPath, workerArgs,
      { cwd: root, env: childEnv, windowsHide: true, timeout: 30_000 });
    assert.equal(JSON.parse(thirdWorker.stdout.trim()).recorded, true);
    const finalResponse = await read(ownerToken);
    assert.equal(finalResponse.status, 200);
    const finalBody = await finalResponse.json();
    assert.equal(finalBody.coverage_gaps.length, 1);
    assert.equal(finalBody.coverage_gaps[0].missing_minutes, 1);
    assert.equal(finalBody.coverage_gaps[0].evidence_state, 'PERSISTED_UNOBSERVED');
    const counts = {
      windows: await manager.countBy(e.OnlineRuleWindowEntity, { projectId: project.id }),
      gaps: await manager.countBy(e.OnlineObservationGapEntity, { projectId: project.id }),
      actions: await manager.countBy(e.OnlineRuleActionEntity, { projectId: project.id }),
      calls: await manager.countBy(e.GatewayRequestEntity, { projectId: project.id }),
    };
    assert.deepEqual(counts, { windows: 3, gaps: 2, actions: 0, calls: 0 });

    vite = await createServer({ configFile: path.join(root, 'apps', 'web', 'vite.config.ts'),
      root: path.join(root, 'apps', 'web'), logLevel: 'silent',
      server: { host: '127.0.0.1', port: webPort, strictPort: true,
        proxy: { '/api': `http://127.0.0.1:${apiPort}` } } });
    await vite.listen();
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    assert.equal((await page.goto(`http://127.0.0.1:${webPort}/`, { waitUntil: 'networkidle' }))?.status(), 200);
    await page.getByLabel('邮箱').fill(ownerEmail);
    await page.getByLabel('密码', { exact: true }).fill(ownerPassword);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.locator('.toolbar select').waitFor();
    await page.locator('.toolbar select').selectOption(project.id);
    await page.locator('.workspace-nav button[aria-controls="view-online"]').click();
    const panel = page.getByRole('region', { name: '在线观察窗口' });
    const gap = panel.locator('[aria-label="在线观察缺口"]');
    await gap.waitFor({ state: 'visible' });
    assert.match(await gap.innerText(), /缺 1 分钟/);
    assert.match(await gap.innerText(), /持久缺口记录于/);
    assert.equal(pageErrors.length, 0);
    await panel.screenshot({ path: path.join(output.directory, '持久缺口与迟到事件.png') });

    // Authority outage must fail, not report that the gap scan was simply empty.
    let faultWorkerExitCode = null;
    docker(['pause', containerId]);
    try {
      await assert.rejects(promisify(execFile)(process.execPath, workerArgs,
        { cwd: root, env: childEnv, windowsHide: true, timeout: 15_000 }), error => {
        faultWorkerExitCode = Number(error.code);
        return Number.isInteger(faultWorkerExitCode) && faultWorkerExitCode !== 0;
      });
    } finally { docker(['unpause', containerId]); }
    await waitReady(async () => (await source.query('SELECT 1 AS ok'))[0]?.ok === 1, 'PostgreSQL recovery');
    const afterFaultCounts = {
      windows: await manager.countBy(e.OnlineRuleWindowEntity, { projectId: project.id }),
      gaps: await manager.countBy(e.OnlineObservationGapEntity, { projectId: project.id }),
      actions: await manager.countBy(e.OnlineRuleActionEntity, { projectId: project.id }),
      calls: await manager.countBy(e.GatewayRequestEntity, { projectId: project.id }),
    };
    assert.deepEqual(afterFaultCounts, counts);

    result = { passed: true, run_id: runId, environment: 'DISPOSABLE_POSTGRESQL_TWO_WORKER_PROCESSES_REAL_API_EDGE',
      migration_count: migrations[0].count, project_id: project.id, worker_processes: outcomes,
      original_interval_minutes: beforeBody.coverage_gaps[0].missing_minutes,
      original_evidence_state: beforeBody.coverage_gaps[0].evidence_state,
      late_window_inserted: true, old_interval_status: oldRecord[0].status,
      after_late_evidence_state: afterLateBody.coverage_gaps[0].evidence_state,
      final_interval_minutes: finalBody.coverage_gaps[0].missing_minutes,
      final_evidence_state: finalBody.coverage_gaps[0].evidence_state,
      member_status: 404, anonymous_status: 401, counts, browser_errors: pageErrors.length,
      fault_worker_exit_code: faultWorkerExitCode, after_fault_counts: afterFaultCounts,
      upstream_calls: 0, main_compose_touched: false,
      screenshot: path.relative(root, path.join(output.directory, '持久缺口与迟到事件.png')).split(path.sep).join('/') };
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (vite) await vite.close().catch(() => {});
    if (app) await app.close().catch(() => {});
    if (source?.isInitialized) await source.destroy().catch(() => {});
    if (containerId) {
      try {
        const label = docker(['inspect', '--format', '{{ index .Config.Labels "codex.owner" }}', containerId]);
        if (label === ownerLabel) docker(['stop', '--time', '5', containerId]);
      } catch { /* The owned ephemeral container may already be gone. */ }
    }
  }
  if (result) {
    await waitReady(() => docker(['ps', '-a', '-q', '--filter', `id=${containerId}`]) === '', 'Disposable PostgreSQL removal');
    result.disposable_database_removed = true;
    writeFileSync(output.result, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }
}

if (workerOnly) await runWorkerOnly();
else await runMain();
