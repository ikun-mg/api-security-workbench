import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'node:crypto';
import { In, Repository } from 'typeorm';
import {
  AuditEventEntity, AutomationAttemptEntity, AutomationTaskEntity, CallTransitionEntity,
  ChannelStateEntity, GatewayRequestEntity, MembershipEntity, NodeHeartbeatEntity, ProjectEntity,
  ManualDispositionEntity,
  type ProjectRole,
} from '../access/access.entities.js';
import type { AuthContext } from '../auth/auth.context.js';

const HARNESS_RECEIPT = /^hresp_[A-Za-z0-9_-]+$/;
const PROVIDER_RECEIPT = /^resp_[A-Za-z0-9_-]{1,128}$/;
type ReceiptSource = 'SIMULATED_HARNESS' | 'PROVIDER_RESPONSE_ID' | 'MISSING';

function receiptSource(id: string | null): ReceiptSource {
  if (id && HARNESS_RECEIPT.test(id)) return 'SIMULATED_HARNESS';
  if (id && PROVIDER_RECEIPT.test(id)) return 'PROVIDER_RESPONSE_ID';
  return 'MISSING';
}

function summarizeSources(sources: ReceiptSource[]) {
  const known = new Set(sources.filter(source => source !== 'MISSING'));
  return known.size > 1 ? 'MIXED' : known.values().next().value ?? 'MISSING';
}

@Injectable()
export class ObservabilityService {
  constructor(
    @InjectRepository(ProjectEntity) private readonly projects: Repository<ProjectEntity>,
    @InjectRepository(MembershipEntity) private readonly memberships: Repository<MembershipEntity>,
    @InjectRepository(GatewayRequestEntity) private readonly requests: Repository<GatewayRequestEntity>,
    @InjectRepository(CallTransitionEntity) private readonly transitions: Repository<CallTransitionEntity>,
    @InjectRepository(AutomationTaskEntity) private readonly automationTasks: Repository<AutomationTaskEntity>,
    @InjectRepository(AutomationAttemptEntity) private readonly attempts: Repository<AutomationAttemptEntity>,
    @InjectRepository(ChannelStateEntity) private readonly channels: Repository<ChannelStateEntity>,
    @InjectRepository(AuditEventEntity) private readonly audit: Repository<AuditEventEntity>,
    @InjectRepository(NodeHeartbeatEntity) private readonly heartbeats: Repository<NodeHeartbeatEntity>,
    @InjectRepository(ManualDispositionEntity) private readonly dispositions: Repository<ManualDispositionEntity>,
  ) {}

  async overview(context: AuthContext, projectId: string, requestId: string) {
    const { project } = await this.authorize(context, projectId, requestId, false);
    const [calls, unknown, denied, tasks, manual, channel, nodes, sources] = await Promise.all([
      this.requests.countBy({ projectId }), this.requests.countBy({ projectId, state: 'EXECUTION_UNKNOWN' }),
      this.audit.countBy({ projectId, outcome: 'DENIED' }), this.automationTasks.countBy({ projectId }),
      this.automationTasks.countBy({ projectId, status: 'MANUAL_REQUIRED' }),
      this.channels.findOneBy({ projectId }), this.nodeRows(),
      this.requests.query<Array<{ source: ReceiptSource }>>(`SELECT DISTINCT CASE
        WHEN upstream_response_id ~ $2 THEN 'SIMULATED_HARNESS'
        WHEN upstream_response_id ~ $3 THEN 'PROVIDER_RESPONSE_ID'
        ELSE 'MISSING' END AS source FROM gateway_requests WHERE project_id=$1`,
      [projectId, HARNESS_RECEIPT.source, PROVIDER_RECEIPT.source]),
    ]);
    return {
      project: { id: project.id, name: project.name, status: project.status },
      counts: { calls, execution_unknown: unknown, denied_events: denied, automation_tasks: tasks, manual_required: manual },
      channel: { status: channel?.status ?? 'ACTIVE', consecutive_failures: channel?.consecutiveFailures ?? 0, probe_attempts: channel?.probeAttempts ?? 0 },
      nodes, updated_at: new Date().toISOString(),
      data_scope: { authority: 'REAL_POSTGRESQL', upstream: summarizeSources(sources.map(row => row.source)), missing: ['physical_node_evidence', 'real_upstream_evidence'] },
    };
  }

  async calls(context: AuthContext, projectId: string, limit: number, requestId: string) {
    await this.authorize(context, projectId, requestId, false);
    const rows = await this.requests.find({ where: { projectId }, order: { createdAt: 'DESC' }, take: limit });
    return { items: rows.map(publicCall), limit, updated_at: new Date().toISOString(), source: 'REAL_POSTGRESQL' };
  }

  async callDetail(context: AuthContext, projectId: string, requestId: string, entryRequestId: string) {
    const { role } = await this.authorize(context, projectId, entryRequestId, false);
    const request = await this.requests.findOneBy({ projectId, requestId });
    if (!request) throw new NotFoundException('Resource not found');
    const canReadTasks = role === 'SYSTEM_ADMIN' || ['PROJECT_OWNER', 'AUDITOR'].includes(role);
    const tasks = canReadTasks
      ? await this.automationTasks.find({ where: { projectId, gatewayRequestId: request.id }, order: { createdAt: 'ASC' } })
      : [];
    const attempts = tasks.length ? await this.attempts.find({ where: { taskId: In(tasks.map(task => task.id)) }, order: { startedAt: 'ASC' } }) : [];
    const dispositions = tasks.length ? await this.dispositions.find({ where: { taskId: In(tasks.map(task => task.id)) } }) : [];
    const [transitions, audits] = await Promise.all([
      this.transitions.find({ where: { projectId, gatewayRequestId: request.id }, order: { createdAt: 'ASC' } }),
      this.audit.find({ where: [
        { projectId, resourceType: 'GATEWAY_REQUEST', resourceId: request.id },
        ...(tasks.length ? [{ projectId, resourceType: 'AUTOMATION_TASK', resourceId: In(tasks.map(task => task.id)) }] : []),
      ], order: { createdAt: 'ASC' } }),
    ]);
    return {
      call: publicCall(request),
      transitions: transitions.map(row => ({ id: row.id, from_state: row.fromState, to_state: row.toState, operation_id: row.operationId, metadata: safeTransitionMetadata(row.metadata), created_at: row.createdAt })),
      tasks: tasks.map(task => publicTask(task, attempts.filter(attempt => attempt.taskId === task.id), dispositions.find(item => item.taskId === task.id))),
      audit_events: audits.map(publicAudit),
      restricted_sections: canReadTasks ? [] : ['automation_tasks'],
      evidence_scope: { call_and_task: 'REAL_POSTGRESQL', upstream: receiptSource(request.upstreamResponseId) },
      updated_at: new Date().toISOString(),
    };
  }

  async tasks(context: AuthContext, projectId: string, limit: number, requestId: string) {
    await this.authorize(context, projectId, requestId, true);
    const tasks = await this.automationTasks.find({ where: { projectId }, order: { createdAt: 'DESC' }, take: limit });
    const attempts = tasks.length ? await this.attempts.find({ where: { taskId: In(tasks.map(task => task.id)) }, order: { startedAt: 'ASC' } }) : [];
    const dispositions = tasks.length ? await this.dispositions.find({ where: { taskId: In(tasks.map(task => task.id)) } }) : [];
    return { items: tasks.map(task => publicTask(task, attempts.filter(attempt => attempt.taskId === task.id), dispositions.find(item => item.taskId === task.id))), limit, updated_at: new Date().toISOString(), source: 'REAL_POSTGRESQL' };
  }

  /** Reuse the established project security-read boundary for online observation. */
  async authorizeSecurityRead(context: AuthContext, projectId: string, requestId: string): Promise<void> {
    await this.authorize(context, projectId, requestId, true);
  }

  async nodes(context: AuthContext, projectId: string, requestId: string) {
    await this.authorize(context, projectId, requestId, false);
    return { items: await this.nodeRows(), updated_at: new Date().toISOString(), source: 'REAL_POSTGRESQL' };
  }

  async export(context: AuthContext, projectId: string, format: string, requestId: string) {
    const { project } = await this.authorize(context, projectId, requestId, true);
    if (!['json', 'csv'].includes(format)) throw new BadRequestException('format must be json or csv');
    const [calls, tasks, audits, nodes] = await Promise.all([
      this.requests.find({ where: { projectId }, order: { createdAt: 'DESC' }, take: 100 }),
      this.automationTasks.find({ where: { projectId }, order: { createdAt: 'DESC' }, take: 100 }),
      this.audit.find({ where: { projectId }, order: { createdAt: 'DESC' }, take: 100 }), this.nodeRows(),
    ]);
    const dispositions = tasks.length ? await this.dispositions.find({ where: { taskId: In(tasks.map(task => task.id)) } }) : [];
    const generatedAt = new Date().toISOString();
    let body: string; let extension: 'json' | 'csv'; let contentType: string;
    if (format === 'json') {
      body = JSON.stringify({ schema_version: 1, generated_at: generatedAt, source: 'REAL_POSTGRESQL', upstream_source: summarizeSources(calls.map(call => receiptSource(call.upstreamResponseId))), project: { id: project.id, name: project.name, status: project.status }, calls: calls.map(publicCall), tasks: tasks.map(task => publicTask(task, [], dispositions.find(item => item.taskId === task.id))), audit_events: audits.map(publicAudit), nodes }, null, 2);
      extension = 'json'; contentType = 'application/json; charset=utf-8';
    } else {
      const rows = [
        ['record_type', 'id', 'request_id', 'state_or_outcome', 'action_or_type', 'created_at'],
        ...calls.map(row => ['call', row.id, row.requestId, row.state, row.model, row.createdAt.toISOString()]),
        ...tasks.map(row => ['task', row.id, '', row.status, row.type, row.createdAt.toISOString()]),
        ...audits.map(row => ['audit', row.id, row.requestId, row.outcome, row.action, row.createdAt.toISOString()]),
      ];
      body = rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
      extension = 'csv'; contentType = 'text/csv; charset=utf-8';
    }
    if (Buffer.byteLength(body, 'utf8') > 512 * 1024) throw new BadRequestException('Export exceeds size limit');
    const digest = createHash('sha256').update(body, 'utf8').digest('hex');
    await this.audit.save(this.audit.create({ id: randomUUID(), projectId, actorUserId: context.user.id, requestId,
      action: 'EVIDENCE_EXPORT', outcome: 'SUCCESS', resourceType: 'EVIDENCE_EXPORT', resourceId: null,
      metadata: { format, records: calls.length + tasks.length + audits.length, content_sha256: digest },
    }));
    return { body, extension, contentType, digest };
  }

  /** Shared project read boundary; also used by the flow workbench. */
  async authorize(context: AuthContext, projectId: string, requestId: string, securityOnly: boolean): Promise<{ project: ProjectEntity; role: ProjectRole | 'SYSTEM_ADMIN' }> {
    const project = await this.projects.findOneBy({ id: projectId });
    if (!project) throw new NotFoundException('Resource not found');
    if (context.user.systemRole === 'SYSTEM_ADMIN') return { project, role: 'SYSTEM_ADMIN' };
    const membership = await this.memberships.findOneBy({ projectId, userId: context.user.id });
    const allowed = membership && (!securityOnly || ['PROJECT_OWNER', 'AUDITOR'].includes(membership.role));
    if (!allowed) {
      await this.audit.save(this.audit.create({ id: randomUUID(), projectId, actorUserId: context.user.id, requestId,
        action: securityOnly ? 'EVIDENCE_READ' : 'OBSERVABILITY_READ', outcome: 'DENIED', resourceType: 'PROJECT', resourceId: projectId, metadata: {},
      }));
      throw new NotFoundException('Resource not found');
    }
    return { project, role: membership.role };
  }

  private async nodeRows() {
    const now = Date.now();
    return (await this.heartbeats.find({ order: { instanceId: 'ASC' }, take: 100 })).map(node => ({
      instance_id: node.instanceId, role: node.role, started_at: node.startedAt, last_seen_at: node.lastSeenAt,
      freshness: now - node.lastSeenAt.getTime() <= 15_000 ? 'CURRENT' : 'STALE',
    }));
  }
}

function publicCall(row: GatewayRequestEntity) {
  return { id: row.id, request_id: row.requestId, state: row.state, model: row.model, policy_version: row.policyVersion,
    upstream_response_id: row.upstreamResponseId, error_code: row.errorCode, created_at: row.createdAt, updated_at: row.updatedAt };
}
function publicTask(row: AutomationTaskEntity, attempts: AutomationAttemptEntity[], disposition?: ManualDispositionEntity) {
  return { id: row.id, gateway_request_id: row.gatewayRequestId, type: row.type, status: row.status, rule_id: row.ruleId,
    attempt_count: row.attemptCount, max_attempts: row.maxAttempts, available_at: row.availableAt, expires_at: row.expiresAt,
    lease_owner: row.leaseOwner, lease_expires_at: row.leaseExpiresAt, last_error_code: row.lastErrorCode,
    created_at: row.createdAt, updated_at: row.updatedAt,
    attempts: attempts.map(attempt => ({ id: attempt.id, attempt_number: attempt.attemptNumber, worker_id: attempt.workerId,
      outcome: attempt.outcome, error_code: attempt.errorCode, started_at: attempt.startedAt, finished_at: attempt.finishedAt })),
    manual_disposition: disposition ? { id: disposition.id, actor_user_id: disposition.actorUserId,
      decision: disposition.decision, reason: disposition.reason, evidence_reference: disposition.evidenceReference,
      previous_task_status: disposition.previousTaskStatus, resulting_task_status: disposition.resultingTaskStatus,
      previous_call_state: disposition.previousCallState, resulting_call_state: disposition.resultingCallState,
      created_at: disposition.createdAt } : null,
  };
}
function publicAudit(row: AuditEventEntity) {
  return { id: row.id, request_id: row.requestId, action: row.action, outcome: row.outcome,
    resource_type: row.resourceType, resource_id: row.resourceId, chain_sequence: row.chainSequence,
    previous_hash: row.previousHash?.toString('hex') ?? null, event_hash: row.eventHash.toString('hex'), created_at: row.createdAt };
}
export function safeTransitionMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const allowed = ['policy_version', 'instance_id', 'error_code', 'task_id', 'worker_id', 'manual'];
  return Object.fromEntries(Object.entries(metadata).filter(([key, value]) => allowed.includes(key) && ['string', 'number', 'boolean'].includes(typeof value)));
}
export function csvCell(value: unknown): string {
  let text = value == null ? '' : String(value);
  if (/^[\u0000-\u0020]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
