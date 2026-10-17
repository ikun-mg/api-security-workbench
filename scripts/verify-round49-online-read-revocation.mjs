// Isolated disposable PostgreSQL plus two independent API processes. No Harness or real upstream.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

assert.equal(process.env.ROUND49_LOCAL_REGRESSION, '1');
assert.match(process.env.DATABASE_URL ?? '', /^postgresql:\/\/[^@]+@127\.0\.0\.1:5459\/gateway_round49$/);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const evidenceDir = path.join(root, 'docs', 'evidence', '第49轮');
await mkdir(evidenceDir, { recursive: true });
const secret = () => randomBytes(48).toString('base64');
process.env.NODE_ENV = 'development';
process.env.APP_ROLE = 'api';
process.env.PORT = '3049';
process.env.HOST = '127.0.0.1';
process.env.ONLINE_RULE_MODE = 'observe';
process.env.UPSTREAM_MODE = 'disabled';
process.env.BOOTSTRAP_ENABLED = 'false';
process.env.JWT_SECRET = secret();
process.env.TOKEN_PEPPER = secret();
process.env.CREDENTIAL_MASTER_KEY = randomBytes(32).toString('base64');

const { default: dataSource } = await import('../apps/api/dist/database/data-source.js');
const entities = await import('../apps/api/dist/access/access.entities.js');
const { hashPassword } = await import('../apps/api/dist/security/secrets.js');
const runId = randomUUID();
const email = `round49-auditor-${runId}@example.invalid`;
const password = `Round49-${randomUUID()}!aA9`;
const ports = [3049, 3050];
const children = [];
const logs = new Map();
let initialized = false;

async function request(port, pathname, token, init = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1${pathname}`, {
    ...init, headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) },
  });
  return { status: response.status, body: await response.json(), requestId: response.headers.get('x-request-id') };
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
    try {
      const result = await fetch(`http://127.0.0.1:${port}/api/v1/health/live`);
      if (result.ok) return { port, pid: child.pid };
    } catch { /* wait for child to finish bootstrapping */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`${name} readiness timeout: ${logs.get(name)}`);
}

try {
  await dataSource.initialize(); initialized = true;
  await dataSource.runMigrations();
  const manager = dataSource.manager;
  const user = await manager.save(entities.UserEntity, manager.create(entities.UserEntity, {
    id: randomUUID(), email, passwordHash: await hashPassword(password), status: 'ACTIVE', systemRole: 'NONE',
  }));
  const project = await manager.save(entities.ProjectEntity, manager.create(entities.ProjectEntity, {
    id: randomUUID(), slug: `round49-${runId}`, name: 'Round49 isolated revocation fixture', createdBy: user.id,
  }));
  const membership = await manager.save(entities.MembershipEntity, manager.create(entities.MembershipEntity, {
    id: randomUUID(), projectId: project.id, userId: user.id, role: 'AUDITOR', createdBy: user.id,
  }));

  const apiA = await startApi(ports[0], 'api-a');
  const apiB = await startApi(ports[1], 'api-b');
  assert.notEqual(apiA.pid, apiB.pid, 'must be separate OS processes');
  const login = await request(apiA.port, '/auth/login', null, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  assert.equal(login.status, 201, 'auditor login must succeed');
  assert.match(login.body.token, /^usr_[A-Za-z0-9_-]{43}$/);
  const token = login.body.token;
  const endpoint = `/projects/${project.id}/online-rule-windows?limit=10`;
  const before = await Promise.all([request(apiA.port, endpoint, token), request(apiB.port, endpoint, token)]);
  assert.deepEqual(before.map(result => result.status), [200, 200]);

  const revocationCommittedAt = await manager.transaction(async tx => {
    await tx.update(entities.MembershipEntity, { id: membership.id }, { role: 'PROJECT_MEMBER' });
    const result = await tx.query('SELECT clock_timestamp() AS committed_at');
    return result[0].committed_at;
  });
  const after = await Promise.all([request(apiA.port, endpoint, token), request(apiB.port, endpoint, token)]);
  assert.deepEqual(after.map(result => result.status), [404, 404], 'both API instances must immediately reject a new request after commit');
  const denials = await manager.find(entities.AuditEventEntity, { where: {
    projectId: project.id, actorUserId: user.id, action: 'EVIDENCE_READ', outcome: 'DENIED',
  }, order: { createdAt: 'ASC' } });
  assert.equal(denials.length, 2, 'each instance denial must be audited');
  assert.equal(new Set(denials.map(row => row.requestId)).size, 2, 'denials must correspond to separate requests');

  const [chain] = await manager.query('SELECT verify_audit_chain($1::uuid) AS valid', [project.id]);
  const validAuditChain = chain?.valid === true;
  assert.ok(validAuditChain, 'database audit-chain verifier must validate the complete project chain');
  const result = {
    evidence_id: 'EVD-49-001', run_id: runId,
    source: 'TWO_INDEPENDENT_LOCAL_API_PROCESSES_SHARED_DISPOSABLE_POSTGRESQL',
    api_pids: [apiA.pid, apiB.pid], api_ports: ports,
    before_revoke_http_statuses: before.map(item => item.status),
    revoked_role: 'AUDITOR -> PROJECT_MEMBER', revocation_committed_at: new Date(revocationCommittedAt).toISOString(),
    after_revoke_http_statuses: after.map(item => item.status),
    denial_audit_count: denials.length, audit_chain_valid: validAuditChain,
    session_reused_without_relogin: true, database_source: 'DISPOSABLE_POSTGRESQL',
    real_upstream_calls: 0, in_flight_semantics_tested: false, passed: true,
  };
  await writeFile(path.join(evidenceDir, 'EVD-49-001-双API角色撤权传播.json'), JSON.stringify(result, null, 2) + '\n');
  await writeFile(path.join(evidenceDir, 'EVD-49-001-双API进程日志.txt'),
    `API-A PID ${apiA.pid}\n${logs.get('api-a')}\nAPI-B PID ${apiB.pid}\n${logs.get('api-b')}\n`);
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
