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

const RULE_PAUSE_REASON = 'ONLINE_FIXED_RULE_CONFIRMED';

@Injectable()
export class ChannelControlService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource,
    private readonly auth: AuthService) {}

  async resume(context: AuthContext, projectId: string, input: ResumeChannelDto, requestId: string) {
    this.auth.requireRecentReauthentication(context);
    const reason = input.reason.trim();
    if (reason.length < 20) throw new ConflictException('A specific manual recovery reason is required');
    const operationKey = `manual-resume:${projectId}:${requestId}`;
    const result = await this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [projectId]);
      const prior = await manager.findOneBy(OnlineRuleActionEntity, { operationKey });
      if (prior) {
        const identical = prior.actorUserId === context.user.id && prior.reason === reason &&
          prior.evidenceReference === input.evidence_reference;
        return identical ? { kind: 'success' as const, row: prior, replay: true }
          : { kind: 'conflict' as const };
      }
      const project = await manager.query<Array<{ id: string }>>(
        "SELECT id FROM projects WHERE id=$1 AND status='ACTIVE' FOR UPDATE", [projectId]);
      if (!project.length) return { kind: 'not-found' as const };
      if (context.user.systemRole !== 'SYSTEM_ADMIN') {
        const member = await manager.query<Array<{ role: string }>>(
          'SELECT role FROM memberships WHERE project_id=$1 AND user_id=$2', [projectId, context.user.id]);
        if (member[0]?.role !== 'PROJECT_OWNER') {
          await manager.save(manager.create(AuditEventEntity, {
            id: randomUUID(), projectId, actorUserId: context.user.id, requestId,
            action: 'CHANNEL_MANUAL_RESUME', outcome: 'DENIED', resourceType: 'PROJECT_CHANNEL', resourceId: projectId,
            metadata: {},
          }));
          return { kind: 'denied' as const };
        }
      }
      const channel = await manager.query<Array<{ id: string; status: ChannelStatus; last_reason: string | null }>>(
        'SELECT id,status,last_reason FROM channel_states WHERE project_id=$1 FOR UPDATE', [projectId]);
      if (channel[0]?.status !== 'AUTO_PAUSED' || channel[0]?.last_reason !== RULE_PAUSE_REASON) {
        return { kind: 'invalid-state' as const };
      }
      const unsafeTasks = await manager.query<Array<{ id: string }>>(`SELECT id FROM automation_tasks
        WHERE project_id=$1 AND type IN ('PROBE_UPSTREAM','EVALUATE_RECOVERY')
          AND status IN ('PENDING','RUNNING','RETRY_WAIT') LIMIT 1`, [projectId]);
      if (unsafeTasks.length) return { kind: 'conflict' as const };
      const updated = await manager.query<Array<{ id: string }>>(`UPDATE channel_states
        SET status='ACTIVE', consecutive_failures=0, probe_attempts=0,
          last_reason='MANUAL_RULE_RESUME', updated_at=clock_timestamp()
        WHERE project_id=$1 AND status='AUTO_PAUSED' AND last_reason=$2 RETURNING id`, [projectId, RULE_PAUSE_REASON]);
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
        metadata: { action_id: row.id, evidence_reference: input.evidence_reference },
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
