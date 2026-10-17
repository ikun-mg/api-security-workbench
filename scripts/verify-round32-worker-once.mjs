import assert from 'node:assert/strict';
import dataSource from '../apps/api/dist/database/data-source.js';
import { OnlineRuleWorker } from '../apps/api/dist/online-rules/online-rule-worker.js';
import { getEnvironment } from '../apps/api/dist/config/environment.js';

assert.equal(process.env.ROUND32_LOCAL_REGRESSION, '1');
assert.equal(process.env.APP_ROLE, 'worker');
assert.equal(process.env.ONLINE_RULE_MODE, 'observe');
assert.ok(['disabled', 'controlled-harness-auto-pause'].includes(getEnvironment().onlineRuleActionMode));
assert.equal(getEnvironment().onlineRuleHarnessProjectId, process.env.ONLINE_RULE_HARNESS_PROJECT_ID);
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5444');
assert.equal(database.pathname, '/gateway_round32');

process.stderr.write('round32_worker_stage=before_database_connect\n');
await dataSource.initialize();
process.stderr.write('round32_worker_stage=database_connected\n');
try {
  if (getEnvironment().onlineRuleActionMode === 'controlled-harness-auto-pause' && process.env.ROUND32_BARRIER_URL) {
    process.stderr.write('round32_worker_stage=waiting_at_concurrency_barrier\n');
    const barrier = await fetch(process.env.ROUND32_BARRIER_URL, { method: 'POST' });
    const barrierText = barrier.status === 204 ? '' : await barrier.text();
    assert.equal(barrier.status, 204, `both independent Worker processes must arrive before work begins (${barrierText})`);
    process.stderr.write('round32_worker_stage=barrier_released\n');
  }
  const processed = await new OnlineRuleWorker(dataSource).runOne();
  process.stderr.write('round32_worker_stage=run_one_finished\n');
  process.stdout.write(`${JSON.stringify({ processed })}\n`);
} finally {
  await dataSource.destroy();
}
