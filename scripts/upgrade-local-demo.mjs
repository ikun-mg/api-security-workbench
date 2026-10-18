// WF-08 one-shot operator tool. Requires the explicitly authorized R68 private directory.
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, existsSync, statSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const [phase, directory, consent] = process.argv.slice(2);
assert.ok(['prepare', 'build', 'backup', 'restore', 'cutover', 'verify', 'rollback'].includes(phase));
assert.equal(consent, '--authorized-wf08-r68');
const backup = path.resolve(directory ?? '');
assert.equal(path.dirname(backup).toLowerCase(), path.resolve('D:/api-security-backups').toLowerCase());
assert.match(path.basename(backup), /^r68-20261018-[a-f0-9]{8}$/);
assert.ok(lstatSync(backup).isDirectory() && !lstatSync(backup).isSymbolicLink());
const file = name => path.join(backup, name);
const load = name => JSON.parse(readFileSync(file(name), 'utf8'));
const save = (name, value) => writeFileSync(file(name), JSON.stringify(value, null, 2) + '\n');
const hash = p => createHash('sha256').update(readFileSync(p)).digest('hex');
const project = 'api-security-control';
const mainDb = `${project}-postgres-1`;
const restoreDb = `r68-restore-${path.basename(backup).slice(-8)}`;
const newVolume = `${project}_gateway-postgres-v18`;
const names = ['api', 'api-secondary', 'worker', 'worker-secondary', 'web', 'harness', 'postgres'];
const writers = ['web', 'api', 'api-secondary', 'worker', 'worker-secondary'].map(n => `${project}-${n}-1`);
let env = { ...process.env, COMPOSE_PARALLEL_LIMIT: '1', COMPOSE_BAKE: 'false' };
if (existsSync(file('runtime.json'))) env = { ...env, ...load('runtime.json') };
function docker(args, options = {}) {
  appendFileSync(file('operations.log'), `${new Date().toISOString()} ${JSON.stringify(args)}\n`);
  const r = spawnSync('docker', args, { cwd: root, env, encoding: 'utf8', windowsHide: true,
    timeout: 600_000, maxBuffer: 64 * 1024 * 1024, ...options });
  // This entire log is private: never copy it to Git or a public evidence report.
  if (!options.privateOutput) appendFileSync(file('operations.log'), `${r.stdout ?? ''}${r.stderr ?? ''}\nexit=${r.status}\n`);
  assert.ok(!r.error && r.status === 0, `Docker ${args[0]} failed; inspect private operations.log`);
  return r.stdout.trim();
}
const inspect = id => JSON.parse(docker(['inspect', id], { privateOutput: true }))[0];
const dc = args => docker(['compose', '-p', project, '-f', 'deploy/compose.yaml',
  '--profile', 'multi-instance', '--profile', 'multi-worker', '--profile', 'tools', ...args]);
const sql = (container, q) => docker(['exec', container, 'psql', '-U', 'gateway', '-d', 'gateway', '-At', '-v', 'ON_ERROR_STOP=1', '-c', q], { privateOutput: true });
const envMap = c => Object.fromEntries(c.Config.Env.map(s => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]));
const idQuote = s => '"' + s.replaceAll('"', '""') + '"';
function snapshot(container) {
  const tables = sql(container, "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename").split('\n');
  const result = {};
  for (const table of tables) {
    const [count, sha256] = sql(container, `SELECT count(*), encode(digest(coalesce(string_agg(row_to_json(t)::text, E'\\n' ORDER BY row_to_json(t)::text),''),'sha256'),'hex') FROM public.${idQuote(table)} t`).split('|');
    result[table] = { count: Number(count), sha256 };
  }
  const sequences = {};
  for (const seq of sql(container, "SELECT sequencename FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename").split('\n').filter(Boolean)) {
    sequences[seq] = sql(container, `SELECT last_value,is_called FROM public.${idQuote(seq)}`);
  }
  assert.equal(sql(container, "SELECT bool_and(verify_audit_chain(CASE WHEN scope_key='__global__' THEN NULL ELSE scope_key::uuid END)) FROM audit_chain_heads"), 't');
  return { tables: result, sequences, audit_valid: true };
}
function compare(before, after, excluded = []) {
  for (const [name, value] of Object.entries(before.tables)) if (!excluded.includes(name)) assert.deepEqual(after.tables[name], value, `Data changed: ${name}`);
  for (const [name, value] of Object.entries(before.sequences)) if (!excluded.includes('migrations') || name !== 'migrations_id_seq') assert.equal(after.sequences[name], value, `Sequence changed: ${name}`);
  assert.equal(after.audit_valid, true);
}
async function ready(container) {
  for (let i = 0; i < 60; i++) {
    const r = spawnSync('docker', ['exec', container, 'pg_isready', '-U', 'gateway', '-d', 'gateway'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    if (r.status === 0) return;
    await delay(1000);
  }
  throw Error('PostgreSQL readiness timed out');
}
function stage(expected, next) {
  const s = load('state.json'); assert.equal(s.phase, expected); s.phase = next; s.updated_at = new Date().toISOString(); save('state.json', s);
}
async function http(url, expected) {
  const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
  assert.equal(r.status, expected, url); return { response: r, body: await r.text() };
}

try {
  if (phase === 'prepare') {
    assert.ok(!existsSync(file('state.json')), 'Do not overwrite backup state');
    const containers = names.map(n => inspect(`${project}-${n}-1`));
    for (const c of containers) {
      assert.equal(c.Config.Labels['com.docker.compose.project'], project); assert.equal(c.State.Running, true);
    }
    const db = containers.find(c => c.Name === '/' + mainDb);
    assert.equal(sql(mainDb, 'SHOW data_directory'), '/var/lib/postgresql/18/docker');
    const originalVolume = db.Mounts.find(m => m.Destination === '/var/lib/postgresql')?.Name;
    assert.ok(originalVolume && originalVolume !== newVolume);
    const api = containers.find(c => c.Config.Labels['com.docker.compose.service'] === 'api');
    const actual = envMap(api);
    assert.equal(actual.UPSTREAM_MODE, 'harness');
    const runtime = Object.fromEntries(['JWT_SECRET', 'TOKEN_PEPPER', 'CREDENTIAL_MASTER_KEY'].map(k => [k, actual[k]]));
    for (const c of containers.filter(c => ['api', 'api-secondary', 'worker', 'worker-secondary'].includes(c.Config.Labels['com.docker.compose.service']))) {
      const values = envMap(c); assert.equal(values.UPSTREAM_MODE, 'harness');
      for (const k of Object.keys(runtime)) assert.equal(values[k], runtime[k]);
    }
    runtime.HARNESS_CONTROL_TOKEN = envMap(containers.find(c => c.Config.Labels['com.docker.compose.service'] === 'harness')).HARNESS_CONTROL_TOKEN;
    runtime.BOOTSTRAP_ENABLED = 'false'; runtime.BOOTSTRAP_TOKEN = '';
    assert.ok(Object.values(runtime).slice(0, 4).every(v => typeof v === 'string' && v.length > 0));
    save('runtime.json', runtime); env = { ...env, ...runtime };
    save('original-containers.json', containers);
    const rollback = { name: project, services: {}, volumes: {}, networks: {} };
    for (const c of containers) {
      const service = c.Config.Labels['com.docker.compose.service'];
      const s = { image: c.Image, container_name: c.Name.slice(1),
        environment: Object.fromEntries(Object.entries(envMap(c)).map(([k,v]) => [k,v.replaceAll('$','$$')])),
        command: c.Config.Cmd, entrypoint: c.Config.Entrypoint, networks: {}, volumes: [] };
      if (c.Config.WorkingDir) s.working_dir = c.Config.WorkingDir;
      if (c.Config.User) s.user = c.Config.User;
      for (const [network, data] of Object.entries(c.NetworkSettings.Networks)) {
        rollback.networks[network] = { name: network, external: true };
        s.networks[network] = { aliases: data.Aliases ?? [service] };
      }
      for (const mount of c.Mounts) {
        assert.equal(mount.Type, 'volume');
        rollback.volumes[mount.Name] = { name: mount.Name, external: true };
        s.volumes.push({ type: 'volume', source: mount.Name, target: mount.Destination, read_only: !mount.RW });
      }
      s.ports = Object.entries(c.HostConfig.PortBindings ?? {}).flatMap(([target, bindings]) => bindings.map(b => `${b.HostIp}:${b.HostPort}:${target}`));
      const restart = c.HostConfig.RestartPolicy;
      if (restart.Name && restart.Name !== 'no') s.restart = restart.Name + (restart.MaximumRetryCount ? ':' + restart.MaximumRetryCount : '');
      if (c.Config.Healthcheck) { const h = c.Config.Healthcheck; s.healthcheck = { test: h.Test, interval: `${h.Interval}ns`, timeout: `${h.Timeout}ns`, retries: h.Retries }; }
      rollback.services[service] = s;
      docker(['image', 'tag', c.Image, `api-security-r68-rollback-${service}:saved`]);
    }
    save('rollback.compose.json', rollback);
    const checked = JSON.parse(docker(['compose', '-f', file('rollback.compose.json'), 'config', '--format', 'json'], { privateOutput: true }));
    for (const c of containers) assert.deepEqual(checked.services[c.Config.Labels['com.docker.compose.service']].environment, envMap(c));
    docker(['image', 'save', '-o', file('old-images.tar'), ...new Set(containers.map(c => c.Image))]);
    save('state.json', { phase: 'prepared', original_volume: originalVolume, new_volume: newVolume, restore_container: restoreDb,
      source_commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim(), started_at: new Date().toISOString() });
  } else if (phase === 'build') {
    assert.equal(load('state.json').phase, 'prepared');
    for (const service of ['api', 'harness', 'web']) { console.log(`Building ${service}`); dc(['build', service]); }
    stage('prepared', 'built');
  } else if (phase === 'backup') {
    assert.equal(load('state.json').phase, 'built');
    for (const c of load('original-containers.json')) assert.equal(inspect(c.Name.slice(1)).Id, c.Id, 'Running baseline changed');
    assert.equal(sql(mainDb, "SELECT count(*) FROM automation_tasks WHERE status NOT IN ('SUCCEEDED','CANCELLED','MANUAL_REQUIRED')"), '0');
    docker(['stop', ...writers]);
    for (const name of writers) assert.equal(inspect(name).State.Running, false);
    save('frozen-data.json', snapshot(mainDb));
    save('source-cluster.json', { id: sql(mainDb, 'SELECT system_identifier FROM pg_control_system()') });
    docker(['exec', mainDb, 'pg_dump', '-U', 'gateway', '-d', 'gateway', '-Fc', '-f', '/tmp/r68-gateway.dump']);
    docker(['cp', `${mainDb}:/tmp/r68-gateway.dump`, file('gateway.dump')]);
    docker(['exec', mainDb, 'pg_dumpall', '-U', 'gateway', '--globals-only', '--no-role-passwords', '-f', '/tmp/r68-roles.sql']);
    docker(['cp', `${mainDb}:/tmp/r68-roles.sql`, file('roles.sql')]);
    assert.ok(statSync(file('gateway.dump')).size > 1024);
    const ids = sql(mainDb, "SELECT DISTINCT upstream_response_id FROM gateway_requests WHERE upstream_response_id LIKE 'hresp_%'").split('\n').filter(Boolean);
    const archived = JSON.parse(docker(['exec', `${project}-harness-1`, 'node', '--input-type=module', '-e',
      `const ids=${JSON.stringify(ids)};const result=[];for(const id of ids){const r=await fetch('http://127.0.0.1:4100/_control/records/'+id,{headers:{authorization:'Bearer '+process.env.HARNESS_CONTROL_TOKEN}});if(![200,404].includes(r.status))throw Error('archive refused');result.push({id,status:r.status,body:await r.json()});}console.log(JSON.stringify(result));`], { privateOutput: true }));
    save('harness-records.json', archived);
    save('backup-manifest.json', { dump_sha256: hash(file('gateway.dump')), dump_bytes: statSync(file('gateway.dump')).size,
      roles_sha256: hash(file('roles.sql')), harness_records: archived.length, harness_found: archived.filter(r => r.status === 200).length });
    stage('built', 'backed-up');
  } else if (phase === 'restore') {
    assert.equal(load('state.json').phase, 'backed-up');
    assert.equal(hash(file('gateway.dump')), load('backup-manifest.json').dump_sha256);
    assert.equal(docker(['volume', 'ls', '-q', '--filter', `name=^${newVolume}$`]), '', 'Target must be a new volume');
    assert.equal(docker(['ps', '-aq', '--filter', `name=^/${restoreDb}$`]), '', 'Restore container already exists');
    docker(['volume', 'create', '--label', `com.docker.compose.project=${project}`, '--label', 'com.docker.compose.volume=gateway-postgres', newVolume]);
    const dbEnv = envMap(load('original-containers.json').find(c => c.Name === '/' + mainDb));
    env.POSTGRES_PASSWORD = dbEnv.POSTGRES_PASSWORD;
    docker(['run', '-d', '--name', restoreDb, '--network', 'none', '-e', 'POSTGRES_USER=gateway', '-e', 'POSTGRES_DB=gateway', '-e', 'POSTGRES_PASSWORD',
      '--mount', `type=volume,src=${newVolume},dst=/var/lib/postgresql`, 'postgres:18.1-alpine']);
    await ready(restoreDb);
    assert.notEqual(sql(restoreDb, 'SELECT system_identifier FROM pg_control_system()'), load('source-cluster.json').id);
    docker(['cp', file('gateway.dump'), `${restoreDb}:/tmp/gateway.dump`]);
    docker(['exec', restoreDb, 'pg_restore', '-U', 'gateway', '-d', 'gateway', '--exit-on-error', '/tmp/gateway.dump']);
    const restored = snapshot(restoreDb); compare(load('frozen-data.json'), restored); save('restored-data.json', restored);
    const url = new URL(envMap(load('original-containers.json').find(c => c.Config.Labels['com.docker.compose.service'] === 'api')).DATABASE_URL);
    url.hostname = '127.0.0.1'; env.DATABASE_URL = url.href; env.DATABASE_SSL = 'false';
    docker(['run', '--rm', '--network', `container:${restoreDb}`, '-e', 'DATABASE_URL', '-e', 'DATABASE_SSL', 'api-security-control-api:latest',
      'node', 'node_modules/typeorm/cli.js', 'migration:run', '-d', 'apps/api/dist/database/data-source.js']);
    const migrated = snapshot(restoreDb); compare(restored, migrated, ['migrations']);
    assert.equal(migrated.tables.migrations.count, 15); save('migrated-data.json', migrated);
    docker(['stop', restoreDb]); stage('backed-up', 'restore-verified');
  } else if (phase === 'cutover') {
    assert.equal(load('state.json').phase, 'restore-verified');
    compare(load('frozen-data.json'), snapshot(mainDb));
    assert.equal(inspect(restoreDb).State.Running, false);
    const config = JSON.parse(dc(['config', '--format', 'json']));
    assert.equal(config.volumes['gateway-postgres'].name, newVolume);
    assert.equal(config.services.postgres.volumes[0].target, '/var/lib/postgresql');
    assert.equal(config.networks.edge.internal, true);
    for (const name of ['api', 'api-secondary', 'worker', 'worker-secondary']) {
      assert.equal(config.services[name].environment.UPSTREAM_MODE, 'harness');
      for (const key of ['JWT_SECRET', 'TOKEN_PEPPER', 'CREDENTIAL_MASTER_KEY']) assert.equal(config.services[name].environment[key], env[key]);
    }
    docker(['stop', mainDb, `${project}-harness-1`]);
    stage('restore-verified', 'switching');
    dc(['up', '-d', '--no-build', '--pull', 'never', '--no-deps', 'postgres']); await ready(mainDb);
    const current = inspect(mainDb);
    assert.equal(current.Mounts.length, 1); assert.equal(current.Mounts[0].Name, newVolume);
    compare(load('migrated-data.json'), snapshot(mainDb));
    dc(['up', '-d', '--no-build', '--pull', 'never', 'api', 'api-secondary', 'worker', 'worker-secondary', 'harness', 'web']);
    stage('switching', 'switched');
  } else if (phase === 'verify') {
    assert.equal(load('state.json').phase, 'switched');
    await delay(12_000);
    const after = snapshot(mainDb); compare(load('migrated-data.json'), after, ['node_heartbeats']);
    const checks = [];
    for (const port of [3000, 3001]) {
      const r = await http(`http://127.0.0.1:${port}/api/v1/health/ready`, 200); assert.equal(JSON.parse(r.body).database, 'connected');
      await http(`http://127.0.0.1:${port}/api/v1/projects/00000000-0000-4000-8000-000000000000/online-rule-windows`, 401);
      const denied = await fetch(`http://127.0.0.1:${port}/api/v1/experiments/fixed-rule-search`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000) });
      assert.equal(denied.status, 401); checks.push({ port, ready: 200, online_route: 401, search_route: 401 });
    }
    const web = await http('http://127.0.0.1:8080/', 200);
    assert.ok(web.response.headers.get('content-security-policy'));
    const asset = web.body.match(/src="(\/assets\/[^"?]+\.js)"/)?.[1]; assert.ok(asset);
    await http('http://127.0.0.1:8080' + asset, 200);
    assert.equal(Number(sql(mainDb, "SELECT count(*) FROM node_heartbeats WHERE last_seen_at > now() - interval '15 seconds'")), 4);
    const running = names.map(name => { const c = inspect(`${project}-${name}-1`); assert.equal(c.State.Running, true); assert.equal(c.RestartCount, 0);
      return { service: name, id: c.Id, image: c.Image, restarts: c.RestartCount, networks: Object.keys(c.NetworkSettings.Networks) }; });
    for (const name of [`${project}_authority`, `${project}_edge_v2`]) assert.equal(inspect(name).Internal, true);
    const result = { verified_at: new Date().toISOString(), passed: true, backup: load('backup-manifest.json'),
      old_volume_retained: docker(['volume', 'inspect', load('state.json').original_volume, '--format', '{{.Name}}']) === load('state.json').original_volume,
      new_volume: newVolume, data_directory: sql(mainDb, 'SHOW data_directory'), migrations: after.tables.migrations.count,
      old_tables_preserved: Object.keys(load('frozen-data.json').tables).filter(n => !['migrations', 'node_heartbeats'].includes(n)),
      audit_valid: after.audit_valid, heartbeats: 4, checks, running, real_upstream: false, physical_nodes: false, human_wf09: false };
    save('public-result.json', result); stage('switched', 'verified'); console.log(JSON.stringify(result));
  } else if (phase === 'rollback') {
    const s = load('state.json');
    assert.ok(['built', 'backed-up', 'restore-verified'].includes(s.phase), 'Post-cutover rollback needs explicit no-new-write verification; use private rollback Compose only after review');
    docker(['start', ...writers]);
    s.phase = 'rolled-back-before-cutover'; save('state.json', s);
  }
  console.log(JSON.stringify({ phase, state: load('state.json').phase, backup_directory: backup }));
} catch (error) {
  appendFileSync(file('operations.log'), `PHASE FAILURE ${phase}: ${error.stack}\n`);
  console.error(`Phase ${phase} failed. Preserved state and private operations.log; no automatic destructive retry.`);
  process.exitCode = 1;
}
