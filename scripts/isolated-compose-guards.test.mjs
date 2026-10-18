import assert from 'node:assert/strict';
import test from 'node:test';
import { assertStorageConfig, assertRuntimeStorage } from './isolated-compose-guards.mjs';

const project = 'codex-verify-test';
const config = () => ({ name: project, services: { postgres: { volumes: [
  { type: 'volume', source: 'gateway-postgres', target: '/var/lib/postgresql' },
] } }, volumes: { 'gateway-postgres': { name: `${project}_gateway-postgres` } } });
const runtime = () => ({ Config: { Labels: {
  'com.docker.compose.project': project, 'com.docker.compose.service': 'postgres',
} }, Mounts: [{ Type: 'volume', Name: `${project}_gateway-postgres`, Destination: '/var/lib/postgresql', RW: true }] });

test('declared PG18 mount and actual database path must agree', () => {
  assertStorageConfig(config(), project);
  assertRuntimeStorage(runtime(), project, '/var/lib/postgresql/18/docker');
});
test('old PG17-style target is rejected before a container can be started', () => {
  const c = config(); c.services.postgres.volumes[0].target += '/data';
  assert.throws(() => assertStorageConfig(c, project), /PG18 parent mount/);
});
test('main project and another project volume cannot be reused', () => {
  assert.throws(() => assertStorageConfig(config(), 'api-security-control'));
  const c = config(); c.volumes['gateway-postgres'].name = 'api-security-control_gateway-postgres';
  assert.throws(() => assertStorageConfig(c, project), /volume must belong/);
});
test('external volumes and host bind mounts are rejected', () => {
  const c = config(); c.volumes['gateway-postgres'].external = true;
  assert.throws(() => assertStorageConfig(c, project), /external volume/);
  const bind = config(); bind.services.postgres.volumes[0].type = 'bind';
  assert.throws(() => assertStorageConfig(bind, project));
});
test('anonymous PGDATA parent alongside legacy named mount cannot pass', () => {
  const c = runtime(); c.Mounts.push({ Type: 'volume', Name: 'anonymous', Destination: '/var/lib/postgresql/data' });
  assert.throws(() => assertRuntimeStorage(c, project, '/var/lib/postgresql/18/docker'), /extra or anonymous/);
});
test('actual SQL data directory must stay within the checked volume', () => {
  for (const p of ['/tmp/pgdata', '/var/lib/postgresql-other/18', '/var/lib/postgresql/../elsewhere']) {
    assert.throws(() => assertRuntimeStorage(runtime(), project, p), /inside the named volume/);
  }
});
