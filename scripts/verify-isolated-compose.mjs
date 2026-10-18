import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { assertStorageConfig, assertRuntimeStorage } from './isolated-compose-guards.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const args = process.argv.slice(2);
assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--output-dir'),
  'usage: node scripts/verify-isolated-compose.mjs [--output-dir NEW_DIRECTORY]');
const runId = randomUUID();
const project = `codex-verify-${runId.slice(0, 8)}`;
const output = path.resolve(args[1] ?? `reports/isolated-compose/${runId}`);
mkdirSync(path.dirname(output), { recursive: true });
mkdirSync(output); // Never overwrite prior evidence.
const rawPath = path.join(output, 'commands.txt');
const secrets = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex'),
  randomBytes(32).toString('base64'), randomBytes(32).toString('hex')];
const env = { ...process.env, COMPOSE_PARALLEL_LIMIT: '1', COMPOSE_BAKE: 'false',
  VERIFICATION_IMAGE_PREFIX: project, JWT_SECRET: secrets[0], TOKEN_PEPPER: secrets[1],
  CREDENTIAL_MASTER_KEY: secrets[2], HARNESS_CONTROL_TOKEN: secrets[3],
  BOOTSTRAP_ENABLED: 'false', BOOTSTRAP_TOKEN: '' };
const base = ['compose', '-p', project, '-f', 'deploy/compose.yaml'];
const compose = [...base, '-f', 'deploy/compose.verification.yaml',
  '--profile', 'multi-instance', '--profile', 'multi-worker', '--profile', 'tools'];
const services = ['api', 'api-secondary', 'worker', 'worker-secondary', 'web', 'harness', 'postgres'];
const report = { run_id: runId, project, started_at: new Date().toISOString(),
  source_commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim(),
  source_hashes: Object.fromEntries(['deploy/compose.yaml', 'deploy/compose.verification.yaml',
    'scripts/verify-isolated-compose.mjs', 'scripts/isolated-compose-guards.mjs', 'package-lock.json',
    'apps/api/Dockerfile', 'apps/web/Dockerfile', 'apps/harness/Dockerfile'].map(file =>
    [file, createHash('sha256').update(readFileSync(file)).digest('hex')])),
  real_upstream: false, physical_nodes: false, human_wf09: false, passed: false };
const redact = text => secrets.reduce((s, secret) => s.replaceAll(secret, '[REDACTED]'), String(text));
let resourcesCreated = false;

function docker(argv, { recordOutput = true } = {}) {
  appendFileSync(rawPath, `${new Date().toISOString()} docker ${JSON.stringify(argv)}\n`);
  const result = spawnSync('docker', argv, { cwd: root, env, encoding: 'utf8', windowsHide: true,
    timeout: 480_000, maxBuffer: 32 * 1024 * 1024 });
  appendFileSync(rawPath, recordOutput ? redact(`${result.stdout ?? ''}${result.stderr ?? ''}\nexit=${result.status}\n`)
    : `output omitted: contains environment or full configuration; exit=${result.status}\n`);
  if (result.error || result.status !== 0) throw new Error(`docker ${argv.slice(0, 2).join(' ')} failed: ${result.error?.message ?? result.status}`);
  return result.stdout.trim();
}
const dc = (argv, options) => docker([...compose, ...argv], options);
const sql = query => dc(['exec', '-T', 'postgres', 'psql', '-U', 'gateway', '-d', 'gateway', '-At', '-v', 'ON_ERROR_STOP=1', '-c', query]);
const inspect = id => JSON.parse(docker(['inspect', id], { recordOutput: false }))[0];
const ids = name => docker(['ps', '-aq', '--filter', `label=com.docker.compose.project=${name}`]).split(/\s+/).filter(Boolean);
function snapshotMain() {
  return ids('api-security-control').map(id => {
    const c = inspect(id);
    return { id: c.Id, name: c.Name, image: c.Image, started_at: c.State.StartedAt,
      state: c.State.Status, ports: c.HostConfig.PortBindings, mounts: c.Mounts };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
async function freePort(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer(); server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve()));
  });
}
async function waitFor(check, name) {
  for (let i = 0; i < 60; i++) {
    if (await check()) return;
    await delay(1000);
  }
  throw new Error(`timed out waiting for ${name}`);
}
async function http(url, expected) {
  const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
  const body = await r.text();
  assert.equal(r.status, expected, url);
  (report.http ??= []).push({ url, status: r.status });
  return { response: r, body };
}

try {
  report.main_before = snapshotMain();
  assert.equal(ids(project).length, 0, 'new project already exists');
  assert.equal(docker(['volume', 'ls', '-q', '--filter', `name=^${project}_gateway-postgres$`]), '', 'volume already exists');
  assert.equal(docker(['network', 'ls', '-q', '--filter', `label=com.docker.compose.project=${project}`]), '', 'network already exists');
  for (const port of [13000, 13001, 18080]) await freePort(port);
  const baseConfig = JSON.parse(docker([...base, 'config', '--format', 'json'], { recordOutput: false }));
  assert.equal(baseConfig.services.postgres.volumes[0].target, '/var/lib/postgresql');
  assert.equal(baseConfig.volumes['gateway-postgres'].name, `${project}_gateway-postgres-v18`);
  report.base_pg18_mount_valid = true;
  const config = JSON.parse(dc(['config', '--format', 'json'], { recordOutput: false }));
  assertStorageConfig(config, project);
  assert.deepEqual(config.services.web.ports.map(p => [p.host_ip, Number(p.published), p.target]).sort(),
    [['127.0.0.1', 13000, 3000], ['127.0.0.1', 13001, 3001], ['127.0.0.1', 18080, 8080]].sort());
  for (const name of ['api', 'api-secondary', 'worker', 'worker-secondary', 'migrate']) {
    const s = config.services[name];
    assert.equal(s.image, `${project}-api:local`);
    assert.equal(s.environment.UPSTREAM_MODE, 'harness');
    assert.equal(String(s.environment.BOOTSTRAP_ENABLED), 'false');
    assert.ok(!s.ports?.length);
    assert.ok(!('ingress' in s.networks));
  }
  assert.equal(config.services.web.image, `${project}-web:local`);
  assert.equal(config.services.harness.image, `${project}-harness:local`);
  assert.equal(config.networks.authority.internal, true);
  assert.equal(config.networks.edge.internal, true);
  console.log(`Building isolated project ${project}; output ${output}`);
  for (const name of ['api', 'harness', 'web']) dc(['build', name]);
  report.images = Object.fromEntries(['api', 'harness', 'web'].map(name => [name,
    docker(['image', 'inspect', `${project}-${name}:local`, '--format', '{{.Id}}'])]));
  resourcesCreated = true;
  dc(['up', '-d', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '60', 'postgres']);
  const beforeId = dc(['ps', '-q', 'postgres']);
  report.migrations_before = Number(sql("SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='migrations'"));
  assert.equal(report.migrations_before, 0);
  assert.deepEqual(ids(project).map(id => inspect(id).Config.Labels['com.docker.compose.service']), ['postgres']);
  dc(['run', '--rm', '--no-deps', 'migrate']);
  const migrations = sql('SELECT name FROM migrations ORDER BY id').split('\n');
  const expectedMigrations = readdirSync('apps/api/src/database/migrations').filter(f => f.endsWith('.ts')).length;
  assert.equal(migrations.length, expectedMigrations);
  report.migrations = migrations;
  report.application_containers_before_migration = 0;
  const dataDirectory = sql('SHOW data_directory');
  report.storage_before = assertRuntimeStorage(inspect(beforeId), project, dataDirectory);
  const marker = randomUUID();
  sql(`CREATE TABLE verification_marker (id uuid PRIMARY KEY); INSERT INTO verification_marker VALUES ('${marker}')`);
  console.log('Migrations applied; verifying named-volume persistence across database container recreation.');
  // Only this newly created database container may be replaced; the checked named volume is retained.
  assertRuntimeStorage(inspect(beforeId), project, dataDirectory);
  dc(['up', '-d', '--no-build', '--pull', 'never', '--no-deps', '--force-recreate', '--wait', '--wait-timeout', '60', 'postgres']);
  const afterId = dc(['ps', '-q', 'postgres']);
  assert.notEqual(afterId, beforeId);
  report.storage_after = assertRuntimeStorage(inspect(afterId), project, sql('SHOW data_directory'));
  assert.deepEqual(report.storage_after, report.storage_before);
  assert.equal(sql('SELECT id FROM verification_marker'), marker);
  assert.deepEqual(sql('SELECT name FROM migrations ORDER BY id').split('\n'), migrations);
  report.persistence = { old_container: beforeId, new_container: afterId, marker_retained: true, migrations_retained: true };
  dc(['up', '-d', '--no-build', '--pull', 'never', 'api', 'api-secondary', 'worker', 'worker-secondary', 'harness', 'web']);
  for (const port of [13000, 13001]) {
    await waitFor(async () => {
      try { return (await fetch(`http://127.0.0.1:${port}/api/v1/health/ready`, { signal: AbortSignal.timeout(1500) })).status === 200; }
      catch { return false; }
    }, `API on ${port}`);
    const live = await http(`http://127.0.0.1:${port}/api/v1/health/live`, 200);
    assert.equal(JSON.parse(live.body).instance_id, port === 13000 ? 'compose-api-1' : 'compose-api-2');
    const ready = await http(`http://127.0.0.1:${port}/api/v1/health/ready`, 200);
    assert.equal(JSON.parse(ready.body).database, 'connected');
  }
  const home = await http('http://127.0.0.1:18080/', 200);
  const asset = home.body.match(/src="(\/assets\/[^"?]+\.js)"/)?.[1];
  assert.ok(asset, 'built JS reference missing');
  await http(`http://127.0.0.1:18080${asset}`, 200);
  assert.equal(home.response.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(home.response.headers.get('content-security-policy')?.includes("default-src 'self'"));
  await http('http://127.0.0.1:18080/api/v1/auth/me', 401);
  const harness = JSON.parse(dc(['exec', '-T', 'api', 'node', '--input-type=module', '-e',
    "const r=await fetch('http://harness:4100/health/ready'); console.log(JSON.stringify({status:r.status,body:await r.json()}))"]));
  assert.equal(harness.status, 200); assert.equal(harness.body.status, 'ready'); report.harness = harness;
  await delay(12_000);
  report.recent_heartbeats = Number(sql("SELECT count(*) FROM node_heartbeats WHERE last_seen_at > now() - interval '15 seconds'"));
  assert.equal(report.recent_heartbeats, 4);
  report.workers = ['worker', 'worker-secondary'].map(name => {
    const c = inspect(dc(['ps', '-q', name]));
    assert.equal(c.State.Status, 'running'); assert.equal(c.RestartCount, 0);
    return { service: name, state: c.State.Status, restarts: c.RestartCount };
  });
  const logs = dc(['logs', '--no-color', 'worker', 'worker-secondary']);
  assert.doesNotMatch(logs, /automation_authority_unavailable|node_heartbeat_failed|automation_worker_restart_requested/);
  report.startup_without_schema_errors = true;
  report.checks_passed = true;
} catch (error) {
  report.error = redact(error.stack ?? error.message); process.exitCode = 1;
} finally {
  try {
    if (resourcesCreated) {
      for (const id of ids(project)) {
        const c = inspect(id);
        assert.equal(c.Config.Labels['com.docker.compose.project'], project);
        assert.ok(services.includes(c.Config.Labels['com.docker.compose.service']));
      }
      dc(['stop']);
      report.retained_containers = ids(project).map(id => {
        const c = inspect(id); assert.equal(c.State.Running, false);
        return { id: c.Id, name: c.Name, state: c.State.Status };
      });
      report.retained_volume = docker(['volume', 'inspect', `${project}_gateway-postgres`, '--format', '{{.Name}}']);
      for (const port of [13000, 13001, 18080]) await freePort(port);
      report.ports_released = true;
    }
    report.main_after = snapshotMain();
    assert.deepEqual(report.main_after, report.main_before, 'main stack changed during verification');
    report.main_unchanged = true;
    report.passed = report.checks_passed === true && !report.error;
  } catch (error) {
    report.cleanup_error = redact(error.stack ?? error.message); report.passed = false; process.exitCode = 1;
  }
  report.finished_at = new Date().toISOString();
  report.command_log_sha256 = createHash('sha256').update(readFileSync(rawPath)).digest('hex');
  writeFileSync(path.join(output, 'result.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ project, passed: report.passed, output, error: report.error, cleanup_error: report.cleanup_error }));
}
