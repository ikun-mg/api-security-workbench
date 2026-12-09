import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { withIsolatedPostgres } from './lib/isolated-postgres.mjs';

await withIsolatedPostgres('session-writeback-', async db => {
  const { AuthService } = await import('../apps/api/dist/auth/auth.service.js');
  const { UserEntity, UserSessionEntity, MembershipEntity } = await import('../apps/api/dist/access/access.entities.js');
  const { encryptValue, hashPassword, tokenDigest } = await import('../apps/api/dist/security/secrets.js');
  const { issueTotpSecret, totpAt } = await import('../apps/api/dist/security/totp.js');
  const users = db.getRepository(UserEntity), sessions = db.getRepository(UserSessionEntity);
  const auth = new AuthService(users, sessions, db.getRepository(MembershipEntity), db);
  const secret = issueTotpSecret(), pass = randomUUID();
  const encrypted = encryptValue(secret, process.env.CREDENTIAL_MASTER_KEY);
  const user = await users.save({ id: randomUUID(), email: 'member@example.invalid', status: 'ACTIVE', systemRole: 'NONE',
    passwordHash: await hashPassword(pass), mfaConfirmedAt: new Date(), mfaCiphertext: encrypted.ciphertext,
    mfaNonce: encrypted.nonce, mfaAuthTag: encrypted.authTag });
  const token = randomUUID();
  const issue = async (value, owner = user) => sessions.save({ id: randomUUID(), userId: owner.id,
    tokenDigest: tokenDigest(value, process.env.TOKEN_PEPPER), expiresAt: new Date(Date.now() + 600_000), lastSeenAt: new Date() });
  const original = await issue(token);
  const context = await auth.authenticate(token);
  const reauth = ctx => auth.reauthenticate(ctx, { password: pass, otp: totpAt(secret, Date.now()) });
  const unauthorized = error => error.getStatus?.() === 401;
  const lock = db.createQueryRunner();
  await lock.connect();
  await lock.startTransaction();
  try {
    const [{ pid }] = await lock.query('SELECT pg_backend_pid() AS pid');
    await lock.query('UPDATE user_sessions SET revoked_at=clock_timestamp() WHERE id=$1', [original.id]);
    const pending = assert.rejects(auth.authenticate(token), unauthorized);
    // Observe the guarded write waiting on this transaction before allowing commit.
    const deadline = Date.now() + 1500;
    let waiting = false;
    while (!waiting && Date.now() < deadline) {
      const [row] = await db.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE $1::int = ANY(pg_blocking_pids(pid)) AND wait_event_type = 'Lock') AS waiting`, [pid]);
      waiting = row.waiting;
      if (!waiting) await delay(10);
    }
    await lock.commitTransaction();
    await pending;
    assert.ok(waiting, 'guarded session update did not reach the database barrier');
  } finally {
    if (lock.isTransactionActive) await lock.rollbackTransaction();
    await lock.release();
  }
  const revoked = await sessions.findOneByOrFail({ id: original.id });
  assert.ok(revoked.revokedAt);
  assert.equal(+revoked.lastSeenAt, +context.session.lastSeenAt);
  await assert.rejects(reauth(context), unauthorized);
  const after = await sessions.findOneByOrFail({ id: original.id });
  assert.equal(+after.revokedAt, +revoked.revokedAt);
  assert.equal(after.reauthenticatedAt, null);
  assert.equal((await users.findOneByOrFail({ id: user.id })).mfaLastStep, null);
  await assert.rejects(auth.authenticate(token), unauthorized);
  const other = randomUUID();
  await issue(other);
  const live = await auth.authenticate(other);
  await reauth(live);
  assert.ok((await sessions.findOneByOrFail({ id: live.session.id })).reauthenticatedAt);
  await auth.logout(live, randomUUID());
  await assert.rejects(auth.authenticate(other), unauthorized);
  const third = randomUUID();
  await issue(third);
  const administrator = await users.save({ id: randomUUID(), email: 'admin@example.invalid', passwordHash: user.passwordHash,
    status: 'ACTIVE', systemRole: 'SYSTEM_ADMIN' });
  const adminSession = await issue(randomUUID(), administrator);
  const admin = { user: administrator, session: { ...adminSession, reauthenticatedAt: new Date() } };
  await auth.updateUserStatus(admin, user.id, { status: 'DISABLED' }, randomUUID());
  await auth.updateUserStatus(admin, user.id, { status: 'ACTIVE' }, randomUUID());
  await assert.rejects(auth.authenticate(third), unauthorized);
  const expired = randomUUID(), oldSession = await issue(expired);
  await sessions.update(oldSession.id, { expiresAt: new Date(0) });
  await assert.rejects(auth.authenticate(expired), unauthorized);
  console.log(JSON.stringify({ postgres: (await db.query('SHOW server_version'))[0].server_version,
    waitingWriteRejected: true, revocationPreserved: true, failedReauthRolledBack: true,
    activeReauth: true, logoutRejected: true, disabledThenEnabledOldSessionRejected: true, expiredRejected: true }));
});
