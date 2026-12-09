import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { withIsolatedPostgres } from './lib/isolated-postgres.mjs';

await withIsolatedPostgres('mfa-throttle-', async db => {
  const { AuthService } = await import('../apps/api/dist/auth/auth.service.js');
  const { UserEntity, UserSessionEntity, MembershipEntity } = await import('../apps/api/dist/access/access.entities.js');
  const { encryptValue, hashPassword, tokenDigest } = await import('../apps/api/dist/security/secrets.js');
  const { issueTotpSecret, totpAt } = await import('../apps/api/dist/security/totp.js');
  const users = db.getRepository(UserEntity), sessions = db.getRepository(UserSessionEntity);
  const auth = new AuthService(users, sessions, db.getRepository(MembershipEntity), db);
  const secret = issueTotpSecret(), pass = randomUUID();
  const encrypted = encryptValue(secret, process.env.CREDENTIAL_MASTER_KEY);
  const user = await users.save({ id: randomUUID(), email: 'member@example.invalid', status: 'ACTIVE', systemRole: 'NONE',
    passwordHash: await hashPassword(pass), mfaConfirmedAt: null, mfaCiphertext: encrypted.ciphertext,
    mfaNonce: encrypted.nonce, mfaAuthTag: encrypted.authTag });
  const token = randomUUID();
  const issue = async (value, owner = user) => sessions.save({ id: randomUUID(), userId: owner.id,
    tokenDigest: tokenDigest(value, process.env.TOKEN_PEPPER), expiresAt: new Date(Date.now() + 600_000), lastSeenAt: new Date() });
  await issue(token);
  const ctx = await auth.authenticate(token);
  const other = new AuthService(users, sessions, db.getRepository(MembershipEntity), db);
  const limit = Number(process.env.LOGIN_FAILURE_LIMIT ?? 5);
  const status = async promise => promise.then(() => 200, error => error.getStatus?.());
  for (const action of ['MFA_CONFIRM', 'SESSION_REAUTH']) {
    const invoke = (service, code) => action === 'MFA_CONFIRM' ? service.confirmMfa(ctx, code) : service.reauthenticate(ctx, { password: pass, otp: code });
    const accepted = [-1, 0, 1].map(offset => totpAt(secret, Date.now() + offset * 30000));
    const incorrect = ['100001', '100002', '100003', '100004'].find(code => !accepted.includes(code));
    const statuses = await Promise.all(Array.from({ length: limit }, (_, i) => status(invoke(i % 2 ? auth : other, incorrect))));
    assert.equal(statuses.filter(code => code === 401).length, limit - 1);
    assert.equal(statuses.filter(code => code === 429).length, 1);
    assert.equal(await status(invoke(other, totpAt(secret, Date.now()))), 429);
    await db.query("UPDATE authentication_throttles SET blocked_until=clock_timestamp()-interval '1 second'");
    const code = totpAt(secret, Date.now() + (action === 'SESSION_REAUTH' ? 30000 : 0));
    const winners = await Promise.all([status(invoke(auth, code)), status(invoke(other, code))]);
    assert.deepEqual(winners.sort(), action === 'MFA_CONFIRM' ? [200, 409] : [200, 401]);
    const [audit] = await db.query("SELECT count(*) FILTER (WHERE outcome='SUCCESS')::int AS successes, count(*) FILTER (WHERE outcome='DENIED')::int AS denied FROM audit_events WHERE action=$1 AND actor_user_id=$2", [action, user.id]);
    assert.equal(audit.successes, 1);
    assert.ok(audit.denied >= limit);
  }
  console.log('PostgreSQL MFA: both limits, concurrent one-use steps, audit and lock expiry verified');
});
