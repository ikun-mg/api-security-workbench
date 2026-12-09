import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { withIsolatedPostgres } from './lib/isolated-postgres.mjs';
import * as e from '../apps/api/dist/access/access.entities.js';
import { issueOpaqueToken, tokenDigest } from '../apps/api/dist/security/secrets.js';

// Each child is a separate API or Worker. Only the local upstream fixture is reachable via fetch.
async function serve() {
  const upstream = new URL(process.env.HARNESS_BASE_URL);
  assert.equal(upstream.hostname, '127.0.0.1');
  assert.equal(process.env.UPSTREAM_MODE, 'harness');
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    assert.equal(new URL(url).origin, upstream.origin);
    return nativeFetch(url, options);
  };
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../apps/api/dist/app.module.js');
  const { configureApplication } = await import('../apps/api/dist/bootstrap.js');
  const app = await NestFactory.create(AppModule, { logger: false, bodyParser: false, abortOnError: false });
  configureApplication(app);
  await app.listen(0, '127.0.0.1');
  process.send(await app.getUrl());
}

async function until(label, read, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + label);
}

async function verify(db) {
  const receipts = [];
  let delayedReply;
  const fixture = createServer((req, res) => {
    req.resume();
    req.once('end', () => {
      const clientId = req.headers['x-client-request-id'];
      receipts.push({ method: req.method, path: req.url, clientId });
      const respond = () => res.end(JSON.stringify({ id: 'hresp_' + randomUUID(), status: 'completed',
        output_text: 'ok', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }));
      if (clientId === 'interrupted') return;
      if (clientId === 'late') delayedReply = respond;
      else respond();
    });
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  const children = [];
  async function start(role, id) {
    const child = fork(fileURLToPath(import.meta.url), ['serve'], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
      env: { ...process.env, NODE_ENV: 'test', APP_ROLE: role, APP_INSTANCE_ID: id, DATABASE_ENABLED: 'true',
        JWT_SECRET: randomBytes(32).toString('hex'), UPSTREAM_MODE: 'harness', BOOTSTRAP_ENABLED: 'false',
        ONLINE_RULE_MODE: 'disabled', ONLINE_RULE_ACTION_MODE: 'disabled', FIXED_RULE_SEARCH_ENABLED: 'false',
        HARNESS_BASE_URL: 'http://127.0.0.1:' + fixture.address().port },
    });
    children.push(child);
    const [url] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(30_000) }),
      once(child, 'exit').then(() => { throw new Error(id + ' exited before startup'); })]);
    return { child, url };
  }
  async function stop(child) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }
  try {
    const m = db.manager;
    const indexExists = async () => (await db.query("SELECT to_regclass('idx_gateway_sending_age') IS NOT NULL AS present"))[0].present;
    const indexPosition = db.migrations.findIndex(migration => migration.constructor.name === 'ExpiredSends1761400000000');
    assert.ok(indexPosition >= 0);
    const upgrade = db.migrations.slice(indexPosition).map(migration => migration.name ?? migration.constructor.name);
    assert.equal(await indexExists(), true);
    for (const name of upgrade.toReversed()) {
      assert.equal((await db.query('SELECT name FROM migrations ORDER BY id DESC LIMIT 1'))[0].name, name);
      await db.undoLastMigration();
    }
    assert.equal(await indexExists(), false);
    const owner = await m.save(e.UserEntity, { id: randomUUID(), email: 'test@example.invalid', passwordHash: 'NO_LOGIN', status: 'DISABLED' });
    const project = await m.save(e.ProjectEntity, { id: randomUUID(), slug: 'interrupted', name: 'interrupted', createdBy: owner.id });
    const token = issueOpaqueToken('prj');
    await m.save(e.ProjectTokenEntity, { id: randomUUID(), projectId: project.id, name: 'test', tokenDigest: tokenDigest(token, process.env.TOKEN_PEPPER),
      displayPrefix: 'fixture', displaySuffix: 'test', expiresAt: new Date(Date.now() + 600_000), createdBy: owner.id });
    const model = 'gpt-4.1-mini-2025-04-14';
    await m.save(e.UpstreamServiceEntity, { id: randomUUID(), projectId: project.id, kind: 'OPENAI_RESPONSES',
      baseUrl: 'https://api.openai.com/v1', allowedModel: model, updatedBy: owner.id });
    await m.save(e.PolicyVersionEntity, { id: randomUUID(), projectId: project.id, version: 1, allowedEndpoint: '/v1/responses',
      allowedModel: model, maxRequestsPerMinute: 100, maxConcurrency: 1, maxInputChars: 128, effectiveAt: new Date(), createdBy: owner.id });
    const [sender, survivor] = await Promise.all([start('api', 'sender'), start('api', 'survivor')]);
    async function send(api, key, input = 'test') {
      const response = await fetch(api.url + '/api/v1/gateway/responses', { method: 'POST', redirect: 'error',
        headers: { authorization: 'Bearer ' + token, 'idempotency-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({ model, input, client_request_id: key, max_output_tokens: 8 }), signal: AbortSignal.timeout(12_000) });
      return { http: response.status, body: await response.json() };
    }
    const record = key => m.findOneByOrFail(e.GatewayRequestEntity, { projectId: project.id, idempotencyKey: key });
    const inFlight = send(sender, 'interrupted').catch(() => null);
    await until('upstream acceptance of original POST', () => receipts.length === 1);
    const original = await record('interrupted');
    assert.equal(original.state, 'SENDING');
    await stop(sender.child);
    assert.equal(await inFlight, null);
    const blocked = await send(survivor, 'replacement');
    assert.equal(blocked.http, 429);
    assert.equal(blocked.body.code, 'CONCURRENCY_LIMITED');
    const pending = await send(survivor, 'interrupted');
    assert.equal(pending.body.status, 'sending');
    assert.equal(pending.body.request_id, original.requestId);
    // Upgrade with an actual stranded row already present in the previous schema.
    assert.deepEqual((await db.runMigrations()).map(migration => migration.name), upgrade);
    assert.equal(await indexExists(), true);
    await Promise.all([start('worker', 'worker-a'), start('worker', 'worker-b')]);
    // Observe the real database deadline without ageing the interrupted row or calling a reaper.
    const unknown = await until('worker recovery after real deadline', async () => {
      const row = await record('interrupted');
      return row.state === 'EXECUTION_UNKNOWN' && row;
    }, 45_000);
    const recoveryAgeMs = Number((await db.query(`SELECT extract(epoch FROM (updated_at-created_at))*1000 AS age
      FROM gateway_requests WHERE id=$1`, [original.id]))[0].age);
    assert.ok(recoveryAgeMs >= 30_000);
    assert.equal(unknown.errorCode, 'SENDING_DEADLINE_EXCEEDED');
    assert.equal(await m.countBy(e.GatewayRequestEntity, { projectId: project.id, state: 'SENDING' }), 0);
    const replay = await send(survivor, 'interrupted');
    assert.equal(replay.http, 202);
    assert.equal(replay.body.status, 'execution_unknown');
    assert.equal(replay.body.request_id, original.requestId);
    assert.equal(replay.body.replayed, true);
    assert.equal((await send(survivor, 'interrupted', 'different')).http, 409);
    const replacement = await send(survivor, 'replacement');
    assert.equal(replacement.http, 200);
    assert.equal(replacement.body.status, 'execution_confirmed');
    assert.notEqual(replacement.body.request_id, original.requestId);

    // Separate fixture: let the worker win while the original API still has a response to finalize.
    const lateStarted = performance.now();
    const lateCall = send(survivor, 'late');
    await until('delayed upstream request', () => delayedReply);
    await db.query("UPDATE gateway_requests SET created_at=now()-interval '1 minute' WHERE project_id=$1 AND idempotency_key='late'", [project.id]);
    await until('recovery before delayed response', async () => (await record('late')).state === 'EXECUTION_UNKNOWN');
    delayedReply();
    const late = await lateCall;
    assert.ok(performance.now() - lateStarted < 5_000, 'response must reach live sender before its upstream timeout');
    assert.equal(late.http, 202);
    assert.equal(late.body.status, 'execution_unknown');
    for (const key of ['interrupted', 'late']) {
      const row = await record(key);
      assert.equal(row.state, 'EXECUTION_UNKNOWN');
      assert.equal(row.outputText, null);
      const [task, ...duplicates] = await m.findBy(e.AutomationTaskEntity, { gatewayRequestId: row.id });
      assert.equal(duplicates.length, 0);
      assert.equal(task.status, 'MANUAL_REQUIRED');
      assert.equal(task.attemptCount, 0);
      assert.equal(await m.countBy(e.CallTransitionEntity, { gatewayRequestId: row.id, fromState: 'SENDING' }), 1);
      assert.equal(await m.countBy(e.IdempotencyRecordEntity, { gatewayRequestId: row.id }), 1);
    }
    assert.deepEqual(receipts, ['interrupted', 'replacement', 'late'].map(clientId => ({ method: 'POST', path: '/v1/responses', clientId })));
    console.log(JSON.stringify({ postgres: (await db.query('SHOW server_version'))[0].server_version, maxConcurrency: 1,
      workerProcesses: 2, originalBefore: original.state, projectBlockedHttp: blocked.http,
      originalAfter: unknown.state, recoveryAgeMs, migrationReappliedWithStrandedRow: true,
      originalReplayHttp: replay.http, newRequestHttp: replacement.http, lateFinalizerState: late.body.status,
      upstreamReceipts: receipts, realUpstream: false }, null, 2));
  } finally {
    await Promise.all(children.map(stop));
    fixture.closeAllConnections();
    await new Promise(resolve => fixture.close(resolve));
  }
}

if (process.argv[2] === 'serve') await serve();
else await withIsolatedPostgres('interrupted-send-', verify);
