import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  AuditEventEntity, OnlineRuleActionEntity, type ChannelStatus,
} from '../access/access.entities.js';
import type { AuthContext } from '../auth/auth.context.js';
import { AuthService } from '../auth/auth.service.js';
import type { ResumeChannelDto } from './channel-control.dto.js';
import { getEnvironment } from '../config/environment.js';

const RULE_PAUSE_REASON = 'ONLINE_FIXED_RULE_CONFIRMED';

@Injectable()
export class ChannelControlService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource,
    private readonly auth: AuthService) {}

  async resume(context: AuthContext, projectId: string, input: ResumeChannelDto, requestId: string,
    source: 'fixed-rule' | 'openai-hold' = 'fixed-rule') {
    this.auth.requireRecentReauthentication(context);
    const reason = input.reason.trim();
    if (reason.length < 20) throw new ConflictException('A specific manual recovery reason is required');
    const openAiHold = source === 'openai-hold';
    const expectedStatus = openAiHold ? 'MANUAL_HOLD' : 'AUTO_PAUSED';
    const expectedReason = openAiHold ? 'AUTOMATION_ATTEMPT_FAILED' : RULE_PAUSE_REASON;
    const operationKey = `${openAiHold ? 'openai-hold-resume' : 'manual-resume'}:${projectId}:${requestId}`;
    const result = await this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [projectId]);
      const project = await manager.query<Array<{ id: string }>>(
        "SELECT id FROM projects WHERE id=$1 AND status='ACTIVE' FOR UPDATE", [projectId]);
      if (!project.length) return { kind: 'not-found' as const };
      const [actor] = await manager.query<Array<{ system_role: string }>>(
        "SELECT system_role FROM users WHERE id=$1 AND status='ACTIVE' FOR SHARE", [context.user.id]);
      if (actor?.system_role !== 'SYSTEM_ADMIN') {
        const member = openAiHold || !actor ? [] : await manager.query<Array<{ role: string }>>(
          'SELECT role FROM memberships WHERE project_id=$1 AND user_id=$2 FOR SHARE', [projectId, context.user.id]);
        if (member[0]?.role !== 'PROJECT_OWNER') {
          await manager.save(manager.create(AuditEventEntity, {
            id: randomUUID(), projectId, actorUserId: context.user.id, requestId,
            action: 'CHANNEL_MANUAL_RESUME', outcome: 'DENIED', resourceType: 'PROJECT_CHANNEL', resourceId: projectId,
            metadata: { source },
          }));
          return { kind: 'denied' as const };
        }
      }
      const prior = await manager.findOneBy(OnlineRuleActionEntity, { operationKey });
      if (prior) {
        const identical = prior.actorUserId === context.user.id && prior.reason === reason &&
          prior.evidenceReference === input.evidence_reference;
        return identical ? { kind: 'success' as const, row: prior, replay: true }
          : { kind: 'conflict' as const };
      }
      if (openAiHold && getEnvironment().upstreamMode !== 'openai') return { kind: 'invalid-state' as const };
      const channel = await manager.query<Array<{ id: string; status: ChannelStatus; last_reason: string | null }>>(
        'SELECT id,status,last_reason FROM channel_states WHERE project_id=$1 FOR UPDATE', [projectId]);
      if (channel[0]?.status !== expectedStatus || channel[0]?.last_reason !== expectedReason) {
        return { kind: 'invalid-state' as const };
      }
      const unsafeTasks = await manager.query<Array<{ id: string }>>(`SELECT id FROM automation_tasks
        WHERE project_id=$1 AND (type IN ('PROBE_UPSTREAM','EVALUATE_RECOVERY') OR ($2 AND type='RECONCILE_CALL'))
          AND status IN ('PENDING','RUNNING','RETRY_WAIT') LIMIT 1`, [projectId, openAiHold]);
      if (unsafeTasks.length) return { kind: 'conflict' as const };
      const updated = await manager.query<Array<{ id: string }>>(`UPDATE channel_states
        SET status='ACTIVE', consecutive_failures=0, probe_attempts=0,
          last_reason=$4, updated_at=clock_timestamp()
        WHERE project_id=$1 AND status=$2 AND last_reason=$3 RETURNING id`,
        [projectId, expectedStatus, expectedReason, openAiHold ? 'MANUAL_OPENAI_RESUME' : 'MANUAL_RULE_RESUME']);
      const updatedRows = Array.isArray(updated) && Array.isArray(updated[0]) ? updated[0] : updated;
      if (!Array.isArray(updatedRows) || updatedRows.length !== 1) return { kind: 'invalid-state' as const };
      const row = await manager.save(OnlineRuleActionEntity, manager.create(OnlineRuleActionEntity, {
        id: randomUUID(), operationKey, projectId, policyVersionId: null, actionType: 'MANUAL_RESUME', outcome: 'APPLIED',
        firstWindowId: null, secondWindowId: null, firstSourceHash: null, secondSourceHash: null,
        actorUserId: context.user.id, requestId, reason, evidenceReference: input.evidence_reference,
      }));
      await manager.save(manager.create(AuditEventEntity, {
        id: randomUUID(), projectId, actorUserId: context.user.id, requestId,
        action: 'CHANNEL_MANUAL_RESUME', outcome: 'SUCCESS', resourceType: 'PROJECT_CHANNEL', resourceId: projectId,
        metadata: { action_id: row.id, evidence_reference: input.evidence_reference, source, previous_status: expectedStatus },
      }));
      return { kind: 'success' as const, row, replay: false };
    });
    if (result.kind === 'not-found' || result.kind === 'denied') throw new NotFoundException('Resource not found');
    if (result.kind === 'invalid-state') throw new ConflictException('Channel is not awaiting this manual recovery');
    if (result.kind === 'conflict') throw new ConflictException('Automatic recovery work or conflicting action exists');
    return { action_id: result.row.id, project_id: projectId, status: 'ACTIVE', action_type: result.row.actionType,
      actor_user_id: result.row.actorUserId, evidence_reference: result.row.evidenceReference, replay: result.replay };
  }
}
