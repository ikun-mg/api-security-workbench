import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { withIsolatedPostgres } from './lib/isolated-postgres.mjs';
import { AutomationService } from '../apps/api/dist/automation/automation.service.js';
import * as e from '../apps/api/dist/access/access.entities.js';

const ready = Promise.withResolvers();
const upstream = createServer((req, res) => ready.resolve(res));
upstream.listen(0, '127.0.0.1');
await once(upstream, 'listening');
try {
  Object.assign(process.env, { UPSTREAM_MODE: 'harness', HARNESS_BASE_URL: `http://127.0.0.1:${upstream.address().port}`, ONLINE_RULE_MODE: 'disabled' });
  await withIsolatedPostgres('probe-pause-', async db => {
    const m = db.manager;
    const worker = new AutomationService(db);
    const owner = await m.save(e.UserEntity, { id: randomUUID(), email: 'owner@example.invalid', passwordHash: 'NO_LOGIN', status: 'DISABLED' });
    const project = await m.save(e.ProjectEntity, { id: randomUUID(), slug: 'repeat-outage', name: 'repeat outage', createdBy: owner.id });
    const projectId = project.id;
    await m.save(e.ChannelStateEntity, { id: randomUUID(), projectId, status: 'AUTO_PAUSED', consecutiveFailures: 2, probeAttempts: 0 });
    const probe = await m.save(e.AutomationTaskEntity, { id: randomUUID(), projectId, type: 'PROBE_UPSTREAM', status: 'PENDING',
      operationKey: randomUUID(), ruleId: 'AUT-006', payload: {}, attemptCount: 0, maxAttempts: 2,
      availableAt: new Date(), expiresAt: new Date(Date.now() + 60000) });
    const processing = worker.runOne();
    const response = await Promise.race([ready.promise, processing.then(() => { throw Error('probe did not reach readiness'); })]);
    await db.transaction(async manager => {
      const [{ pid }] = await manager.query('SELECT pg_backend_pid() AS pid');
      await manager.query("UPDATE channel_states SET status='AUTO_PAUSED',last_reason='ONLINE_FIXED_RULE_CONFIRMED' WHERE project_id=$1", [projectId]);
      response.writeHead(200).end();
      const deadline = Date.now() + 1500;
      while (!(await db.query('SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))) AS waiting', [pid]))[0].waiting) {
        assert.ok(Date.now() < deadline, 'probe did not reach channel row lock');
        await delay(10);
      }
    });
    assert.equal(await processing, true);
    const channel = await m.findOneByOrFail(e.ChannelStateEntity, { projectId });
    assert.equal(channel.status, 'AUTO_PAUSED');
    assert.equal(channel.lastReason, 'ONLINE_FIXED_RULE_CONFIRMED');
    assert.equal((await m.findOneByOrFail(e.AutomationTaskEntity, { id: probe.id })).status, 'MANUAL_REQUIRED');
    assert.equal(await m.countBy(e.AutomationTaskEntity, { projectId, type: 'EVALUATE_RECOVERY' }), 0);
    console.log('PostgreSQL probe: concurrent fixed-rule pause preserved after healthy response');
  });
} finally {
  await new Promise(resolve => upstream.close(resolve));
}
