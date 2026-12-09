import { HttpException, HttpStatus, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import {
  AutomationActionEntity, AutomationAttemptEntity, AutomationTaskEntity,
  CallTransitionEntity, ChannelStateEntity, GatewayRequestEntity,
  ProjectEntity, UpstreamCredentialEntity, UpstreamServiceEntity,
} from '../access/access.entities.js';
import { getEnvironment } from '../config/environment.js';
import { assertGatewayTransition } from '../gateway/gateway.state.js';
import { retrieveOpenAITextResponse } from '../gateway/openai-responses.adapter.js';
import { decryptValue } from '../security/secrets.js';

const LEASE_MS = 2_000;
const RETRY_MS = 500;
const FAILURE_THRESHOLD = 2;
const FIXED_RULE_MANUAL_RECOVERY_REASON = 'ONLINE_FIXED_RULE_CONFIRMED';
const SENDING_SWEEP_INTERVAL_MS = 2_000;

@Injectable()
export class AutomationService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private busy = false;
  private authorityFailures = 0;
  private nextSendingSweep = 0;
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  onModuleInit(): void {
    if (getEnvironment().role !== 'worker') return;
    this.timer = setInterval(() => void this.tick(), 200);
    this.timer.unref();
    void this.tick();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  async assertChannelActive(manager: EntityManager, projectId: string): Promise<void> {
    const channel = await manager.findOneBy(ChannelStateEntity, { projectId });
    if (channel && channel.status !== 'ACTIVE') {
      throw new HttpException({ statusCode: 503, code: 'CHANNEL_PAUSED', message: 'Project channel is not active' }, HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  async scheduleUnknown(
    manager: EntityManager, request: GatewayRequestEntity, trustedResponseId: string | null,
    source?: { kind: 'OPENAI_RESPONSES'; credentialId: string },
  ): Promise<void> {
    const payload = trustedResponseId
      ? { upstream_response_id: trustedResponseId,
        ...(source ? { upstream_kind: source.kind, credential_id: source.credentialId } : { upstream_kind: 'HARNESS' }) }
      : { reason: 'TRUSTED_RESPONSE_ID_MISSING', upstream_kind: source?.kind ?? 'HARNESS' };
    await this.queueUnknown(manager, request, trustedResponseId, payload);
  }

  private async queueUnknown(manager: EntityManager, request: Pick<GatewayRequestEntity, 'projectId' | 'id'>,
    trustedResponseId: string | null, payload: Record<string, string | undefined>): Promise<void> {
    await manager.save(manager.create(AutomationTaskEntity, {
      id: randomUUID(), projectId: request.projectId, gatewayRequestId: request.id,
      type: 'RECONCILE_CALL', status: trustedResponseId ? 'PENDING' : 'MANUAL_REQUIRED',
      ruleId: trustedResponseId ? 'AUT-003' : 'AUT-007', operationKey: `reconcile:${request.id}`,
      payload,
      attemptCount: 0, maxAttempts: 3, availableAt: new Date(), expiresAt: new Date(Date.now() + 10 * 60_000), leaseOwner: null,
      leaseExpiresAt: null, currentAttemptId: null,
      lastErrorCode: trustedResponseId ? null : 'TRUSTED_RESPONSE_ID_MISSING',
    }));
  }

  async runOne(): Promise<boolean> {
    let recovered = 0;
    if (performance.now() >= this.nextSendingSweep) {
      this.nextSendingSweep = performance.now() + SENDING_SWEEP_INTERVAL_MS;
      recovered = await this.recoverExpiredSends();
    }
    const claimed = await this.claim();
    if (!claimed) return recovered > 0;
    try {
      if (claimed.task.type === 'RECONCILE_CALL') await this.reconcile(claimed.task, claimed.attemptId);
      else if (claimed.task.type === 'PROBE_UPSTREAM') await this.probe(claimed.task, claimed.attemptId);
      else await this.evaluateRecovery(claimed.task, claimed.attemptId);
    } catch (error) {
      const detail = error instanceof Error ? error.message.replace(/[^A-Za-z0-9_:-]/g, '_').slice(0, 64) : 'unknown';
      process.stderr.write(`${JSON.stringify({ level: 'error', event: 'automation_attempt_failed', task_type: claimed.task.type, detail })}\n`);
      await this.failAttempt(claimed.task.id, claimed.attemptId, 'AUTOMATION_ATTEMPT_FAILED');
    }
    return true;
  }

  private async recoverExpiredSends(): Promise<number> {
    return this.dataSource.transaction(async manager => {
      const rows = await manager.query<Array<{ id: string; projectId: string }>>(`
        WITH expired AS (
          SELECT id FROM gateway_requests
          WHERE state='SENDING' AND created_at <= statement_timestamp() - interval '30 seconds'
          ORDER BY created_at,id LIMIT 16 FOR UPDATE SKIP LOCKED
        ), recovered AS (
          UPDATE gateway_requests r SET state='EXECUTION_UNKNOWN', error_code='SENDING_DEADLINE_EXCEEDED',
            updated_at=clock_timestamp() FROM expired WHERE r.id=expired.id AND r.state='SENDING'
          RETURNING r.id,r.project_id
        ) SELECT id,project_id AS "projectId" FROM recovered`);
      for (const request of rows) {
        await manager.insert(CallTransitionEntity, {
          id: randomUUID(), gatewayRequestId: request.id, projectId: request.projectId,
          fromState: 'SENDING', toState: 'EXECUTION_UNKNOWN', operationId: `${request.id}:3:EXECUTION_UNKNOWN`,
          metadata: { error_code: 'SENDING_DEADLINE_EXCEEDED' },
        });
        // No response ID or credential binding was committed by the interrupted sender.
        await this.queueUnknown(manager, request, null, { reason: 'TRUSTED_RESPONSE_ID_MISSING', upstream_kind: 'UNRECORDED' });
      }
      return rows.length;
    });
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try { await this.runOne(); this.authorityFailures = 0; }
    catch (error) {
      this.authorityFailures += 1;
      process.stderr.write(`${JSON.stringify({ level: 'error', event: 'automation_authority_unavailable', worker_id: getEnvironment().instanceId, error: error instanceof Error ? error.name : 'unknown' })}\n`);
      if (this.authorityFailures >= 3) {
        process.stderr.write(`${JSON.stringify({ level: 'error', event: 'automation_worker_restart_requested', worker_id: getEnvironment().instanceId })}\n`);
        process.exit(1);
      }
    } finally { this.busy = false; }
  }

  private async claim(): Promise<{ task: AutomationTaskEntity; attemptId: string } | null> {
    const workerId = getEnvironment().instanceId;
    return this.dataSource.transaction(async (manager) => {
      await manager.createQueryBuilder().update(AutomationTaskEntity)
        .set({ status: 'MANUAL_REQUIRED', lastErrorCode: 'TASK_DEADLINE_EXCEEDED', leaseOwner: null, leaseExpiresAt: null })
        .where("status IN ('PENDING','RETRY_WAIT','RUNNING') AND expires_at <= now()")
        .execute();
      const rows = await manager.query(`SELECT id FROM automation_tasks
        WHERE expires_at > now() AND ((status = 'PENDING' AND available_at <= now())
           OR (status = 'RETRY_WAIT' AND available_at <= now())
           OR (status = 'RUNNING' AND lease_expires_at < now()))
        ORDER BY available_at, created_at FOR UPDATE SKIP LOCKED LIMIT 1`) as Array<{ id: string }>;
      if (!rows[0]) return null;
      const task = await manager.findOneByOrFail(AutomationTaskEntity, { id: rows[0].id });
      if (task.status === 'RUNNING' && task.currentAttemptId) {
        await manager.update(AutomationAttemptEntity, { id: task.currentAttemptId, outcome: 'RUNNING' }, {
          outcome: 'STALE', errorCode: 'LEASE_EXPIRED', finishedAt: new Date(),
        });
      }
      const attemptId = randomUUID();
      task.status = 'RUNNING'; task.leaseOwner = workerId; task.leaseExpiresAt = new Date(Date.now() + LEASE_MS);
      task.attemptCount += 1; task.currentAttemptId = attemptId; task.lastErrorCode = null;
      await manager.save(task);
      await manager.save(manager.create(AutomationAttemptEntity, {
        id: attemptId, taskId: task.id, attemptNumber: task.attemptCount, workerId,
        outcome: 'RUNNING', errorCode: null, finishedAt: null,
      }));
      return { task, attemptId };
    });
  }

  private async reconcile(task: AutomationTaskEntity, attemptId: string): Promise<void> {
    const responseId = task.payload.upstream_response_id;
    if (typeof responseId !== 'string') return this.manual(task.id, attemptId, 'TRUSTED_RESPONSE_ID_INVALID');
    const linked = await this.dataSource.transaction(async (manager) => manager.findOneBy(GatewayRequestEntity, {
      id: task.gatewayRequestId!, projectId: task.projectId,
      upstreamResponseId: responseId, state: 'EXECUTION_UNKNOWN',
    }));
    if (!linked) return this.manual(task.id, attemptId, 'CALL_LINK_MISMATCH');
    const source = task.payload.upstream_kind ?? 'HARNESS';
    let outputText: string;
    let usage: Record<string, number>;
    if (source === 'OPENAI_RESPONSES') {
      if (!/^resp_[A-Za-z0-9_-]{1,128}$/.test(responseId) ||
        typeof task.payload.credential_id !== 'string') {
        return this.manual(task.id, attemptId, 'TRUSTED_RESPONSE_ID_INVALID');
      }
      if (getEnvironment().upstreamMode !== 'openai' || !getEnvironment().upstreamWf08Ref) {
        return this.manual(task.id, attemptId, 'UPSTREAM_MODE_CHANGED');
      }
      const secret = await this.dataSource.transaction(async (manager) => {
        const project = await manager.findOneBy(ProjectEntity, { id: task.projectId, status: 'ACTIVE' });
        const service = await manager.findOneBy(UpstreamServiceEntity, {
          projectId: task.projectId, kind: 'OPENAI_RESPONSES', status: 'ACTIVE',
        });
        if (!project || !service || service.baseUrl !== 'https://api.openai.com/v1') return null;
        const credential = await manager.findOneBy(UpstreamCredentialEntity, {
          id: task.payload.credential_id as string,
          projectId: task.projectId, upstreamServiceId: service.id, supersededAt: IsNull(),
        });
        if (!credential) return null;
        try { return decryptValue(credential, getEnvironment().credentialMasterKey); }
        catch { return null; }
      });
      if (!secret) return this.manual(task.id, attemptId, 'UPSTREAM_CREDENTIAL_CHANGED');
      const outcome = await retrieveOpenAITextResponse(responseId, secret, fetch);
      if (outcome.kind !== 'confirmed') throw new Error('openai_reconcile_unconfirmed');
      outputText = outcome.outputText;
      usage = outcome.usage;
    } else if (source === 'HARNESS' && /^hresp_[0-9a-f-]+$/.test(responseId)) {
      if (getEnvironment().upstreamMode !== 'harness') return this.manual(task.id, attemptId, 'UPSTREAM_MODE_CHANGED');
      const base = getEnvironment().harnessBaseUrl;
      if (!base) return this.manual(task.id, attemptId, 'UPSTREAM_MODE_CHANGED');
      const response = await fetch(`${base.replace(/\/$/, '')}/v1/responses/${responseId}`, { redirect: 'error', signal: AbortSignal.timeout(1_500) });
      if (!response.ok) { await response.body?.cancel(); throw new Error(`reconcile_${response.status}`); }
      const parsed = await response.json() as Record<string, unknown>;
      if (parsed.id !== responseId || parsed.status !== 'completed' || typeof parsed.output_text !== 'string' || !parsed.usage) throw new Error('invalid_reconcile_response');
      outputText = parsed.output_text;
      usage = parsed.usage as Record<string, number>;
    } else {
      return this.manual(task.id, attemptId, 'TRUSTED_RESPONSE_ID_INVALID');
    }
    const committed = await this.dataSource.transaction(async (manager) => {
      const current = await this.owned(manager, task.id, attemptId);
      const request = await manager.findOneByOrFail(GatewayRequestEntity, { id: task.gatewayRequestId! });
      if (request.projectId !== task.projectId || request.upstreamResponseId !== responseId) {
        throw new Error('call_link_mismatch');
      }
      if (source === 'OPENAI_RESPONSES') {
        const stillCurrent = await manager.findOneBy(UpstreamCredentialEntity, {
          id: task.payload.credential_id as string, projectId: task.projectId, supersededAt: IsNull(),
        });
        if (!stillCurrent) return false;
      }
      await manager.createQueryBuilder().insert().into(AutomationActionEntity).values({ id: randomUUID(), operationKey: current.operationKey, taskId: current.id, actionType: 'CONFIRM_EXECUTION' }).orIgnore().execute();
      if (request.state === 'EXECUTION_UNKNOWN') {
        assertGatewayTransition(request.state, 'EXECUTION_CONFIRMED');
        request.state = 'EXECUTION_CONFIRMED'; request.upstreamResponseId = responseId;
        request.outputText = outputText; request.usage = usage; request.errorCode = null;
        await manager.save(request);
        await manager.save(manager.create(CallTransitionEntity, {
          id: randomUUID(), gatewayRequestId: request.id, projectId: request.projectId,
          fromState: 'EXECUTION_UNKNOWN', toState: 'EXECUTION_CONFIRMED', operationId: `automation:${current.operationKey}`,
          metadata: { task_id: current.id, worker_id: current.leaseOwner ?? 'unknown' },
        }));
      }
      await this.succeed(manager, current, attemptId);
      return true;
    });
    if (!committed) await this.manual(task.id, attemptId, 'UPSTREAM_CREDENTIAL_CHANGED');
  }

  private async probe(task: AutomationTaskEntity, attemptId: string): Promise<void> {
    if (getEnvironment().upstreamMode !== 'harness') return this.manual(task.id, attemptId, 'REAL_UPSTREAM_PROBE_NOT_AUTHORIZED');
    const base = getEnvironment().harnessBaseUrl;
    if (!base) throw new Error('harness_disabled');
    const shouldProbe = await this.dataSource.transaction(async (manager) => {
      const current = await this.owned(manager, task.id, attemptId);
      const channels = await manager.query<Array<{ id: string; status: string; last_reason: string | null }>>(
        'SELECT id,status,last_reason FROM channel_states WHERE project_id=$1 FOR UPDATE', [task.projectId]);
      const channel = channels[0];
      if (channel?.last_reason === FIXED_RULE_MANUAL_RECOVERY_REASON) {
        await this.markManual(manager, current, attemptId, 'MANUAL_RULE_RECOVERY_REQUIRED');
        return false;
      }
      if (!channel || !['AUTO_PAUSED', 'PROBING'].includes(channel.status)) {
        await this.succeed(manager, current, attemptId); return false;
      }
      const entity = await manager.findOneByOrFail(ChannelStateEntity, { projectId: task.projectId });
      entity.status = 'PROBING'; entity.probeAttempts += 1; await manager.save(entity);
      return true;
    });
    if (!shouldProbe) return;
    const response = await fetch(`${base.replace(/\/$/, '')}/health/ready`, { redirect: 'error', signal: AbortSignal.timeout(1_000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error('probe_failed'); }
    await response.body?.cancel();
    await this.dataSource.transaction(async (manager) => {
      const current = await this.owned(manager, task.id, attemptId);
      const channel = await manager.findOne(ChannelStateEntity, {
        where: { projectId: task.projectId }, lock: { mode: 'pessimistic_write' },
      });
      if (channel?.lastReason === FIXED_RULE_MANUAL_RECOVERY_REASON) {
        await this.markManual(manager, current, attemptId, 'MANUAL_RULE_RECOVERY_REQUIRED');
        return;
      }
      if (channel?.status !== 'PROBING') {
        await this.succeed(manager, current, attemptId);
        return;
      }
      channel.status = 'RECOVERING';
      channel.lastReason = 'PROBE_SUCCEEDED';
      await manager.save(channel);
      await manager.createQueryBuilder().insert().into(AutomationTaskEntity).values({
        id: randomUUID(), projectId: task.projectId, gatewayRequestId: null, type: 'EVALUATE_RECOVERY', status: 'PENDING', ruleId: 'AUT-006',
        operationKey: `recover:${task.projectId}:${current.id}`, payload: {}, attemptCount: 0, maxAttempts: 1,
        availableAt: new Date(Date.now() + 500), expiresAt: new Date(Date.now() + 2 * 60_000), leaseOwner: null, leaseExpiresAt: null, currentAttemptId: null, lastErrorCode: null,
      }).orIgnore().execute();
      await this.succeed(manager, current, attemptId);
    });
  }

  private async evaluateRecovery(task: AutomationTaskEntity, attemptId: string): Promise<void> {
    if (getEnvironment().upstreamMode !== 'harness') return this.manual(task.id, attemptId, 'REAL_UPSTREAM_PROBE_NOT_AUTHORIZED');
    const base = getEnvironment().harnessBaseUrl;
    if (!base) throw new Error('harness_disabled');
    const shouldEvaluate = await this.dataSource.transaction(async (manager) => {
      const current = await this.owned(manager, task.id, attemptId);
      const channels = await manager.query<Array<{ status: string; last_reason: string | null }>>(
        'SELECT status,last_reason FROM channel_states WHERE project_id=$1 FOR UPDATE', [task.projectId]);
      if (channels[0]?.last_reason === FIXED_RULE_MANUAL_RECOVERY_REASON) {
        await this.markManual(manager, current, attemptId, 'MANUAL_RULE_RECOVERY_REQUIRED');
        return false;
      }
      if (channels[0]?.status !== 'RECOVERING') {
        await this.succeed(manager, current, attemptId); return false;
      }
      return true;
    });
    if (!shouldEvaluate) return;
    const response = await fetch(`${base.replace(/\/$/, '')}/health/ready`, { redirect: 'error', signal: AbortSignal.timeout(1_000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error('recovery_confirmation_failed'); }
    await response.body?.cancel();
    await this.dataSource.transaction(async (manager) => {
      const current = await this.owned(manager, task.id, attemptId);
      const channelRows = await manager.query<Array<{ id: string; status: string; last_reason: string | null }>>(
        'SELECT id,status,last_reason FROM channel_states WHERE project_id=$1 FOR UPDATE', [task.projectId]);
      const channel = channelRows[0];
      if (channel?.last_reason === FIXED_RULE_MANUAL_RECOVERY_REASON) {
        await this.markManual(manager, current, attemptId, 'MANUAL_RULE_RECOVERY_REQUIRED');
        return;
      }
      if (channel?.status === 'RECOVERING') {
        const entity = await manager.findOneByOrFail(ChannelStateEntity, { projectId: task.projectId });
        entity.status = 'ACTIVE'; entity.consecutiveFailures = 0; entity.lastReason = 'CONTROLLED_RECOVERY'; await manager.save(entity);
      }
      await this.succeed(manager, current, attemptId);
    });
  }

  private async failAttempt(taskId: string, attemptId: string, code: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      let task: AutomationTaskEntity;
      try { task = await this.owned(manager, taskId, attemptId); } catch { return; }
      const attempt = await manager.findOneByOrFail(AutomationAttemptEntity, { id: attemptId });
      const exhausted = task.attemptCount >= task.maxAttempts;
      attempt.outcome = exhausted ? 'MANUAL_REQUIRED' : 'RETRY'; attempt.errorCode = code; attempt.finishedAt = new Date();
      task.status = exhausted ? 'MANUAL_REQUIRED' : 'RETRY_WAIT'; task.lastErrorCode = code;
      task.availableAt = new Date(Date.now() + RETRY_MS); task.leaseOwner = null; task.leaseExpiresAt = null;
      await manager.save([attempt, task]);
      if (task.type === 'RECONCILE_CALL') await this.recordChannelFailure(manager, task.projectId, code, attemptId);
    });
  }

  private async recordChannelFailure(manager: EntityManager, projectId: string, code: string, attemptId: string): Promise<void> {
    await manager.createQueryBuilder().insert().into(ChannelStateEntity).values({
      id: randomUUID(), projectId, status: 'ACTIVE', consecutiveFailures: 0, probeAttempts: 0, lastReason: null,
    }).orIgnore().execute();
    const locked = await manager.query<Array<{ id: string; last_reason: string | null }>>(
      'SELECT id,last_reason FROM channel_states WHERE project_id=$1 FOR UPDATE', [projectId]);
    if (locked[0]?.last_reason === FIXED_RULE_MANUAL_RECOVERY_REASON) return;
    let channel = await manager.findOneBy(ChannelStateEntity, { projectId });
    if (!channel) channel = manager.create(ChannelStateEntity, { id: randomUUID(), projectId, status: 'ACTIVE', consecutiveFailures: 0, probeAttempts: 0, lastReason: null });
    channel.consecutiveFailures += 1; channel.lastReason = code;
    if (channel.status === 'ACTIVE' && channel.consecutiveFailures >= FAILURE_THRESHOLD) {
      channel.status = getEnvironment().upstreamMode === 'openai' ? 'MANUAL_HOLD' : 'AUTO_PAUSED';
      if (channel.status === 'AUTO_PAUSED') await manager.createQueryBuilder().insert().into(AutomationTaskEntity).values({
        id: randomUUID(), projectId, gatewayRequestId: null, type: 'PROBE_UPSTREAM', status: 'PENDING', ruleId: 'AUT-005',
        operationKey: `probe:${projectId}:${attemptId}`, payload: {}, attemptCount: 0, maxAttempts: 3,
        availableAt: new Date(Date.now() + 2_000), expiresAt: new Date(Date.now() + 2 * 60_000), leaseOwner: null, leaseExpiresAt: null, currentAttemptId: null, lastErrorCode: null,
      }).execute();
    }
    await manager.save(channel);
  }

  private async manual(taskId: string, attemptId: string, code: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const task = await this.owned(manager, taskId, attemptId);
      await this.markManual(manager, task, attemptId, code);
    });
  }

  private async markManual(manager: EntityManager, task: AutomationTaskEntity, attemptId: string, code: string): Promise<void> {
    const attempt = await manager.findOneByOrFail(AutomationAttemptEntity, { id: attemptId });
    task.status = 'MANUAL_REQUIRED'; task.lastErrorCode = code; task.leaseOwner = null; task.leaseExpiresAt = null;
    attempt.outcome = 'MANUAL_REQUIRED'; attempt.errorCode = code; attempt.finishedAt = new Date();
    await manager.save([task, attempt]);
  }

  private async owned(manager: EntityManager, taskId: string, attemptId: string): Promise<AutomationTaskEntity> {
    const task = await manager.findOneByOrFail(AutomationTaskEntity, { id: taskId });
    if (task.status !== 'RUNNING' || task.currentAttemptId !== attemptId || task.leaseOwner !== getEnvironment().instanceId) throw new Error('stale_worker');
    return task;
  }
  private async succeed(manager: EntityManager, task: AutomationTaskEntity, attemptId: string): Promise<void> {
    const attempt = await manager.findOneByOrFail(AutomationAttemptEntity, { id: attemptId });
    attempt.outcome = 'SUCCEEDED'; attempt.finishedAt = new Date();
    task.status = 'SUCCEEDED'; task.leaseOwner = null; task.leaseExpiresAt = null; task.lastErrorCode = null;
    await manager.save([attempt, task]);
  }
}
