// Local Compose, dual-API security regression. Never use with real credentials or production.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import dataSource from '/workspace/apps/api/dist/database/data-source.js';
import * as e from '/workspace/apps/api/dist/access/access.entities.js';
import { issueOpaqueToken, tokenDigest } from '/workspace/apps/api/dist/security/secrets.js';

assert.equal(process.env.ROUND07_LOCAL_REGRESSION, '1');
assert.equal(process.env.UPSTREAM_MODE, 'harness');
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'postgres');

const run = `security-${randomUUID()}`;
const model = 'gpt-4.1-mini-2025-04-14';
const ids = { owner: randomUUID(), targetA: randomUUID(), targetB: randomUUID(), admin: randomUUID(), project: randomUUID() };
const sessionTokens = new Map();
let projectToken;
await dataSource.initialize();
const m = dataSource.manager;

function session(userId) {
  const opaque = issueOpaqueToken('usr');
  sessionTokens.set(userId, opaque);
  return m.create(e.UserSessionEntity, { id: randomUUID(), userId, tokenDigest: tokenDigest(opaque, process.env.TOKEN_PEPPER),
    expiresAt: new Date(Date.now() + 600_000), revokedAt: null, reauthenticatedAt: new Date(), lastSeenAt: new Date() });
}
async function api(base, token, path, init = {}) {
  const response = await fetch(`${base}/api/v1${path}`, { ...init, signal: AbortSignal.timeout(10_000), headers: {
    authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}),
  }});
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
async function harnessClient(clientId) {
  const response = await fetch(`http://harness:4100/_control/clients/${clientId}`, { signal: AbortSignal.timeout(3_000),
    headers: { authorization: `Bearer ${process.env.HARNESS_CONTROL_TOKEN ?? 'local-compose-control-token'}` } });
  assert.equal(response.status, 200);
  return response.json();
}

try {
  await m.save(e.UserEntity, [
    m.create(e.UserEntity, { id: ids.owner, email: `${run}-owner@example.invalid`, passwordHash: 'NO_LOGIN_TEST_FIXTURE', status: 'ACTIVE', systemRole: 'NONE' }),
    m.create(e.UserEntity, { id: ids.targetA, email: `${run}-a@example.invalid`, passwordHash: 'NO_LOGIN_TEST_FIXTURE', status: 'ACTIVE', systemRole: 'NONE' }),
    m.create(e.UserEntity, { id: ids.targetB, email: `${run}-b@example.invalid`, passwordHash: 'NO_LOGIN_TEST_FIXTURE', status: 'ACTIVE', systemRole: 'NONE' }),
    m.create(e.UserEntity, { id: ids.admin, email: `${run}-admin@example.invalid`, passwordHash: 'NO_LOGIN_TEST_FIXTURE', status: 'ACTIVE', systemRole: 'SYSTEM_ADMIN', mfaConfirmedAt: new Date() }),
  ]);
  await m.save(e.UserSessionEntity, [session(ids.owner), session(ids.admin)]);
  await m.save(e.ProjectEntity, m.create(e.ProjectEntity, { id: ids.project, slug: run, name: run, status: 'ACTIVE', createdBy: ids.owner }));
  await m.save(e.MembershipEntity, [
    m.create(e.MembershipEntity, { id: randomUUID(), projectId: ids.project, userId: ids.owner, role: 'PROJECT_OWNER', createdBy: ids.owner }),
    m.create(e.MembershipEntity, { id: randomUUID(), projectId: ids.project, userId: ids.targetA, role: 'PROJECT_MEMBER', createdBy: ids.owner }),
    m.create(e.MembershipEntity, { id: randomUUID(), projectId: ids.project, userId: ids.targetB, role: 'PROJECT_MEMBER', createdBy: ids.owner }),
  ]);
  await m.save(e.UpstreamServiceEntity, m.create(e.UpstreamServiceEntity, { id: randomUUID(), projectId: ids.project, kind: 'OPENAI_RESPONSES', baseUrl: 'https://api.openai.com/v1', allowedModel: model, status: 'ACTIVE', updatedBy: ids.admin }));
  await m.save(e.PolicyVersionEntity, m.create(e.PolicyVersionEntity, { id: randomUUID(), projectId: ids.project, version: 1, allowedEndpoint: '/v1/responses', allowedModel: model, maxRequestsPerMinute: 100, maxConcurrency: 10, maxInputChars: 256, effectiveAt: new Date(), createdBy: ids.admin }));
  projectToken = issueOpaqueToken('prj');
  const tokenEntity = await m.save(e.ProjectTokenEntity, m.create(e.ProjectTokenEntity, { id: randomUUID(), projectId: ids.project, name: run, status: 'ACTIVE', tokenDigest: tokenDigest(projectToken, process.env.TOKEN_PEPPER), displayPrefix: projectToken.slice(0, 12), displaySuffix: projectToken.slice(-6), expiresAt: new Date(Date.now() + 600_000), revokedAt: null, createdBy: ids.owner }));

  const raceClient = `${run}-race`;
  const gatewayPromise = api('http://api:3000', projectToken, '/gateway/responses', { method: 'POST', headers: { 'idempotency-key': raceClient }, body: JSON.stringify({ model, input: 'linearizable revocation test', max_output_tokens: 32, client_request_id: raceClient }) });
  const revokePromise = api('http://api-secondary:3000', sessionTokens.get(ids.admin), `/projects/${ids.project}/tokens/${tokenEntity.id}/revoke`, { method: 'POST' });
  const [gateway, revoke] = await Promise.all([gatewayPromise, revokePromise]);
  assert.equal(revoke.status, 201);
  assert.ok([200, 202, 401, 502].includes(gateway.status), `unexpected gateway race status ${gateway.status}`);
  const raceRecords = await harnessClient(raceClient);
  assert.equal(raceRecords.length, gateway.status === 401 ? 0 : 1);
  const afterClient = `${run}-after-revoke`;
  const after = await api('http://api:3000', projectToken, '/gateway/responses', { method: 'POST', headers: { 'idempotency-key': afterClient }, body: JSON.stringify({ model, input: 'must not be sent', max_output_tokens: 32, client_request_id: afterClient }) });
  assert.equal(after.status, 401);
  assert.equal((await harnessClient(afterClient)).length, 0);

  const transfers = await Promise.all([
    api('http://api:3000', sessionTokens.get(ids.owner), `/projects/${ids.project}/owner-transfer`, { method: 'POST', body: JSON.stringify({ new_owner_user_id: ids.targetA }) }),
    api('http://api-secondary:3000', sessionTokens.get(ids.owner), `/projects/${ids.project}/owner-transfer`, { method: 'POST', body: JSON.stringify({ new_owner_user_id: ids.targetB }) }),
  ]);
  assert.deepEqual(transfers.map(result => result.status).sort((a, b) => a - b), [201, 404]);
  assert.equal(await m.countBy(e.MembershipEntity, { projectId: ids.project, role: 'PROJECT_OWNER' }), 1);

  const logout = await api('http://api-secondary:3000', sessionTokens.get(ids.owner), '/auth/logout', { method: 'POST' });
  assert.equal(logout.status, 201); assert.equal(logout.body.revoked, true);
  assert.equal((await api('http://api:3000', sessionTokens.get(ids.owner), '/projects')).status, 401);

  console.log(JSON.stringify({ concurrent_revoke_linearized: true, post_revoke_zero_upstream_send: true,
    concurrent_owner_transfer_single_winner: true, cross_instance_logout_revoked: true,
    race_gateway_status: gateway.status, race_upstream_records: raceRecords.length, passed: true }));
} finally {
  const userIds = [ids.owner, ids.targetA, ids.targetB, ids.admin];
  await m.createQueryBuilder().update(e.UserSessionEntity).set({ revokedAt: new Date() }).where('user_id IN (:...userIds)', { userIds }).execute();
  await m.update(e.ProjectTokenEntity, { projectId: ids.project }, { status: 'DISABLED', revokedAt: new Date() });
  await m.update(e.ProjectEntity, { id: ids.project }, { status: 'DISABLED' });
  await m.createQueryBuilder().update(e.UserEntity).set({ status: 'DISABLED' }).where('id IN (:...userIds)', { userIds }).execute();
  const activeSessions = await m.createQueryBuilder(e.UserSessionEntity, 'session').where('session.user_id IN (:...userIds)', { userIds }).andWhere('session.revoked_at IS NULL').getCount();
  assert.equal(activeSessions, 0);
  await dataSource.destroy();
}
