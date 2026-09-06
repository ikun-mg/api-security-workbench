// Local Compose fixture runner. Run via verify-round04-quota.ps1, never against production.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import dataSource from '/workspace/apps/api/dist/database/data-source.js';
import * as entities from '/workspace/apps/api/dist/access/access.entities.js';
import { issueOpaqueToken, tokenDigest } from '/workspace/apps/api/dist/security/secrets.js';

assert.equal(process.env.ROUND04_LOCAL_REGRESSION, '1');
assert.equal(process.env.UPSTREAM_MODE, 'harness');
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'postgres');
assert.equal(process.env.HARNESS_BASE_URL, 'http://harness:4100');
const { UserEntity, ProjectEntity, ProjectTokenEntity, PolicyVersionEntity, UpstreamServiceEntity,
  GatewayRequestEntity, IdempotencyRecordEntity, AuditEventEntity } = entities;
const run = `quota-${randomUUID()}`;
const projects = [];
const results = [];
await dataSource.initialize();
const manager = dataSource.manager;
const owner = randomUUID();
const model = 'gpt-4.1-mini-2025-04-14';
const urls = ['http://api:3000/api/v1', 'http://api-secondary:3000/api/v1'];
async function control(path, body) {
  const response = await fetch(`http://harness:4100/_control/${path}`, {
    method: body ? 'PUT' : 'GET', signal: AbortSignal.timeout(5000),
    headers: { authorization: `Bearer ${process.env.HARNESS_CONTROL_TOKEN ?? 'local-compose-control-token'}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal(response.status, 200, 'Harness control');
  return response.json();
}
async function fixture(label, rate, concurrency) {
  const project = await manager.save(ProjectEntity, manager.create(ProjectEntity, {
    id: randomUUID(), slug: `${label}-${randomUUID()}`, name: run, createdBy: owner,
  }));
  projects.push(project.id);
  await manager.save(UpstreamServiceEntity, manager.create(UpstreamServiceEntity, {
    id: randomUUID(), projectId: project.id, kind: 'OPENAI_RESPONSES',
    baseUrl: 'https://api.openai.com/v1', allowedModel: model, updatedBy: owner,
  }));
  await manager.save(PolicyVersionEntity, manager.create(PolicyVersionEntity, {
    id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
    allowedModel: model, maxRequestsPerMinute: rate, maxConcurrency: concurrency,
    maxInputChars: 64, effectiveAt: new Date(), createdBy: owner,
  }));
  const token = issueOpaqueToken('prj');
  await manager.save(ProjectTokenEntity, manager.create(ProjectTokenEntity, {
    id: randomUUID(), projectId: project.id, name: run,
    tokenDigest: tokenDigest(token, process.env.TOKEN_PEPPER), displayPrefix: token.slice(0, 12),
    displaySuffix: token.slice(-6), expiresAt: new Date(Date.now() + 600000), createdBy: owner,
  }));
  return { project, token };
}
async function call(fixture, key, index) {
  const response = await fetch(`${urls[index % 2]}/gateway/responses`, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { authorization: `Bearer ${fixture.token}`, 'idempotency-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ model, input: 'local quota regression', max_output_tokens: 32, client_request_id: key }),
  });
  return { key, http: response.status, body: await response.json() };
}
async function check(label, rate, concurrency, slow) {
  const f = await fixture(label, rate, concurrency);
  const keys = Array.from({ length: 20 }, (_, i) => `${run}-${label}-${i}`);
  if (slow) await Promise.all(keys.map(key => control(`scenarios/${key}`, { scenario: 'timeout_after_execution' })));
  const responses = await Promise.all(keys.map((key, i) => call(f, key, i)));
  // This regression measures admission, not timeout classification. After the Harness began
  // flushing a trusted response-id header, the delayed body may be observed as either 202
  // (timer wins) or 200 (body wins under host scheduling); both represent the single admitted call.
  const accepted = responses.filter(r => slow ? [200, 202].includes(r.http) : r.http === 200);
  const rejected = responses.filter(r => r.http === 429 && r.body.code === (slow ? 'CONCURRENCY_LIMITED' : 'RATE_LIMITED'));
  const unexpected = responses.filter(r => !accepted.includes(r) && !rejected.includes(r))
    .map(r => ({ http: r.http, code: r.body.code, status: r.body.status }));
  const counts = {
    requests: await manager.countBy(GatewayRequestEntity, { projectId: f.project.id }),
    bindings: await manager.countBy(IdempotencyRecordEntity, { projectId: f.project.id }),
    denied: await manager.countBy(AuditEventEntity, { projectId: f.project.id, outcome: 'DENIED' }),
    harness: (await Promise.all(keys.map(key => control(`clients/${key}`)))).flat().length,
  };
  const first = accepted[0];
  let replay = false;
  if (first) {
    const again = await call(f, first.key, 1);
    const records = await control(`clients/${first.key}`);
    replay = again.body.replayed === true && again.body.request_id === first.body.request_id && records.length === 1;
  }
  const passed = accepted.length === 1 && rejected.length === 19 &&
    counts.requests === 1 && counts.bindings === 1 && counts.denied === 19 && counts.harness === 1 && replay;
  const result = { label, project_id: f.project.id, accepted: accepted.length, rejected: rejected.length, unexpected,
    counts, replay_without_resend: replay, passed };
  results.push(result);
  console.log(JSON.stringify(result));
}
try {
  await manager.save(UserEntity, manager.create(UserEntity, {
    id: owner, email: `${run}@example.invalid`, passwordHash: 'NO_LOGIN_TEST_FIXTURE', status: 'DISABLED', systemRole: 'NONE',
  }));
  await check('concurrency', 100, 1, true);
  await check('rate', 1, 100, false);
  // A separate project retains its own quota even when the previous project has exhausted its allowance.
  const independent = await fixture('independent', 1, 1);
  const response = await call(independent, `${run}-independent`, 0);
  assert.equal(response.http, 200);
  assert.equal((await control(`clients/${run}-independent`)).length, 1);
  console.log(JSON.stringify({ run, separate_project_allowed: true, passed: results.every(r => r.passed) }));
  if (!results.every(r => r.passed)) process.exitCode = 1;
} finally {
  for (const projectId of projects) {
    await dataSource.transaction(async m => {
      await m.update(ProjectTokenEntity, { projectId }, { status: 'DISABLED', revokedAt: new Date() });
      await m.update(ProjectEntity, { id: projectId }, { status: 'DISABLED' });
    });
  }
  await dataSource.destroy();
}
