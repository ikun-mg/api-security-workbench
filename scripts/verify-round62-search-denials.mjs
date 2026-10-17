import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import net from 'node:net';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

const verificationId = randomUUID();
const ownerLabel = 'codex-r62-search-denials';
const containerName = `codex-r62-${verificationId.slice(0, 8)}`;
const dbPort = 5462;
const apiPort = 3062;
const dbPassword = randomBytes(24).toString('hex');
const databaseUrl = `postgresql://postgres:${dbPassword}@127.0.0.1:${dbPort}/gateway_round62`;
let containerId;
let dataSource;
let initialized = false;
let apiApp;
let harnessSpy;
let harnessCalls = 0;

function docker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
}

async function assertPortFree(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve()));
  });
}

async function waitUntilReady(check, label) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if (await check()) return; } catch { /* Wait for the disposable service to start. */ }
    await delay(500);
  }
  throw new Error(`${label} did not become ready within 30 seconds`);
}

async function seedUser(UserEntity, hashPassword, encryptValue, email, password, role, mfaSecret, masterKey) {
  const encrypted = mfaSecret ? encryptValue(mfaSecret, masterKey) : null;
  return dataSource.manager.save(UserEntity, dataSource.manager.create(UserEntity, {
    id: randomUUID(), email, passwordHash: await hashPassword(password), status: 'ACTIVE', systemRole: role,
    mfaCiphertext: encrypted?.ciphertext ?? null, mfaNonce: encrypted?.nonce ?? null,
    mfaAuthTag: encrypted?.authTag ?? null, mfaConfirmedAt: mfaSecret ? new Date() : null, mfaLastStep: null,
  }));
}

async function postJson(url, body, token) {
  const headers = { 'content-type': 'application/json' };
  if (token !== undefined) headers.authorization = token;
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  let payload = {};
  try { payload = await response.json(); } catch { /* Empty responses remain assertable by status. */ }
  return { status: response.status, payload };
}

function experimentRuns() {
  try { return readdirSync('reports/experiments').sort(); }
  catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
}

try {
  await Promise.all([dbPort, apiPort].map(assertPortFree));
  const postgresImage = 'postgres:18.1-alpine';
  assert.ok(docker(['image', 'inspect', postgresImage, '--format', '{{.Id}}']));

  const previousPostgresPassword = process.env.POSTGRES_PASSWORD;
  process.env.POSTGRES_PASSWORD = dbPassword;
  try {
    containerId = docker(['run', '--detach', '--rm', '--name', containerName,
      '--label', `codex.owner=${ownerLabel}`,
      '--publish', `127.0.0.1:${dbPort}:5432`,
      '--env', 'POSTGRES_PASSWORD',
      '--env', 'POSTGRES_DB=gateway_round62',
      postgresImage]);
  } finally {
    if (previousPostgresPassword === undefined) delete process.env.POSTGRES_PASSWORD;
    else process.env.POSTGRES_PASSWORD = previousPostgresPassword;
  }

  process.env.NODE_ENV = 'development';
  process.env.APP_ROLE = 'api';
  process.env.PORT = String(apiPort);
  process.env.HOST = '127.0.0.1';
  process.env.DATABASE_ENABLED = 'true';
  process.env.DATABASE_URL = databaseUrl;
  process.env.DATABASE_SSL = 'false';
  process.env.JWT_SECRET = randomBytes(48).toString('base64');
  process.env.TOKEN_PEPPER = randomBytes(48).toString('base64');
  process.env.CREDENTIAL_MASTER_KEY = randomBytes(32).toString('base64');
  process.env.BOOTSTRAP_ENABLED = 'false';
  process.env.UPSTREAM_MODE = 'harness';
  process.env.ONLINE_RULE_MODE = 'disabled';
  process.env.ONLINE_RULE_ACTION_MODE = 'disabled';
  process.env.FIXED_RULE_SEARCH_ENABLED = 'true';

  harnessSpy = createServer((_request, response) => {
    harnessCalls += 1;
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  await new Promise((resolve, reject) => harnessSpy.once('error', reject).listen(0, '127.0.0.1', resolve));
  const harnessPort = harnessSpy.address().port;
  process.env.HARNESS_BASE_URL = `http://127.0.0.1:${harnessPort}`;

  const { Client } = await import('pg');
  await waitUntilReady(async () => {
    const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 800 });
    try { await client.connect(); await client.end(); return true; }
    catch { try { await client.end(); } catch { /* Ignore a connection that never opened. */ } return false; }
  }, 'Disposable PostgreSQL');

  const { default: source } = await import('../apps/api/dist/database/data-source.js');
  dataSource = source;
  const entities = await import('../apps/api/dist/access/access.entities.js');
  const { encryptValue, hashPassword } = await import('../apps/api/dist/security/secrets.js');
  const { issueTotpSecret, totpAt, verifyTotp } = await import('../apps/api/dist/security/totp.js');
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../apps/api/dist/app.module.js');
  const { configureApplication } = await import('../apps/api/dist/bootstrap.js');

  await dataSource.initialize();
  initialized = true;
  await dataSource.runMigrations();
  const runDirectoryBaseline = experimentRuns();
  const masterKey = process.env.CREDENTIAL_MASTER_KEY;
  const adminEmail = `r62-admin-${verificationId}@example.invalid`;
  const adminPassword = `R62-${randomUUID()}!aA9`;
  const adminSecret = issueTotpSecret();
  const unenrolledAdminEmail = `r62-unenrolled-${verificationId}@example.invalid`;
  const unenrolledAdminPassword = `R62-${randomUUID()}!bB8`;
  const memberEmail = `r62-member-${verificationId}@example.invalid`;
  const memberPassword = `R62-${randomUUID()}!cC7`;
  await seedUser(entities.UserEntity, hashPassword, encryptValue, adminEmail, adminPassword,
    'SYSTEM_ADMIN', adminSecret, masterKey);
  await seedUser(entities.UserEntity, hashPassword, encryptValue, unenrolledAdminEmail, unenrolledAdminPassword,
    'SYSTEM_ADMIN', null, masterKey);
  await seedUser(entities.UserEntity, hashPassword, encryptValue, memberEmail, memberPassword,
    'NONE', null, masterKey);

  apiApp = await NestFactory.create(AppModule, { logger: false, bodyParser: false });
  configureApplication(apiApp);
  await apiApp.listen(apiPort, '127.0.0.1');
  const endpoint = `http://127.0.0.1:${apiPort}/api/v1/experiments/fixed-rule-search`;

  const noBearer = await postJson(endpoint, {}, undefined);
  assert.equal(noBearer.status, 401);
  const malformedBearer = await postJson(endpoint, {}, 'Bearer malformed');
  assert.equal(malformedBearer.status, 401);

  let invalidOtp = '000000';
  while (verifyTotp(adminSecret, invalidOtp, Date.now()) !== null) {
    invalidOtp = String((Number(invalidOtp) + 1) % 1_000_000).padStart(6, '0');
  }
  const invalidOtpLogin = await postJson(`http://127.0.0.1:${apiPort}/api/v1/auth/login`,
    { email: adminEmail, password: adminPassword, otp: invalidOtp });
  assert.equal(invalidOtpLogin.status, 401);

  const memberLogin = await postJson(`http://127.0.0.1:${apiPort}/api/v1/auth/login`,
    { email: memberEmail, password: memberPassword });
  assert.equal(memberLogin.status, 201);
  const memberAttempt = await postJson(endpoint, {}, `Bearer ${memberLogin.payload.token}`);
  assert.equal(memberAttempt.status, 403);

  const unenrolledLogin = await postJson(`http://127.0.0.1:${apiPort}/api/v1/auth/login`,
    { email: unenrolledAdminEmail, password: unenrolledAdminPassword });
  assert.equal(unenrolledLogin.status, 201);
  const unenrolledAttempt = await postJson(endpoint, {}, `Bearer ${unenrolledLogin.payload.token}`);
  assert.equal(unenrolledAttempt.status, 403);
  assert.equal(unenrolledAttempt.payload.code, 'MFA_ENROLLMENT_REQUIRED');

  const validAdminLogin = await postJson(`http://127.0.0.1:${apiPort}/api/v1/auth/login`,
    { email: adminEmail, password: adminPassword, otp: totpAt(adminSecret, Date.now()) });
  assert.equal(validAdminLogin.status, 201);
  const adminToken = `Bearer ${validAdminLogin.payload.token}`;

  process.env.FIXED_RULE_SEARCH_ENABLED = 'false';
  const disabledAttempt = await postJson(endpoint, {}, adminToken);
  assert.equal(disabledAttempt.status, 503);
  process.env.FIXED_RULE_SEARCH_ENABLED = 'true';

  const invalidBodyAttempt = await postJson(endpoint, { candidate: 'growth_moderate' }, adminToken);
  assert.equal(invalidBodyAttempt.status, 400);

  const runDirectoryDelta = experimentRuns().filter(name => !runDirectoryBaseline.includes(name));
  assert.deepEqual(runDirectoryDelta, [], 'Rejected requests must not start a development-search run');
  assert.equal(harnessCalls, 0, 'Rejected requests must not contact the configured local Harness spy');

  const immutableState = await dataSource.query(`
    SELECT
      (SELECT count(*)::int FROM gateway_requests) AS gateway_requests,
      (SELECT count(*)::int FROM upstream_probes) AS upstream_probes,
      (SELECT count(*)::int FROM policy_versions) AS policy_versions,
      (SELECT count(*)::int FROM online_rule_events) AS online_rule_events,
      (SELECT count(*)::int FROM online_rule_windows) AS online_rule_windows,
      (SELECT count(*)::int FROM online_rule_actions) AS online_rule_actions,
      (SELECT count(*)::int FROM channel_states) AS channel_states,
      (SELECT count(*)::int FROM automation_tasks) AS automation_tasks,
      (SELECT count(*)::int FROM automation_actions) AS automation_actions`);
  assert.deepEqual(immutableState[0], {
    gateway_requests: 0, upstream_probes: 0, policy_versions: 0, online_rule_events: 0,
    online_rule_windows: 0, online_rule_actions: 0, channel_states: 0, automation_tasks: 0,
    automation_actions: 0,
  });

  console.log(JSON.stringify({
    verification_run_id: verificationId,
    statuses: { no_bearer: noBearer.status, malformed_bearer: malformedBearer.status,
      invalid_otp_login: invalidOtpLogin.status, non_admin: memberAttempt.status,
      admin_without_mfa: unenrolledAttempt.status, feature_disabled: disabledAttempt.status,
      non_empty_body: invalidBodyAttempt.status },
    mfa_denial_code: unenrolledAttempt.payload.code,
    rejected_requests: 7,
    new_experiment_run_directories: runDirectoryDelta.length,
    local_harness_spy_requests: harnessCalls,
    gateway_and_automation_side_effects: 0,
    database: 'DISPOSABLE_POSTGRESQL',
    main_compose_touched: false,
    passed: true,
  }));
} finally {
  if (apiApp) await apiApp.close().catch(() => {});
  if (initialized && dataSource?.isInitialized) await dataSource.destroy().catch(() => {});
  if (harnessSpy) await new Promise(resolve => harnessSpy.close(() => resolve()));
  if (containerId) {
    try {
      const label = docker(['inspect', '--format', '{{ index .Config.Labels "codex.owner" }}', containerId]);
      if (label === ownerLabel) docker(['stop', '--time', '5', containerId]);
    } catch { /* Only this script's uniquely labelled container is eligible for cleanup. */ }
  }
}
