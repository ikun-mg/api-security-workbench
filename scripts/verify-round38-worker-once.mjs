import assert from 'node:assert/strict';
import dataSource from '../apps/api/dist/database/data-source.js';
import { OnlineRuleWorker } from '../apps/api/dist/online-rules/online-rule-worker.js';
import { getEnvironment } from '../apps/api/dist/config/environment.js';

assert.equal(process.env.ROUND38_LOCAL_REGRESSION, '1');
assert.equal(process.env.APP_ROLE, 'worker');
assert.equal(process.env.ONLINE_RULE_MODE, 'observe');
const actionMode = getEnvironment().onlineRuleActionMode;
assert.ok(['disabled', 'controlled-harness-auto-pause'].includes(actionMode));
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5448');
assert.equal(database.pathname, '/gateway_round38');

if (actionMode === 'controlled-harness-auto-pause') {
  assert.equal(process.env.ONLINE_RULE_HARNESS_PROJECT_ID, getEnvironment().onlineRuleHarnessProjectId);
  const barrierUrl = new URL(process.env.ROUND38_BARRIER_URL ?? '');
  assert.equal(barrierUrl.hostname, '127.0.0.1');
  assert.equal(barrierUrl.port, '4129');
  assert.equal(barrierUrl.pathname, '/start');
  const barrier = await fetch(barrierUrl, { method: 'POST', signal: AbortSignal.timeout(18_000) });
  assert.equal(barrier.status, 204, 'both independent action Workers must rendezvous before scanning');
}

await dataSource.initialize();
try {
  const processed = await new OnlineRuleWorker(dataSource).runOne();
  process.stdout.write(`${JSON.stringify({ processed })}\n`);
} finally {
  await dataSource.destroy();
}
