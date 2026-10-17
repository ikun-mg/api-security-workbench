import assert from 'node:assert/strict';
import dataSource from '../apps/api/dist/database/data-source.js';
import { OnlineRuleWorker } from '../apps/api/dist/online-rules/online-rule-worker.js';

assert.equal(process.env.ROUND28_LOCAL_REGRESSION, '1');
assert.equal(process.env.APP_ROLE, 'worker');
assert.equal(process.env.ONLINE_RULE_MODE, 'observe');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5441');
assert.equal(database.pathname, '/gateway_round28');

await dataSource.initialize();
try {
  const claimed = await new OnlineRuleWorker(dataSource).runOne();
  process.stdout.write(`${JSON.stringify({ claimed })}\n`);
} finally {
  await dataSource.destroy();
}
