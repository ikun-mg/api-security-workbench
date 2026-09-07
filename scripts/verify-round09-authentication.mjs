// Local Compose-only authentication and browser-edge security regression.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import dataSource from '/workspace/apps/api/dist/database/data-source.js';
import * as e from '/workspace/apps/api/dist/access/access.entities.js';
import { hashPassword, tokenDigest } from '/workspace/apps/api/dist/security/secrets.js';

assert.equal(process.env.ROUND09_LOCAL_REGRESSION, '1');
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'postgres');

const run = `auth-${randomUUID()}`;
const password = `Round09-${randomUUID()}-Strong!`;
const ids = { user: randomUUID(), race: randomUUID(), admin: randomUUID() };
const emails = {
  user: `${run}-user@example.invalid`, race: `${run}-race@example.invalid`,
  admin: `${run}-admin@example.invalid`, unknown: `${run}-unknown@example.invalid`,
};
await dataSource.initialize();
const m = dataSource.manager;

async function request(base, path, init = {}) {
  const response = await fetch(`${base}/api/v1${path}`, { ...init, signal: AbortSignal.timeout(15_000), headers: {
    'content-type': 'application/json', ...(init.headers ?? {}),
  }});
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
}
function login(base, email, suppliedPassword = password) {
  return request(base, '/auth/login', { method: 'POST', body: JSON.stringify({ email, password: suppliedPassword }) });
}
function decodeBase32(value) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '';
  for (const char of value.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  const bytes = []; for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
function totp(secret) {
  const step = Math.floor(Date.now() / 30_000); const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', decodeBase32(secret)).update(counter).digest(); const offset = digest[19] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

try {
  const passwordHash = await hashPassword(password);
  await m.save(e.UserEntity, [
    m.create(e.UserEntity, { id: ids.user, email: emails.user, passwordHash, status: 'ACTIVE', systemRole: 'NONE' }),
    m.create(e.UserEntity, { id: ids.race, email: emails.race, passwordHash, status: 'ACTIVE', systemRole: 'NONE' }),
    m.create(e.UserEntity, { id: ids.admin, email: emails.admin, passwordHash, status: 'ACTIVE', systemRole: 'SYSTEM_ADMIN' }),
  ]);

  for (let index = 0; index < 4; index += 1) {
    const failed = await login(index % 2 ? 'http://api-secondary:3000' : 'http://api:3000', emails.user, `${password}-wrong`);
    assert.equal(failed.status, 401);
  }
  const threshold = await login('http://api:3000', emails.user, `${password}-wrong`);
  assert.equal(threshold.status, 429); assert.equal(threshold.body.code, 'AUTHENTICATION_THROTTLED');
  assert.equal((await login('http://api-secondary:3000', emails.user)).status, 429);
  assert.equal(await m.countBy(e.UserSessionEntity, { userId: ids.user }), 0);
  const userDigest = tokenDigest(`login:${emails.user}`, process.env.TOKEN_PEPPER);
  const throttle = await m.findOneByOrFail(e.AuthenticationThrottleEntity, { subjectDigest: userDigest });
  assert.equal(throttle.failureCount, 5); assert.ok(throttle.blockedUntil > new Date());
  assert.equal(await m.countBy(e.AuditEventEntity, { actorUserId: ids.user, action: 'AUTH_LOGIN_THROTTLED' }), 1);

  throttle.blockedUntil = new Date(Date.now() - 1_000); await m.save(throttle);
  assert.equal((await login('http://api-secondary:3000', emails.user)).status, 201);
  assert.equal(await m.countBy(e.AuthenticationThrottleEntity, { subjectDigest: userDigest }), 0);

  const raceResults = await Promise.all(Array.from({ length: 10 }, (_, index) =>
    login(index % 2 ? 'http://api-secondary:3000' : 'http://api:3000', emails.race, `${password}-wrong`)));
  assert.equal(raceResults.filter(result => result.status === 401).length, 4);
  assert.equal(raceResults.filter(result => result.status === 429).length, 6);
  const raceThrottle = await m.findOneByOrFail(e.AuthenticationThrottleEntity, { subjectDigest: tokenDigest(`login:${emails.race}`, process.env.TOKEN_PEPPER) });
  assert.equal(raceThrottle.failureCount, 5);

  for (let index = 0; index < 5; index += 1) await login('http://api:3000', emails.unknown, `${password}-wrong`);
  assert.equal(await m.countBy(e.AuthenticationThrottleEntity, { subjectDigest: tokenDigest(`login:${emails.unknown}`, process.env.TOKEN_PEPPER) }), 1);
  assert.equal(await m.countBy(e.UserEntity, { email: emails.unknown }), 0);

  const adminLogin = await login('http://api:3000', emails.admin); assert.equal(adminLogin.status, 201);
  const authorization = `Bearer ${adminLogin.body.token}`;
  const denied = await request('http://api-secondary:3000', '/projects', { headers: { authorization } });
  assert.equal(denied.status, 403); assert.equal(denied.body.code, 'MFA_ENROLLMENT_REQUIRED');
  assert.equal((await request('http://api:3000', '/auth/me', { headers: { authorization } })).status, 200);
  const enrollment = await request('http://api-secondary:3000', '/auth/mfa/enroll', { method: 'POST', headers: { authorization } });
  assert.equal(enrollment.status, 201); assert.ok(enrollment.body.secret);
  const confirmation = await request('http://api:3000', '/auth/mfa/confirm', { method: 'POST', headers: { authorization }, body: JSON.stringify({ code: totp(enrollment.body.secret) }) });
  assert.equal(confirmation.status, 201);
  assert.equal((await request('http://api-secondary:3000', '/projects', { headers: { authorization } })).status, 200);

  const webResponse = await fetch('http://web:8080/', { signal: AbortSignal.timeout(5_000) });
  assert.equal(webResponse.status, 200);
  assert.match(webResponse.headers.get('content-security-policy') ?? '', /object-src 'none'/);
  assert.equal(webResponse.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(webResponse.headers.get('x-frame-options'), 'DENY');
  const cors = await fetch('http://api:3000/api/v1/auth/login', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
  assert.equal(cors.headers.get('access-control-allow-origin'), null);

  console.log(JSON.stringify({ cross_instance_throttle: true, concurrent_threshold_exact: true,
    no_session_while_blocked: true, opaque_unknown_subject: true, mandatory_admin_mfa: true,
    csp_and_security_headers: true, hostile_origin_not_allowed: true, passed: true }));
} finally {
  await m.createQueryBuilder().update(e.UserSessionEntity).set({ revokedAt: new Date() }).where('user_id IN (:...ids)', { ids: Object.values(ids) }).execute();
  await m.createQueryBuilder().update(e.UserEntity).set({ status: 'DISABLED' }).where('id IN (:...ids)', { ids: Object.values(ids) }).execute();
  await dataSource.destroy();
}
