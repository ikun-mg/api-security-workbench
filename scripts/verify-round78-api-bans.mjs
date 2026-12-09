import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runId = randomUUID();
const owner = 'codex-r78-api-bans';
const container = `codex-r78-${runId.slice(0, 8)}`;
const ports = { db: 5478, apiA: 3078, apiB: 3079, harness: 4178 };
const dbPassword = randomBytes(24).toString('hex');
const controlToken = randomBytes(24).toString('base64url');
const tokenPepper = randomBytes(48).toString('base64');
const masterKey = randomBytes(32).toString('base64');
const adminPassword = `R78-${randomUUID()}!aA9`;
const ordinaryPassword = `R78-${randomUUID()}!bB8`;
const databaseUrl = `postgresql://postgres:${dbPassword}@127.0.0.1:${ports.db}/gateway_round78`;
const outputArgs = process.argv.slice(2);
if (outputArgs.length && (outputArgs.length !== 2 || outputArgs[0] !== '--output' || !outputArgs[1])) {
  throw new Error('Usage: node scripts/verify-round78-api-bans.mjs [--output <new-json-path>]');
}
const output = outputArgs.length ? path.resolve(outputArgs[1])
  : path.join(root, 'reports', 'round78', `api-bans-${runId}.json`);
const processes = [];
let database;
let containerId;
let paused = false;
let passed = false;
const checks = [];

function docker(args, env = process.env) {
  return execFileSync('docker', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
}
async function free(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve()));
  });
}
async function ready(url) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(800) })).ok) return; }
    catch { /* The isolated process may still be starting. */ }
    await delay(500);
  }
  throw new Error(`Isolated service did not become ready: ${url}`);
}
function child(script, env) {
  const processHandle = spawn(process.execPath, [script], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let diagnostic = '';
  for (const stream of [processHandle.stdout, processHandle.stderr]) stream.on('data', chunk => {
    diagnostic = (diagnostic + chunk.toString()).slice(-4000);
  });
  processes.push({ processHandle, getDiagnostic: () => diagnostic });
  return processHandle;
}
async function http(port, method, route, token, body, extra = {}) {
  const headers = { accept: 'application/json', ...extra };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`http://127.0.0.1:${port}/api/v1${route}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8_000),
  });
  return { status: response.status, data: await response.json() };
}
async function harnessClient(clientId) {
  const response = await fetch(`http://127.0.0.1:${ports.harness}/_control/clients/${clientId}`, {
    headers: { authorization: `Bearer ${controlToken}` }, signal: AbortSignal.timeout(2_000),
  });
  assert.equal(response.status, 200);
  return response.json();
}
async function call(port, token, operation, clientId, key = randomUUID()) {
  return http(port, 'POST', `/gateway/${operation === 'RESPONSES' ? 'responses' : 'harness-echo'}`, token,
    { model: 'gpt-4.1-mini-2025-04-14', input: 'round78-local-call', max_output_tokens: 16, client_request_id: clientId },
    { 'idempotency-key': key });
}
function check(name, condition) { assert.ok(condition, name); checks.push(name); }

try {
  assert.ok(!existsSync(output), 'Evidence output already exists; preserve the prior run');
  await Promise.all(Object.values(ports).map(free));
  docker(['image', 'inspect', 'postgres:18.1-alpine', '--format', '{{.Id}}']);
  const pgEnv = { ...process.env, POSTGRES_PASSWORD: dbPassword };
  containerId = docker(['run', '--detach', '--rm', '--name', container,
    '--label', `codex.owner=${owner}`, '--publish', `127.0.0.1:${ports.db}:5432`,
    '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_DB=gateway_round78', 'postgres:18.1-alpine'], pgEnv);

  const common = { ...process.env, NODE_ENV: 'development', APP_ROLE: 'api', HOST: '127.0.0.1',
    DATABASE_ENABLED: 'true', DATABASE_URL: databaseUrl, DATABASE_SSL: 'false',
    JWT_SECRET: randomBytes(48).toString('base64'), TOKEN_PEPPER: tokenPepper,
    CREDENTIAL_MASTER_KEY: masterKey, BOOTSTRAP_ENABLED: 'false',
    UPSTREAM_MODE: 'harness', HARNESS_BASE_URL: `http://127.0.0.1:${ports.harness}`,
    ONLINE_RULE_MODE: 'disabled', ONLINE_RULE_ACTION_MODE: 'disabled', FIXED_RULE_SEARCH_ENABLED: 'false' };

  const { Client } = await import('pg');
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const probe = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 800 });
    try { await probe.connect(); await probe.end(); break; }
    catch { await probe.end().catch(() => {}); if (attempt === 59) throw new Error('Disposable PostgreSQL not ready'); await delay(500); }
  }
  Object.assign(process.env, common);
  const { default: source } = await import('../apps/api/dist/database/data-source.js');
  database = source;
  await database.initialize();
  const migrations = await database.runMigrations();
  const banMigration = migrations.findIndex(migration => migration.name === 'ProjectApiBans1761300000000');
  check('all registered migrations including the API ban migration applied', banMigration >= 0 && migrations.length === database.migrations.length);
  check('project_api_bans table exists', (await database.query("SELECT to_regclass('project_api_bans') AS table_name"))[0].table_name === 'project_api_bans');
  for (let i = migrations.length - 1; i >= banMigration; i--) await database.undoLastMigration();
  check('last migration down removes only the new table', (await database.query("SELECT to_regclass('project_api_bans') AS table_name"))[0].table_name === null);
  const reapplied = await database.runMigrations();
  check('ban migration and its successors reapplied in order', reapplied.map(m => m.name).join() === migrations.slice(banMigration).map(m => m.name).join());

  const entities = await import('../apps/api/dist/access/access.entities.js');
  const { encryptValue, hashPassword, issueOpaqueToken, tokenDigest } = await import('../apps/api/dist/security/secrets.js');
  const { issueTotpSecret, totpAt } = await import('../apps/api/dist/security/totp.js');
  const adminSecret = issueTotpSecret();
  const adminId = randomUUID();
  const ordinaryId = randomUUID();
  const adminEncrypted = encryptValue(adminSecret, masterKey);
  await database.manager.save(entities.UserEntity, {
    id: adminId, email: `r78-admin-${runId}@example.invalid`, passwordHash: await hashPassword(adminPassword),
    status: 'ACTIVE', systemRole: 'SYSTEM_ADMIN', mfaCiphertext: adminEncrypted.ciphertext,
    mfaNonce: adminEncrypted.nonce, mfaAuthTag: adminEncrypted.authTag,
    mfaConfirmedAt: new Date(), mfaLastStep: null,
  });
  await database.manager.save(entities.UserEntity, {
    id: ordinaryId, email: `r78-user-${runId}@example.invalid`, passwordHash: await hashPassword(ordinaryPassword),
    status: 'ACTIVE', systemRole: 'NONE', mfaCiphertext: null, mfaNonce: null,
    mfaAuthTag: null, mfaConfirmedAt: null, mfaLastStep: null,
  });
  const projects = {};
  const projectTokens = {};
  for (const label of ['A', 'B']) {
    const projectId = randomUUID();
    const token = issueOpaqueToken('prj');
    projects[label] = projectId;
    projectTokens[label] = token;
    await database.manager.save(entities.ProjectEntity, { id: projectId, slug: `r78-${label.toLowerCase()}-${runId.slice(0, 8)}`,
      name: `R78 ${label}`, status: 'ACTIVE', createdBy: adminId });
    await database.manager.save(entities.ProjectTokenEntity, { id: randomUUID(), projectId, name: `R78 ${label}`,
      status: 'ACTIVE', tokenDigest: tokenDigest(token, tokenPepper), displayPrefix: token.slice(0, 10),
      displaySuffix: token.slice(-6), expiresAt: new Date(Date.now() + 60 * 60_000), revokedAt: null, createdBy: adminId });
    await database.manager.save(entities.UpstreamServiceEntity, { id: randomUUID(), projectId,
      kind: 'OPENAI_RESPONSES', baseUrl: `http://127.0.0.1:${ports.harness}`,
      allowedModel: 'gpt-4.1-mini-2025-04-14', status: 'ACTIVE', updatedBy: adminId });
    await database.manager.save(entities.PolicyVersionEntity, { id: randomUUID(), projectId, version: 1,
      allowedEndpoint: '/v1/responses', allowedModel: 'gpt-4.1-mini-2025-04-14',
      maxRequestsPerMinute: 100, maxConcurrency: 10, maxInputChars: 4000,
      effectiveAt: new Date(), createdBy: adminId });
  }

  child(path.join(root, 'apps/harness/dist/server.js'), { ...process.env, HARNESS_HOST: '127.0.0.1',
    HARNESS_PORT: String(ports.harness), HARNESS_CONTROL_TOKEN: controlToken });
  child(path.join(root, 'apps/api/dist/main.js'), { ...common, PORT: String(ports.apiA), INSTANCE_ID: 'r78-api-a' });
  child(path.join(root, 'apps/api/dist/main.js'), { ...common, PORT: String(ports.apiB), INSTANCE_ID: 'r78-api-b' });
  await Promise.all([
    ready(`http://127.0.0.1:${ports.harness}/health/ready`),
    ready(`http://127.0.0.1:${ports.apiA}/api/v1/health/ready`),
    ready(`http://127.0.0.1:${ports.apiB}/api/v1/health/ready`),
  ]);
  check('independent API processes and Harness ready', processes.length === 3 && processes[1].processHandle.pid !== processes[2].processHandle.pid);

  const adminLogin = await http(ports.apiA, 'POST', '/auth/login', null,
    { email: `r78-admin-${runId}@example.invalid`, password: adminPassword, otp: totpAt(adminSecret, Date.now()) });
  check('real administrator password and TOTP login', adminLogin.status === 201 && /^usr_/.test(adminLogin.data.token));
  const adminSession = adminLogin.data.token;
  const noReauth = await http(ports.apiA, 'POST', `/projects/${projects.A}/api-bans`, adminSession,
    { operation: 'RESPONSES', expires_at: new Date(Date.now() + 60_000).toISOString(), reason: '第78轮受控演示项目接口封禁权限反例验证' });
  check('admin without recent reauthentication denied', noReauth.status === 403);
  const futureOtp = totpAt(adminSecret, Date.now() + 30_000);
  const reauth = await http(ports.apiA, 'POST', '/auth/reauth', adminSession, { password: adminPassword, otp: futureOtp });
  check('real administrator recent reauthentication', reauth.status === 201);
  const ordinaryLogin = await http(ports.apiB, 'POST', '/auth/login', null,
    { email: `r78-user-${runId}@example.invalid`, password: ordinaryPassword });
  check('ordinary user login for negative authorization', ordinaryLogin.status === 201 && /^usr_/.test(ordinaryLogin.data.token));

  const before = [
    await call(ports.apiA, projectTokens.A, 'RESPONSES', 'r78-a-response-before', 'r78-old-key'),
    await call(ports.apiB, projectTokens.A, 'HARNESS_ECHO', 'r78-a-echo-before'),
    await call(ports.apiB, projectTokens.B, 'RESPONSES', 'r78-b-response-before'),
  ];
  check('A/Responses, A/Echo and B/Responses work before ban', before.every(row => row.status === 200));
  for (const [index, clientId, endpoint] of [
    [0, 'r78-a-response-before', '/v1/responses'], [1, 'r78-a-echo-before', '/v1/echo'],
    [2, 'r78-b-response-before', '/v1/responses'],
  ]) {
    const records = await harnessClient(clientId);
    check(`baseline Harness route ${index}`, records.length === 1 && records[0].endpoint === endpoint);
  }

  const expiry = new Date(Date.now() + 20_000).toISOString();
  const banInput = { operation: 'RESPONSES', expires_at: expiry,
    reason: '第78轮受控测试仅临时封禁项目A的Responses接口' };
  const ordinaryDenied = await http(ports.apiB, 'POST', `/projects/${projects.A}/api-bans`, ordinaryLogin.data.token, banInput);
  check('ordinary user cannot create ban through HTTP', ordinaryDenied.status === 403);
  const invalidOperation = await http(ports.apiA, 'POST', `/projects/${projects.A}/api-bans`, adminSession,
    { ...banInput, operation: 'https://127.0.0.1/private' });
  check('arbitrary target rejected by real DTO validation', invalidOperation.status === 400);
  const invalidTime = await http(ports.apiA, 'POST', `/projects/${projects.A}/api-bans`, adminSession,
    { ...banInput, expires_at: '2026-12-01T12:00:00' });
  check('timezone-free expiry rejected by real DTO validation', invalidTime.status === 400);
  const ban = await http(ports.apiA, 'POST', `/projects/${projects.A}/api-bans`, adminSession, banInput);
  check('administrator creates exact project/operation ban', ban.status === 201 && ban.data.active === true && ban.data.operation === 'RESPONSES');
  const duplicate = await http(ports.apiB, 'POST', `/projects/${projects.A}/api-bans`, adminSession, banInput);
  check('duplicate active ban rejected across API instances', duplicate.status === 409);
  const crossProjectRevoke = await http(ports.apiB, 'POST', `/projects/${projects.B}/api-bans/${ban.data.id}/revoke`, adminSession);
  check('cross-project revoke cannot locate A ban', crossProjectRevoke.status === 404);

  const deniedA = await Promise.all([
    call(ports.apiA, projectTokens.A, 'RESPONSES', 'r78-a-response-denied-1'),
    call(ports.apiB, projectTokens.A, 'RESPONSES', 'r78-a-response-denied-2'),
  ]);
  check('A/Responses denied by two independent APIs', deniedA.every(row => row.status === 403 && row.data.code === 'API_TEMP_BANNED'));
  const oldKeyReplay = await call(ports.apiB, projectTokens.A, 'RESPONSES', 'r78-a-response-before', 'r78-old-key');
  check('old key cannot bypass a later ban', oldKeyReplay.status === 403 && oldKeyReplay.data.code === 'API_TEMP_BANNED');
  const otherOperations = [
    await call(ports.apiA, projectTokens.A, 'HARNESS_ECHO', 'r78-a-echo-during'),
    await call(ports.apiB, projectTokens.B, 'RESPONSES', 'r78-b-response-during'),
  ];
  check('A/Echo and B/Responses remain available', otherOperations.every(row => row.status === 200));
  for (const clientId of ['r78-a-response-denied-1', 'r78-a-response-denied-2']) {
    check(`denial has zero Harness records ${clientId}`, (await harnessClient(clientId)).length === 0);
  }
  check('A/Echo and B/Responses each reached Harness',
    (await harnessClient('r78-a-echo-during')).length === 1 && (await harnessClient('r78-b-response-during')).length === 1);
  const activeList = await http(ports.apiB, 'GET', `/projects/${projects.A}/api-bans`, adminSession);
  check('shared database shows active ban through second API', activeList.status === 200 && activeList.data.some(row => row.id === ban.data.id && row.active));

  const waitMs = Math.max(0, Date.parse(expiry) - Date.now() + 250);
  await delay(waitMs);
  const afterExpiry = await call(ports.apiB, projectTokens.A, 'RESPONSES', 'r78-a-response-expired');
  check('expiry automatically stops rejecting A/Responses', afterExpiry.status === 200 && (await harnessClient('r78-a-response-expired')).length === 1);
  const expiredList = await http(ports.apiA, 'GET', `/projects/${projects.A}/api-bans`, adminSession);
  check('expired ban remains as inactive history', expiredList.status === 200 && expiredList.data.some(row => row.id === ban.data.id && !row.active));

  const echoBan = await http(ports.apiB, 'POST', `/projects/${projects.A}/api-bans`, adminSession,
    { operation: 'HARNESS_ECHO', expires_at: new Date(Date.now() + 60_000).toISOString(),
      reason: '第78轮受控测试提前解除项目A的Echo接口封禁' });
  check('second operation can be banned independently', echoBan.status === 201);
  const echoDenied = await call(ports.apiA, projectTokens.A, 'HARNESS_ECHO', 'r78-a-echo-denied');
  check('A/Echo ban denies before revocation', echoDenied.status === 403 && (await harnessClient('r78-a-echo-denied')).length === 0);
  const revoked = await http(ports.apiA, 'POST', `/projects/${projects.A}/api-bans/${echoBan.data.id}/revoke`, adminSession);
  check('administrator revokes exact A/Echo ban', revoked.status === 201 && revoked.data.active === false);
  const echoAfterRevoke = await call(ports.apiB, projectTokens.A, 'HARNESS_ECHO', 'r78-a-echo-revoked');
  check('A/Echo resumes after explicit ban revocation', echoAfterRevoke.status === 200 && (await harnessClient('r78-a-echo-revoked')).length === 1);

  docker(['pause', container]); paused = true;
  try {
    const authorityDown = await call(ports.apiA, projectTokens.B, 'RESPONSES', 'r78-b-authority-down');
    check('authoritative database loss fails closed', authorityDown.status === 503 && (await harnessClient('r78-b-authority-down')).length === 0);
  } finally { docker(['unpause', container]); paused = false; }
  await ready(`http://127.0.0.1:${ports.apiA}/api/v1/health/ready`);

  const rows = await database.query(`SELECT project_id, operation, revoked_at, expires_at FROM project_api_bans ORDER BY created_at`);
  const projectARequests = await database.query('SELECT count(*)::int AS count FROM gateway_requests WHERE project_id=$1', [projects.A]);
  const projectBRequests = await database.query('SELECT count(*)::int AS count FROM gateway_requests WHERE project_id=$1', [projects.B]);
  const chain = await database.query('SELECT verify_audit_chain($1::uuid) AS valid', [projects.A]);
  const deniedAudits = await database.query(`SELECT count(*)::int AS count FROM audit_events
    WHERE project_id=$1 AND action='GATEWAY_REQUEST' AND outcome='DENIED' AND metadata->>'code'='API_TEMP_BANNED'`, [projects.A]);
  check('two exact bans persisted only for project A', rows.length === 2 && rows.every(row => row.project_id === projects.A));
  check('denied calls create no gateway request row', projectARequests[0].count === 5 && projectBRequests[0].count === 2);
  check('A audit chain valid with scoped denial events', chain[0].valid === true && deniedAudits[0].count >= 4);
  passed = true;
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify({ schema_version: 1, run_id: runId, git_commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    result: 'passed', environment: 'DISPOSABLE_POSTGRESQL_18_1 + TWO_LOCAL_API_PROCESSES + LOCAL_HARNESS',
    checks, migration_count: migrations.length, ban_rows: rows.length, gateway_requests_A: projectARequests[0].count,
    gateway_requests_B: projectBRequests[0].count, project_A_ban_denial_audits: deniedAudits[0].count,
    audit_chain_valid: chain[0].valid, main_compose_touched: false, real_upstream_used: false,
  }, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ result: 'passed', checks: checks.length, evidence: path.relative(root, output).replaceAll('\\', '/') }));
} catch (error) {
  console.error(JSON.stringify({ result: 'failed', message: error instanceof Error ? error.message : String(error), checks_completed: checks.length,
    child_tail: processes.map((entry, index) => ({ index, tail: entry.getDiagnostic().replace(/postgresql:\/\/[^\s]+/g, '<redacted-db-url>').slice(-1000) })) }));
  process.exitCode = 1;
} finally {
  if (paused) { try { docker(['unpause', container]); } catch { /* Keep original failure visible. */ } }
  for (const entry of processes.reverse()) {
    if (entry.processHandle.exitCode === null) entry.processHandle.kill();
  }
  if (database?.isInitialized) await database.destroy().catch(() => {});
  if (containerId) {
    try {
      const label = docker(['inspect', '--format', '{{ index .Config.Labels "codex.owner" }}', containerId]);
      if (label === owner) docker(['stop', '--time', '5', containerId]);
    } catch { /* Container may already be terminal. */ }
  }
}
