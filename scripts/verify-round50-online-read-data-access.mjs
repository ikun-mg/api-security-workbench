// Isolated disposable PostgreSQL plus two independent APIs, with a real protected observation row.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

assert.equal(process.env.ROUND50_LOCAL_REGRESSION, '1');
assert.match(process.env.DATABASE_URL ?? '', /^postgresql:\/\/[^@]+@127\.0\.0\.1:5460\/gateway_round50$/);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const evidenceDir = path.join(root, 'docs', 'evidence', '第50轮');
await mkdir(evidenceDir, { recursive: true });
process.env.NODE_ENV = 'development';
process.env.APP_ROLE = 'api';
process.env.PORT = '3051';
process.env.HOST = '127.0.0.1';
process.env.ONLINE_RULE_MODE = 'observe';
process.env.UPSTREAM_MODE = 'disabled';
process.env.BOOTSTRAP_ENABLED = 'false';
process.env.JWT_SECRET = randomBytes(48).toString('base64');
process.env.TOKEN_PEPPER = randomBytes(48).toString('base64');
process.env.CREDENTIAL_MASTER_KEY = randomBytes(32).toString('base64');

const { default: dataSource } = await import('../apps/api/dist/database/data-source.js');
const entities = await import('../apps/api/dist/access/access.entities.js');
const { hashPassword } = await import('../apps/api/dist/security/secrets.js');
const runId = randomUUID();
const password = `Round50-${randomUUID()}!aA9`;
const apiPorts = [3051, 3052];
const children = [];
const logs = new Map();
let initialized = false;

async function request(port, pathname, token, init = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1${pathname}`, {
    ...init, headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) },
  });
  return { status: response.status, body: await response.json() };
}

async function startApi(port, name) {
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'verify-round49-online-read-revocation-worker.mjs')], {
    cwd: root, env: { ...process.env, ROUND49_API_PORT: String(port) }, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  logs.set(name, '');
  child.stdout.on('data', chunk => { logs.set(name, logs.get(name) + chunk.toString()); });
  child.stderr.on('data', chunk => { logs.set(name, logs.get(name) + chunk.toString()); });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${name} exited early: ${logs.get(name)}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/api/v1/health/live`)).ok) return { port, pid: child.pid }; }
    catch { /* child still starting */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`${name} readiness timeout: ${logs.get(name)}`);
}

try {
  await dataSource.initialize(); initialized = true;
  await dataSource.runMigrations();
  const manager = dataSource.manager;
  const user = await manager.save(entities.UserEntity, manager.create(entities.UserEntity, {
    id: randomUUID(), email: `round50-auditor-${runId}@example.invalid`,
    passwordHash: await hashPassword(password), status: 'ACTIVE', systemRole: 'NONE',
  }));
  const project = await manager.save(entities.ProjectEntity, manager.create(entities.ProjectEntity, {
    id: randomUUID(), slug: `round50-${runId}`, name: 'Round50 protected observation fixture', createdBy: user.id,
  }));
  const membership = await manager.save(entities.MembershipEntity, manager.create(entities.MembershipEntity, {
    id: randomUUID(), projectId: project.id, userId: user.id, role: 'AUDITOR', createdBy: user.id,
  }));
  const policy = await manager.save(entities.PolicyVersionEntity, manager.create(entities.PolicyVersionEntity, {
    id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
    allowedModel: 'isolated-test-model', maxRequestsPerMinute: 20, maxConcurrency: 4,
    maxInputChars: 1000, effectiveAt: new Date(), createdBy: user.id,
  }));
  const window = await manager.save(entities.OnlineRuleWindowEntity, manager.create(entities.OnlineRuleWindowEntity, {
    id: randomUUID(), projectId: project.id, policyVersionId: policy.id,
    windowStart: new Date(Math.floor(Date.now() / 60_000) * 60_000),
    ruleVersion: 'online-observer-v0', status: 'OPEN',
    summary: { admitted_count: 1 }, qualityCodes: [], sourceHash: null, assessedAt: null, lastVerifiedAt: null,
  }));

  const [apiA, apiB] = await Promise.all(apiPorts.map((port, index) => startApi(port, `api-${index + 1}`)));
  assert.notEqual(apiA.pid, apiB.pid);
  const login = await request(apiA.port, '/auth/login', null, { method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }) });
  assert.equal(login.status, 201);
  const token = login.body.token;
  assert.match(token, /^usr_[A-Za-z0-9_-]{43}$/);
  const endpoint = `/projects/${project.id}/online-rule-windows?limit=10`;
  const allowed = await Promise.all([request(apiA.port, endpoint, token), request(apiB.port, endpoint, token)]);
  assert.deepEqual(allowed.map(item => item.status), [200, 200]);
  for (const response of allowed) {
    assert.equal(response.body.items.length, 1);
    assert.equal(response.body.items[0].id, window.id);
    assert.equal(response.body.items[0].summary.admitted_count, 1);
    assert.equal(response.body.items[0].effective_status, 'OPEN');
  }

  const [commit] = await manager.transaction(async tx => {
    await tx.update(entities.MembershipEntity, { id: membership.id }, { role: 'PROJECT_MEMBER' });
    return tx.query('SELECT clock_timestamp() AS committed_at');
  });
  const denied = await Promise.all([request(apiA.port, endpoint, token), request(apiB.port, endpoint, token)]);
  assert.deepEqual(denied.map(item => item.status), [404, 404]);
  for (const response of denied) {
    assert.ok(!JSON.stringify(response.body).includes(window.id), 'denied response must not disclose the protected window');
    assert.ok(!JSON.stringify(response.body).includes('admitted_count'), 'denied response must not disclose the protected summary');
  }
  const denials = await manager.find(entities.AuditEventEntity, { where: {
    projectId: project.id, actorUserId: user.id, action: 'EVIDENCE_READ', outcome: 'DENIED',
  } });
  assert.equal(denials.length, 2);
  const [chain] = await manager.query('SELECT verify_audit_chain($1::uuid) AS valid', [project.id]);
  assert.equal(chain?.valid, true);

  const result = {
    evidence_id: 'EVD-50-001', run_id: runId,
    source: 'TWO_INDEPENDENT_LOCAL_API_PROCESSES_REAL_HTTP_DISPOSABLE_POSTGRESQL',
    api_pids: [apiA.pid, apiB.pid], api_ports: apiPorts,
    protected_window_id: window.id,
    allowed_http_statuses: allowed.map(item => item.status),
    allowed_window_counts: allowed.map(item => item.body.items.length),
    allowed_window_summary_counts: allowed.map(item => item.body.items[0].summary.admitted_count),
    revoked_role: 'AUDITOR -> PROJECT_MEMBER', revocation_committed_at: new Date(commit.committed_at).toISOString(),
    denied_http_statuses: denied.map(item => item.status),
    denied_responses_exclude_window_and_summary: true,
    denial_audit_count: denials.length, audit_chain_valid: true,
    same_session_reused: true, upstream_mode: 'disabled', real_upstream_calls: 0,
    in_flight_semantics_tested: false, passed: true,
  };
  await writeFile(path.join(evidenceDir, 'EVD-50-001-在线读取数据撤权传播.json'), JSON.stringify(result, null, 2) + '\n');
  await writeFile(path.join(evidenceDir, 'EVD-50-001-双API进程日志.txt'),
    `API-1 PID ${apiA.pid}\n${logs.get('api-1')}\nAPI-2 PID ${apiB.pid}\n${logs.get('api-2')}\n`);
  console.log(JSON.stringify(result));
} finally {
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  await Promise.all(children.map(child => new Promise(resolve => {
    if (child.exitCode !== null) return resolve();
    const timer = setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); resolve(); }, 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  })));
  if (initialized) await dataSource.destroy();
}
