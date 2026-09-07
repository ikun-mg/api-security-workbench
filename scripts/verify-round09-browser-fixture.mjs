import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import dataSource from '/workspace/apps/api/dist/database/data-source.js';
import * as e from '/workspace/apps/api/dist/access/access.entities.js';
import { hashPassword } from '/workspace/apps/api/dist/security/secrets.js';

assert.equal(process.env.ROUND09_BROWSER_FIXTURE, '1');
const [mode, password, userId, projectId] = process.argv.slice(2);
await dataSource.initialize(); const m = dataSource.manager;
try {
  if (mode === 'start') {
    assert.ok(password?.length >= 20);
    const ids = { user: randomUUID(), project: randomUUID() }; const run = `browser-${randomUUID()}`;
    const email = `${run}@example.invalid`;
    await dataSource.transaction(async manager => {
      await manager.save(manager.create(e.UserEntity, { id: ids.user, email, passwordHash: await hashPassword(password), status: 'ACTIVE', systemRole: 'NONE' }));
      await manager.save(manager.create(e.ProjectEntity, { id: ids.project, slug: run, name: `浏览器验证-${run}`, status: 'ACTIVE', createdBy: ids.user }));
      await manager.save(manager.create(e.MembershipEntity, { id: randomUUID(), projectId: ids.project, userId: ids.user, role: 'PROJECT_OWNER', createdBy: ids.user }));
    });
    process.stdout.write(JSON.stringify({ user_id: ids.user, project_id: ids.project, email, project_name: `浏览器验证-${run}` }));
  } else if (mode === 'finish') {
    assert.match(userId ?? '', /^[0-9a-f-]{36}$/i); assert.match(projectId ?? '', /^[0-9a-f-]{36}$/i);
    await m.update(e.ProjectEntity, { id: projectId }, { status: 'DISABLED' });
    await m.update(e.UserEntity, { id: userId }, { status: 'DISABLED' });
    await m.createQueryBuilder().update(e.UserSessionEntity).set({ revokedAt: new Date() }).where('user_id = :userId', { userId }).execute();
    process.stdout.write(JSON.stringify({ fixture_disabled: true }));
  } else throw new Error('Use start or finish.');
} finally { await dataSource.destroy(); }
