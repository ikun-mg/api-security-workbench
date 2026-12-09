import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { withIsolatedPostgres } from './lib/isolated-postgres.mjs';
import { AuthService } from '../apps/api/dist/auth/auth.service.js';
import { ProjectsService } from '../apps/api/dist/projects/projects.service.js';
import * as e from '../apps/api/dist/access/access.entities.js';

await withIsolatedPostgres('owner-guard-', async db => {
  const repo = name => db.getRepository(e[name + 'Entity']);
  const auth = new AuthService(repo('User'), repo('UserSession'), repo('Membership'), db);
  const projects = new ProjectsService(...['Project', 'Membership', 'User', 'ProjectToken', 'UpstreamService',
    'UpstreamCredential', 'UpstreamProbe', 'PolicyVersion', 'AuditEvent'].map(repo), db, auth);
  const user = await repo('User').save({ id: randomUUID(), email: 'admin@example.invalid', passwordHash: 'NO_LOGIN', systemRole: 'SYSTEM_ADMIN' });
  const admin = { user, session: { reauthenticatedAt: new Date() } };
  const member = await repo('User').save({ id: randomUUID(), email: 'member@example.invalid', passwordHash: 'NO_LOGIN' });
  const { id } = await projects.createProject(admin, { name: 'Owner guard', slug: 'owner-guard', owner_user_id: user.id }, randomUUID());
  const remove = (actor, target) => projects.removeMember(actor, id, target, randomUUID());
  const assign = target => projects.addMember(admin, id, { user_id: target, role: 'AUDITOR' }, randomUUID());
  const forbidden = err => err.getStatus?.() === 403;
  await assert.rejects(assign(user.id), forbidden);
  await assert.rejects(remove(admin, user.id), forbidden);
  await assign(member.id);
  await assert.rejects(remove({ user, session: { reauthenticatedAt: null } }, member.id), forbidden);
  // Both serial orders preserve the new owner's membership.
  const results = await Promise.allSettled([projects.transferOwner(admin, id, { new_owner_user_id: member.id }, randomUUID()), remove(admin, member.id)]);
  assert.equal(results[0].status, 'fulfilled');
  if (results[1].status === 'rejected') assert.ok(forbidden(results[1].reason));
  const owners = await repo('Membership').findBy({ projectId: id, role: 'PROJECT_OWNER' });
  assert.deepEqual(owners.map(row => row.userId), [member.id]);
  assert.equal((await remove(admin, user.id)).removed, true);
  console.log('PostgreSQL owner guard: downgrade, removal, stale reauth and concurrent transfer verified');
});
