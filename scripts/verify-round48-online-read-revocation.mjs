import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

assert.equal(process.env.ROUND48_LOCAL_REGRESSION, '1');
const databaseUrl = process.env.DATABASE_URL ?? '';
const database = new URL(databaseUrl);
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5458');
assert.equal(database.pathname, '/gateway_round48');

process.env.NODE_ENV = 'development';
process.env.APP_ROLE = 'api';
process.env.DATABASE_ENABLED = 'true';
process.env.DATABASE_SSL = 'false';
process.env.ONLINE_RULE_MODE = 'observe';
process.env.ONLINE_RULE_ACTION_MODE = 'disabled';
process.env.UPSTREAM_MODE = 'harness';
process.env.HARNESS_BASE_URL = 'http://127.0.0.1:4106';
process.env.BOOTSTRAP_ENABLED = 'false';
process.env.JWT_SECRET = randomBytes(40).toString('base64');
process.env.TOKEN_PEPPER = randomBytes(40).toString('base64');
process.env.CREDENTIAL_MASTER_KEY = randomBytes(32).toString('base64');

const { default: dataSource } = await import('../apps/api/dist/database/data-source.js');
const entities = await import('../apps/api/dist/access/access.entities.js');
const { ObservabilityService } = await import('../apps/api/dist/observability/observability.service.js');
const { OnlineRuleReadService } = await import('../apps/api/dist/online-rules/online-rule-read.service.js');
const { hashPassword } = await import('../apps/api/dist/security/secrets.js');

const runId = randomUUID();
const userId = randomUUID();
const projectId = randomUUID();
const policyVersionId = randomUUID();
const windowId = randomUUID();
const requestId = `round48-read-${runId}`;
let initialized = false;
let releaseRead = () => {};

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

try {
  await dataSource.initialize();
  initialized = true;
  await dataSource.runMigrations();
  const manager = dataSource.manager;
  const { UserEntity, ProjectEntity, MembershipEntity, PolicyVersionEntity, OnlineRuleWindowEntity,
    GatewayRequestEntity, CallTransitionEntity, AutomationTaskEntity, AutomationAttemptEntity,
    ChannelStateEntity, AuditEventEntity, NodeHeartbeatEntity, ManualDispositionEntity } = entities;
  await manager.save(UserEntity, manager.create(UserEntity, { id: userId,
    email: `round48-${runId}@example.invalid`, passwordHash: await hashPassword(randomBytes(32).toString('base64')),
    status: 'ACTIVE', systemRole: 'NONE' }));
  await manager.save(ProjectEntity, manager.create(ProjectEntity, { id: projectId,
    slug: `round48-${runId}`, name: 'Round48 revocation timing fixture', createdBy: userId }));
  await manager.save(MembershipEntity, manager.create(MembershipEntity, { id: randomUUID(), projectId,
    userId, role: 'AUDITOR', createdBy: userId }));
  await manager.save(PolicyVersionEntity, manager.create(PolicyVersionEntity, { id: policyVersionId,
    projectId, version: 1, allowedEndpoint: '/v1/responses', allowedModel: 'test-model',
    maxRequestsPerMinute: 20, maxConcurrency: 4, maxInputChars: 1000, effectiveAt: new Date(), createdBy: userId }));
  const windowStart = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  await manager.save(OnlineRuleWindowEntity, manager.create(OnlineRuleWindowEntity, { id: windowId, projectId,
    policyVersionId, windowStart, ruleVersion: 'online-observer-v0', status: 'OPEN',
    summary: { admitted_count: 1, fixed_rule: { version: 'fixed-online-v1', status: 'NO_MATCH' } },
    qualityCodes: [], sourceHash: null, assessedAt: null, lastVerifiedAt: null }));

  const observability = new ObservabilityService(
    dataSource.getRepository(ProjectEntity), dataSource.getRepository(MembershipEntity),
    dataSource.getRepository(GatewayRequestEntity), dataSource.getRepository(CallTransitionEntity),
    dataSource.getRepository(AutomationTaskEntity), dataSource.getRepository(AutomationAttemptEntity),
    dataSource.getRepository(ChannelStateEntity), dataSource.getRepository(AuditEventEntity),
    dataSource.getRepository(NodeHeartbeatEntity), dataSource.getRepository(ManualDispositionEntity));
  const authorizationCompleted = deferred();
  const readMayContinue = deferred();
  releaseRead = readMayContinue.resolve;
  const authorizeWithBarrier = {
    authorizeSecurityRead: async (...args) => {
      await observability.authorizeSecurityRead(...args);
      authorizationCompleted.resolve();
      await readMayContinue.promise;
    },
  };
  let readTransactions = 0;
  const observedDataSource = { transaction: (...args) => {
    readTransactions++;
    return dataSource.transaction(...args);
  } };
  const service = new OnlineRuleReadService(observedDataSource, authorizeWithBarrier);
  const context = { user: { id: userId, systemRole: 'NONE' }, session: {} };
  const inFlightRead = service.list(context, projectId, 20, requestId);
  await Promise.race([authorizationCompleted.promise, new Promise((_, reject) =>
    setTimeout(() => reject(new Error('authorization barrier timed out')), 10_000))]);

  const authorizationAt = (await manager.query('SELECT clock_timestamp() AS at'))[0].at;
  await manager.update(MembershipEntity, { projectId, userId }, { role: 'PROJECT_MEMBER' });
  const revocationAt = (await manager.query('SELECT clock_timestamp() AS at'))[0].at;
  readMayContinue.resolve();
  const firstResult = await inFlightRead;
  assert.equal(firstResult.items.length, 1);
  assert.equal(firstResult.items[0].id, windowId);
  assert.ok(new Date(firstResult.as_of).getTime() >= new Date(revocationAt).getTime(),
    'the read snapshot must begin after the committed membership downgrade');

  let subsequentReadStatus = 'UNEXPECTED_SUCCESS';
  try {
    await service.list(context, projectId, 20, `round48-after-${runId}`);
  } catch (error) {
    subsequentReadStatus = typeof error?.getStatus === 'function' ? String(error.getStatus()) : error?.name ?? 'ERROR';
  }
  assert.equal(subsequentReadStatus, '404');
  assert.equal(readTransactions, 1, 'the post-revocation denial must happen before another data-read transaction');
  const denial = await manager.findOneByOrFail(AuditEventEntity, { requestId: `round48-after-${runId}` });
  assert.equal(denial.outcome, 'DENIED');
  const [chain] = await manager.query('SELECT verify_audit_chain($1) AS valid', [projectId]);
  assert.equal(chain.valid, true);

  process.stdout.write(`${JSON.stringify({ evidence_id: 'EVD-48-001', run_id: runId,
    authorization_checked_at: authorizationAt, role_downgrade_committed_at: revocationAt,
    read_snapshot_as_of: firstResult.as_of, in_flight_read: 'RETURNED_AFTER_REVOCATION',
    returned_window_count: firstResult.items.length, subsequent_read: subsequentReadStatus,
    subsequent_read_data_transactions: readTransactions - 1, denial_audit_outcome: denial.outcome,
    audit_chain_valid: chain.valid, passed: true })}\n`);
} finally {
  releaseRead();
  if (initialized) await dataSource.destroy();
}
