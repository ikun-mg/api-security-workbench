import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import {
  AuditEventEntity, AutomationActionEntity, AutomationTaskEntity, CallTransitionEntity,
  GatewayRequestEntity, ManualDispositionEntity, MembershipEntity, ProjectEntity,
  type AutomationTaskStatus, type GatewayState,
} from '../access/access.entities.js';
import type { AuthContext } from '../auth/auth.context.js';
import { AuthService } from '../auth/auth.service.js';
import { assertGatewayTransition } from '../gateway/gateway.state.js';
import type { ManualDispositionDto } from './manual-disposition.dto.js';

@Injectable()
export class ManualDispositionService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(ProjectEntity) private readonly projects: Repository<ProjectEntity>,
    @InjectRepository(MembershipEntity) private readonly memberships: Repository<MembershipEntity>,
    @InjectRepository(AuditEventEntity) private readonly audit: Repository<AuditEventEntity>,
    private readonly authService: AuthService,
  ) {}

  async dispose(context: AuthContext, projectId: string, taskId: string, input: ManualDispositionDto, requestId: string) {
    const normalized = {
      decision: input.decision,
      reason: input.reason.trim(),
      evidenceReference: input.evidence_reference?.trim() || null,
    };
    if (normalized.reason.length < 20) throw new BadRequestException('reason must contain at least 20 non-space characters');
    if (normalized.decision !== 'CANCEL' && !normalized.evidenceReference) {
      throw new BadRequestException('evidence_reference is required for an execution conclusion');
    }
    await this.authorize(context, projectId, requestId);
    this.authService.requireRecentReauthentication(context);

    const outcome = await this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [projectId]);
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`manual:${taskId}`]);
      const project = await manager.findOneBy(ProjectEntity, { id: projectId, status: 'ACTIVE' });
      if (!project) return { kind: 'not-found' as const };
      if (context.user.systemRole !== 'SYSTEM_ADMIN') {
        const membership = await manager.findOneBy(MembershipEntity, { projectId, userId: context.user.id });
        if (membership?.role !== 'PROJECT_OWNER') return { kind: 'denied' as const };
      }
      const task = await manager.findOneBy(AutomationTaskEntity, { id: taskId, projectId });
      if (!task) return { kind: 'not-found' as const };
      const dispositions = manager.getRepository(ManualDispositionEntity);
      const existing = await dispositions.findOneBy({ taskId });
      if (existing) {
        const identical = existing.decision === normalized.decision && existing.reason === normalized.reason &&
          existing.evidenceReference === normalized.evidenceReference;
        return identical ? { kind: 'success' as const, disposition: existing, replay: true } : { kind: 'conflict' as const };
      }
      if (task.status !== 'MANUAL_REQUIRED') return { kind: 'invalid-state' as const };

      const previousTaskStatus = task.status;
      let resultingTaskStatus: AutomationTaskStatus = normalized.decision === 'CANCEL' ? 'CANCELLED' : 'SUCCEEDED';
      let previousCallState: GatewayState | null = null;
      let resultingCallState: GatewayState | null = null;
      const request = task.gatewayRequestId
        ? await manager.findOneBy(GatewayRequestEntity, { id: task.gatewayRequestId, projectId })
        : null;
      if (normalized.decision !== 'CANCEL' && !request) {
        throw new BadRequestException('Only cancellation is allowed when the task has no associated call');
      }
      if (request) {
        previousCallState = request.state;
        if (!['EXECUTION_UNKNOWN', 'MANUAL_REVIEW'].includes(request.state)) {
          return { kind: 'invalid-state' as const };
        }
        if (normalized.decision === 'CONFIRM_EXECUTED') {
          if (request.state === 'EXECUTION_UNKNOWN') {
            await this.transition(manager, request, 'MANUAL_REVIEW', `manual:${task.id}:review`);
          }
          await this.transition(manager, request, 'CLOSED', `manual:${task.id}:close`);
          request.errorCode = 'MANUAL_CONFIRMED_EXECUTED_NO_RESULT';
        } else if (normalized.decision === 'CONFIRM_NOT_EXECUTED') {
          if (request.state !== 'EXECUTION_UNKNOWN') return { kind: 'invalid-state' as const };
          await this.transition(manager, request, 'CONFIRMED_NOT_EXECUTED', `manual:${task.id}:not-executed`);
          request.errorCode = 'MANUAL_CONFIRMED_NOT_EXECUTED';
        } else if (request.state === 'EXECUTION_UNKNOWN') {
          await this.transition(manager, request, 'MANUAL_REVIEW', `manual:${task.id}:cancel`);
          request.errorCode = 'MANUAL_DISPOSITION_CANCELLED';
        }
        resultingCallState = request.state;
        await manager.save(request);
      }
      task.status = resultingTaskStatus;
      task.leaseOwner = null; task.leaseExpiresAt = null; task.lastErrorCode = null;
      await manager.save(task);
      await manager.save(manager.create(AutomationActionEntity, {
        id: randomUUID(), operationKey: `manual:${task.id}`, taskId: task.id, actionType: normalized.decision,
      }));
      const disposition = await dispositions.save(dispositions.create({
        id: randomUUID(), taskId: task.id, projectId, actorUserId: context.user.id, requestId,
        decision: normalized.decision, reason: normalized.reason, evidenceReference: normalized.evidenceReference,
        previousTaskStatus, resultingTaskStatus, previousCallState, resultingCallState,
      }));
      await manager.save(manager.create(AuditEventEntity, {
        id: randomUUID(), projectId, actorUserId: context.user.id, requestId,
        action: 'AUTOMATION_MANUAL_DISPOSITION', outcome: 'SUCCESS', resourceType: 'AUTOMATION_TASK', resourceId: task.id,
        metadata: { decision: normalized.decision, evidence_reference: normalized.evidenceReference },
      }));
      return { kind: 'success' as const, disposition, replay: false };
    });

    if (outcome.kind === 'not-found') throw new NotFoundException('Resource not found');
    if (outcome.kind === 'denied') {
      await this.denied(context, projectId, taskId, requestId);
      throw new NotFoundException('Resource not found');
    }
    if (outcome.kind === 'conflict') throw new ConflictException('A different disposition already exists');
    if (outcome.kind === 'invalid-state') throw new ConflictException('Task or call is not awaiting manual disposition');
    return { ...publicDisposition(outcome.disposition), replay: outcome.replay };
  }

  private async authorize(context: AuthContext, projectId: string, requestId: string): Promise<void> {
    if (!(await this.projects.findOneBy({ id: projectId, status: 'ACTIVE' }))) throw new NotFoundException('Resource not found');
    if (context.user.systemRole === 'SYSTEM_ADMIN') return;
    const membership = await this.memberships.findOneBy({ projectId, userId: context.user.id });
    if (membership?.role !== 'PROJECT_OWNER') {
      await this.denied(context, projectId, null, requestId);
      throw new NotFoundException('Resource not found');
    }
  }

  private async denied(context: AuthContext, projectId: string, taskId: string | null, requestId: string): Promise<void> {
    await this.audit.save(this.audit.create({
      id: randomUUID(), projectId, actorUserId: context.user.id, requestId,
      action: 'AUTOMATION_MANUAL_DISPOSITION', outcome: 'DENIED', resourceType: 'AUTOMATION_TASK', resourceId: taskId,
      metadata: {},
    }));
  }

  private async transition(manager: DataSource['manager'], request: GatewayRequestEntity, to: GatewayState, operationId: string) {
    const from = request.state;
    assertGatewayTransition(from, to);
    request.state = to;
    await manager.save(manager.create(CallTransitionEntity, {
      id: randomUUID(), gatewayRequestId: request.id, projectId: request.projectId,
      fromState: from, toState: to, operationId, metadata: { manual: true },
    }));
  }
}

function publicDisposition(row: ManualDispositionEntity) {
  return {
    id: row.id, task_id: row.taskId, project_id: row.projectId, actor_user_id: row.actorUserId,
    request_id: row.requestId, decision: row.decision, reason: row.reason,
    evidence_reference: row.evidenceReference, previous_task_status: row.previousTaskStatus,
    resulting_task_status: row.resultingTaskStatus, previous_call_state: row.previousCallState,
    resulting_call_state: row.resultingCallState, created_at: row.createdAt,
  };
}
