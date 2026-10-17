import assert from 'node:assert/strict';
import dataSource from '../apps/api/dist/database/data-source.js';
import { OnlineRuleWorker } from '../apps/api/dist/online-rules/online-rule-worker.js';
import { getEnvironment } from '../apps/api/dist/config/environment.js';

assert.equal(process.env.ROUND30_LOCAL_REGRESSION, '1');
assert.equal(process.env.APP_ROLE, 'worker');
assert.equal(process.env.ONLINE_RULE_MODE, 'observe');
assert.ok(['disabled', 'controlled-harness-auto-pause'].includes(getEnvironment().onlineRuleActionMode));
assert.equal(getEnvironment().onlineRuleHarnessProjectId, process.env.ONLINE_RULE_HARNESS_PROJECT_ID);
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5442');
assert.equal(database.pathname, '/gateway_round30');

await dataSource.initialize();
try {
  const processed = await new OnlineRuleWorker(dataSource).runOne();
  process.stdout.write(`${JSON.stringify({ processed })}\n`);
} finally {
  await dataSource.destroy();
}
