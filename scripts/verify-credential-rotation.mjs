import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { IsNull } from 'typeorm';
import { withIsolatedPostgres } from './lib/isolated-postgres.mjs';
import { AuthService } from '../apps/api/dist/auth/auth.service.js';
import { ProjectsService } from '../apps/api/dist/projects/projects.service.js';
import * as e from '../apps/api/dist/access/access.entities.js';

await withIsolatedPostgres('credential-rotation-', async db => {
  const repo = name => db.getRepository(e[name + 'Entity']);
  const auth = new AuthService(repo('User'), repo('UserSession'), repo('Membership'), db);
  const projects = new ProjectsService(...['Project', 'Membership', 'User', 'ProjectToken', 'UpstreamService',
    'UpstreamCredential', 'UpstreamProbe', 'PolicyVersion', 'AuditEvent'].map(repo), db, auth);
  const user = await repo('User').save({ id: randomUUID(), email: 'admin@example.invalid', passwordHash: 'NO_LOGIN', systemRole: 'SYSTEM_ADMIN' });
  const admin = { user, session: { reauthenticatedAt: new Date() } };
  const makeProject = slug => repo('Project').save({ id: randomUUID(), name: slug, slug, createdBy: user.id });
  const a = await makeProject('rotation-a'), b = await makeProject('rotation-b');
  const rotate = project => projects.upsertUpstream(admin, project.id, {
    kind: 'OPENAI_RESPONSES', base_url: 'https://api.openai.com/v1', allowed_model: 'fixture', api_key: randomUUID(),
  }, randomUUID());
  const active = project => repo('UpstreamCredential').findBy({ projectId: project.id, supersededAt: IsNull() });
  const first = await rotate(a);
  const [old] = await active(a);
  await rotate(a);
  const retired = await repo('UpstreamCredential').findOneByOrFail({ id: old.id });
  assert.ok(retired.supersededAt);
  assert.equal(await repo('UpstreamCredential').countBy({ id: old.id, supersededAt: IsNull() }), 0);
  await rotate(a);
  await Promise.all([rotate(a), rotate(a), rotate(b), rotate(b)]);
  assert.equal((await active(a)).length, 1);
  assert.equal((await active(b)).length, 1);
  assert.equal(await repo('UpstreamCredential').countBy({ projectId: a.id }), 5);
  assert.equal(+(await repo('UpstreamCredential').findOneByOrFail({ id: old.id })).supersededAt, +retired.supersededAt);
  assert.equal((await projects.getUpstream(admin, a.id)).credential_configured, true);
  await repo('UpstreamCredential').update({ projectId: a.id, supersededAt: IsNull() }, { supersededAt: new Date() });
  assert.equal((await projects.getUpstream(admin, a.id)).credential_configured, false);
  assert.equal((await projects.getUpstream(admin, b.id)).credential_configured, true);

  // Hold the project row on another connection. Rotation must wait and observe the committed disable.
  const lock = db.createQueryRunner();
  await lock.connect();
  await lock.startTransaction();
  try {
    const [{ pid }] = await lock.query('SELECT pg_backend_pid() AS pid');
    await lock.query("UPDATE projects SET status='DISABLED' WHERE id=$1", [a.id]);
    const pending = rotate(a).then(() => 201, error => error.getStatus?.());
    let waiting = false;
    const end = Date.now() + 1500;
    while (!waiting && Date.now() < end) {
      waiting = (await db.query('SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))) AS waiting', [pid]))[0].waiting;
      if (!waiting) await delay(10);
    }
    await lock.commitTransaction();
    assert.equal(await pending, 404);
    assert.equal(waiting, true);
    assert.equal(await repo('UpstreamCredential').countBy({ upstreamServiceId: first.id }), 5);
  } finally {
    if (lock.isTransactionActive) await lock.rollbackTransaction();
    await lock.release();
  }
  // Exercise both the historical nonunique schema and the DB invariant without the service lock.
  const baseline = db.migrations.findIndex(m => m.constructor.name === 'UniqueActiveCredential1761500000000');
  assert.ok(baseline >= 0);
  const upgrade = db.migrations.slice(baseline).map(m => m.name ?? m.constructor.name);
  for (const _ of upgrade) await db.undoLastMigration();
  const [current] = await active(b);
  const insertActive = () => repo('UpstreamCredential').insert({ ...current, id: randomUUID(), supersededAt: null });
  await insertActive();
  const duplicateKey = err => err.driverError?.code === '23505';
  await assert.rejects(db.runMigrations(), duplicateKey);
  assert.equal((await active(b)).length, 2);
  assert.ok((await db.query("SELECT to_regclass('idx_upstream_credentials_active') AS idx"))[0].idx);
  await rotate(b);
  assert.deepEqual((await db.runMigrations()).map(m => m.name), upgrade);
  await assert.rejects(insertActive(), duplicateKey);
  await repo('UpstreamCredential').update({ projectId: b.id, supersededAt: IsNull() }, { supersededAt: new Date() });
  const competing = await Promise.allSettled([insertActive(), insertActive()]);
  assert.equal(competing.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(competing.filter(r => r.status === 'rejected' && duplicateKey(r.reason)).length, 1);
  assert.equal((await active(b)).length, 1);
  console.log(JSON.stringify({ postgres: (await db.query('SHOW server_version'))[0].server_version,
    serialRotations: 3, concurrentRotationsPerProject: 2, oldCredentialInactive: true, inactiveHistoryPreserved: true,
    configurationFlagScoped: true, concurrentDisableHttpStatus: 404, migrationUpDownUp: true,
    ambiguousHistoryRejected: true, concurrentDirectInsertWinners: 1, duplicateSqlState: '23505' }));
});
