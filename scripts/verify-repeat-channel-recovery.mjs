import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { withIsolatedPostgres } from './lib/isolated-postgres.mjs';
import { AutomationService } from '../apps/api/dist/automation/automation.service.js';
import { GatewayService } from '../apps/api/dist/gateway/gateway.service.js';
import * as e from '../apps/api/dist/access/access.entities.js';

// The local HTTP fixture can lose a response body and temporarily fail its lookup and readiness endpoints.
let failing = false;
let posts = 0;
let lookups = 0;
const readiness = [];
const upstream = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/v1/responses') {
    req.resume();
    posts++;
    const id = `hresp_${randomUUID()}`;
    res.setHeader('x-harness-response-id', id);
    res.end(failing ? '{' : JSON.stringify({ id, status: 'completed', output_text: 'ok',
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }));
  } else if (req.method === 'GET' && req.url.startsWith('/v1/responses/hresp_')) {
    lookups++;
    res.writeHead(503).end();
  } else if (req.method === 'GET' && req.url === '/health/ready') {
    const status = failing ? 503 : 200;
    readiness.push(status);
    res.writeHead(status).end();
  } else {
    res.writeHead(404).end();
  }
});

async function verify(db) {
  const m = db.manager;
  const worker = new AutomationService(db);
  const gateway = new GatewayService(db.getRepository(e.GatewayRequestEntity), db.getRepository(e.AuditEventEntity), db, worker);
  const owner = await m.save(e.UserEntity, { id: randomUUID(), email: 'owner@example.invalid', passwordHash: 'NO_LOGIN', status: 'DISABLED' });
  const project = await m.save(e.ProjectEntity, { id: randomUUID(), slug: 'repeat-outage', name: 'repeat outage', createdBy: owner.id });
  const model = 'fixture';
  const token = await m.save(e.ProjectTokenEntity, { id: randomUUID(), projectId: project.id, name: 'fixture',
    tokenDigest: randomBytes(32), displayPrefix: 'fixture', displaySuffix: 'test', expiresAt: new Date(Date.now() + 600_000), createdBy: owner.id });
  await m.save(e.UpstreamServiceEntity, { id: randomUUID(), projectId: project.id, kind: 'OPENAI_RESPONSES',
    baseUrl: 'https://api.openai.com/v1', allowedModel: model, updatedBy: owner.id });
  await m.save(e.PolicyVersionEntity, { id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
    allowedModel: model, maxRequestsPerMinute: 100, maxConcurrency: 10, maxInputChars: 128, effectiveAt: new Date(), createdBy: owner.id });

  const call = () => gateway.create({ project, token }, randomUUID(), randomUUID(), { model, input: 'test', max_output_tokens: 8 });
  const channel = () => m.findOneByOrFail(e.ChannelStateEntity, { projectId: project.id });
  const tasks = type => m.findBy(e.AutomationTaskEntity, { projectId: project.id, type });
  async function nextTask() {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (await worker.runOne()) return;
      await delay(50);
    }
    assert.fail('no eligible automation task within 10 seconds');
  }
  async function expectBlocked() {
    const before = posts;
    await assert.rejects(call(), err => err.getStatus?.() === 503 && err.getResponse().code === 'CHANNEL_PAUSED');
    assert.equal(posts, before);
  }

  const cycles = [];
  const probeIds = new Set();
  for (let cycle = 1; cycle <= 2; cycle++) {
    const beforePosts = posts, beforeReads = lookups, beforeHealth = readiness.length;
    failing = true;
    assert.equal((await call()).httpStatus, 202);
    await nextTask();
    assert.equal((await channel()).status, 'ACTIVE');
    assert.equal((await channel()).consecutiveFailures, 1);
    await nextTask();
    const paused = await channel();
    assert.equal(paused.status, 'AUTO_PAUSED');
    assert.equal(paused.consecutiveFailures, 2);
    const probes = await tasks('PROBE_UPSTREAM');
    assert.equal(probes.length, cycle, `cycle ${cycle}: expected one new probe while preserving prior tasks`);
    const probe = probes.find(row => !probeIds.has(row.id));
    assert.equal(probe.status, 'PENDING');
    probeIds.add(probe.id);
    await expectBlocked();
    await nextTask(); // Final failed lookup while paused.
    assert.equal(lookups - beforeReads, 3);
    assert.equal((await tasks('PROBE_UPSTREAM')).length, cycle);
    await nextTask();
    assert.equal((await channel()).status, 'PROBING');
    assert.equal((await m.findOneByOrFail(e.AutomationTaskEntity, { id: probe.id })).status, 'RETRY_WAIT');
    await expectBlocked();
    failing = false;
    await nextTask();
    assert.equal((await channel()).status, 'RECOVERING');
    await expectBlocked();
    await nextTask();
    const active = await channel();
    assert.equal(active.status, 'ACTIVE');
    assert.equal(active.consecutiveFailures, 0);
    const finished = await m.findOneByOrFail(e.AutomationTaskEntity, { id: probe.id });
    const attempts = await m.find(e.AutomationAttemptEntity, { where: { taskId: probe.id }, order: { attemptNumber: 'ASC' } });
    assert.equal(finished.status, 'SUCCEEDED');
    assert.deepEqual(attempts.map(a => a.outcome), ['RETRY', 'SUCCEEDED']);
    const recoveries = await tasks('EVALUATE_RECOVERY');
    assert.equal(recoveries.length, cycle);
    const recovery = recoveries.find(row => row.operationKey === `recover:${project.id}:${probe.id}`);
    assert.equal(recovery.status, 'SUCCEEDED');
    assert.deepEqual(readiness.slice(beforeHealth), [503, 200, 200]);
    const normal = await call();
    assert.equal(normal.httpStatus, 200);
    const restored = await m.findOneByOrFail(e.GatewayRequestEntity, { requestId: normal.payload.request_id });
    const audit = await m.findOneByOrFail(e.AuditEventEntity, { projectId: project.id, resourceType: 'GATEWAY_REQUEST',
      resourceId: restored.id, action: 'GATEWAY_ADMITTED' });
    assert.notEqual(audit.requestId, restored.requestId);
    assert.equal(posts - beforePosts, 2);
    assert.equal(await worker.runOne(), false);
    cycles.push({ cycle, project: project.id, failuresAtPause: paused.consecutiveFailures, probeKey: probe.operationKey,
      probeAttempts: attempts.map(a => a.outcome), recoveryTask: recovery.id, readinessHttp: readiness.slice(beforeHealth),
      finalStatus: active.status, finalFailures: active.consecutiveFailures, restoredCallStatus: normal.httpStatus });
  }
  return { postgres: (await db.query('SHOW server_version'))[0].server_version, cycles };
}

upstream.listen(0, '127.0.0.1');
await once(upstream, 'listening');
try {
  Object.assign(process.env, { UPSTREAM_MODE: 'harness', HARNESS_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    ONLINE_RULE_MODE: 'disabled', ONLINE_RULE_ACTION_MODE: 'disabled', APP_INSTANCE_ID: 'repeat-recovery-test' });
  console.log(JSON.stringify(await withIsolatedPostgres('repeat-recovery-', verify), null, 2));
} finally {
  await new Promise(resolve => upstream.close(resolve));
}
