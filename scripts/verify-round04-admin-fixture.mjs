// Local Compose-only administrative test fixture for the full Round 04 API regression.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import dataSource from '/workspace/apps/api/dist/database/data-source.js';
import { UserEntity, UserSessionEntity } from '/workspace/apps/api/dist/access/access.entities.js';
import { issueOpaqueToken, tokenDigest } from '/workspace/apps/api/dist/security/secrets.js';

assert.equal(process.env.ROUND04_LOCAL_REGRESSION, '1');
assert.equal(process.env.UPSTREAM_MODE, 'harness');
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'postgres');

const [mode, fixtureUserId] = process.argv.slice(2);
await dataSource.initialize();
try {
  if (mode === 'start') {
    const now = new Date();
    const user = dataSource.manager.create(UserEntity, {
      id: randomUUID(),
      email: `round04-local-${randomUUID()}@example.invalid`,
      passwordHash: 'NO_LOGIN_LOCAL_TEST_FIXTURE',
      status: 'ACTIVE',
      systemRole: 'SYSTEM_ADMIN',
      mfaCiphertext: null,
      mfaNonce: null,
      mfaAuthTag: null,
      mfaConfirmedAt: now,
      mfaLastStep: null,
    });
    const token = issueOpaqueToken('usr');
    const session = dataSource.manager.create(UserSessionEntity, {
      id: randomUUID(),
      userId: user.id,
      tokenDigest: tokenDigest(token, process.env.TOKEN_PEPPER),
      expiresAt: new Date(now.getTime() + 10 * 60_000),
      revokedAt: null,
      reauthenticatedAt: now,
      lastSeenAt: now,
    });
    await dataSource.transaction(async manager => {
      await manager.save(user);
      await manager.save(session);
    });
    process.stdout.write(JSON.stringify({ user_id: user.id, token }));
  } else if (mode === 'finish') {
    assert.match(fixtureUserId ?? '', /^[0-9a-f-]{36}$/i);
    await dataSource.transaction(async manager => {
      await manager.query(
        `UPDATE project_tokens SET status = 'DISABLED', revoked_at = COALESCE(revoked_at, now())
         WHERE project_id IN (SELECT id FROM projects WHERE created_by = $1)`,
        [fixtureUserId],
      );
      await manager.query(`UPDATE projects SET status = 'DISABLED' WHERE created_by = $1`, [fixtureUserId]);
      await manager.query(
        `UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE user_id = $1`,
        [fixtureUserId],
      );
      await manager.query(`UPDATE users SET status = 'DISABLED' WHERE id = $1`, [fixtureUserId]);
    });
    process.stdout.write(JSON.stringify({ fixture_disabled: true }));
  } else {
    throw new Error('Use start or finish.');
  }
} finally {
  await dataSource.destroy();
}
