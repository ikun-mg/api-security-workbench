import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { AuditEventEntity } from '../access/access.entities.js';
import type { AuthContext } from '../auth/auth.context.js';
import { getEnvironment } from '../config/environment.js';
import type { ArmHarnessScenarioDto } from './flow.dto.js';
import { ObservabilityService } from './observability.service.js';

const HARNESS_TIMEOUT_MS = 2_000;
const CLIENT_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const SECURITY_ROLES = ['SYSTEM_ADMIN', 'PROJECT_OWNER', 'AUDITOR'];
const SCENARIO_ROLES = ['SYSTEM_ADMIN', 'PROJECT_OWNER'];

type CountRow = { key: string; total: string; recent: string };
type MinuteRow = { minute: Date; total: string };
type HarnessRecord = { testRunId?: unknown; endpoint?: unknown; createdAt?: unknown };

/** One read model for the end-to-end workbench. It never changes calls, policies or channel state. */
@Injectable()
export class FlowService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource,
    private readonly observability: ObservabilityService) {}

  async overview(context: AuthContext, projectId: string, requestId: string) {
    const { project, role } = await this.observability.authorize(context, projectId, requestId, false);
    const environment = getEnvironment();
    const secure = SECURITY_ROLES.includes(role);
    const harness = this.harnessStatus();
    const data = await this.dataSource.transaction('REPEATABLE READ', async manager => {
      const [clock] = await manager.query<Array<{ now: Date }>>('SELECT transaction_timestamp() AS now');
      const [access] = await manager.query<Array<Record<string, string | null>>>(`SELECT
        (SELECT count(*) FROM memberships WHERE project_id=$1) AS members,
        (SELECT count(*) FROM project_tokens WHERE project_id=$1 AND status='ACTIVE' AND revoked_at IS NULL AND expires_at>now()) AS tokens,
        (SELECT max(version) FROM policy_versions WHERE project_id=$1) AS policy_version,
        (SELECT count(*) FROM upstream_services WHERE project_id=$1 AND status='ACTIVE') AS upstreams`, [projectId]);
      const calls = await manager.query<CountRow[]>(`SELECT state AS key, count(*) AS total,
        count(*) FILTER (WHERE created_at > now()-interval '10 minutes') AS recent
        FROM gateway_requests WHERE project_id=$1 GROUP BY state`, [projectId]);
      const nodes = await manager.query<Array<{ instance_id: string; role: string; last_seen_at: Date; current: boolean }>>(
        `SELECT instance_id,role,last_seen_at,last_seen_at > now()-interval '15 seconds' AS current
         FROM node_heartbeats ORDER BY role,instance_id LIMIT 100`);
      const [channel] = await manager.query<Array<{ status: string; last_reason: string | null; updated_at: Date }>>(
        'SELECT status,last_reason,updated_at FROM channel_states WHERE project_id=$1', [projectId]);
      const [migrations] = await manager.query<Array<{ total: string }>>('SELECT count(*) AS total FROM migrations');
      const admitted = await manager.query<MinuteRow[]>(`SELECT minute, count(r.request_id) AS total
        FROM generate_series(date_trunc('minute',now())-interval '14 minutes', date_trunc('minute',now()), interval '1 minute') AS minute
        LEFT JOIN gateway_requests r ON r.project_id=$1 AND r.created_at>=minute AND r.created_at<minute+interval '1 minute'
        GROUP BY minute ORDER BY minute`, [projectId]);
      const base = { admitted, now: clock.now, migrations: Number(migrations.total), access, calls, nodes, channel };
      if (!secure) return { ...base, security: null };

      const denials = await manager.query<CountRow[]>(`SELECT coalesce(metadata->>'code','UNKNOWN') AS key, count(*) AS total,
        count(*) FILTER (WHERE created_at > now()-interval '10 minutes') AS recent
        FROM audit_events WHERE project_id=$1 AND action='GATEWAY_REQUEST' AND outcome='DENIED'
        GROUP BY 1 ORDER BY count(*) DESC, 1`, [projectId]);
      const denied = await manager.query<MinuteRow[]>(`SELECT date_trunc('minute',created_at) AS minute, count(*) AS total
        FROM audit_events WHERE project_id=$1 AND action='GATEWAY_REQUEST' AND outcome='DENIED'
        AND created_at>=date_trunc('minute',now())-interval '14 minutes' GROUP BY 1`, [projectId]);
      const [audit] = await manager.query<Array<{ total: string; replays: string; recent_replays: string }>>(`SELECT count(*) AS total,
        count(*) FILTER (WHERE action='GATEWAY_IDEMPOTENCY_REPLAY') AS replays,
        count(*) FILTER (WHERE action='GATEWAY_IDEMPOTENCY_REPLAY' AND created_at > now()-interval '10 minutes') AS recent_replays
        FROM audit_events WHERE project_id=$1`, [projectId]);
      const events = await manager.query<Array<{ id: string; request_id: string; action: string; outcome: string; resource_type: string;
        code: string | null; chain_sequence: string; event_hash: string; created_at: Date }>>(`SELECT id,request_id,action,outcome,resource_type,
        metadata->>'code' AS code,chain_sequence,encode(event_hash,'hex') AS event_hash,created_at
        FROM audit_events WHERE project_id=$1 ORDER BY chain_sequence DESC LIMIT 50`, [projectId]);
      const tasks = await manager.query<CountRow[]>(`SELECT status AS key, count(*) AS total,
        count(*) FILTER (WHERE created_at > now()-interval '10 minutes') AS recent
        FROM automation_tasks WHERE project_id=$1 GROUP BY status`, [projectId]);
      const bans = await manager.query<Array<{ id: string; operation: string; expires_at: Date }>>(`SELECT id,operation,expires_at
        FROM project_api_bans WHERE project_id=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp() ORDER BY expires_at`, [projectId]);
      const [windows] = await manager.query<Array<{ total: string; matched: string; latest: Date | null }>>(`SELECT count(*) AS total,
        count(*) FILTER (WHERE status='COMPLETE' AND summary->'fixed_rule'->>'status'='OBSERVATION_MATCH') AS matched,
        max(window_start) AS latest FROM online_rule_windows WHERE project_id=$1`, [projectId]);
      const [policy] = await manager.query<Array<{ version: number; max_requests_per_minute: number; max_concurrency: number; max_input_chars: number }>>(
        `SELECT version,max_requests_per_minute,max_concurrency,max_input_chars FROM policy_versions
         WHERE project_id=$1 ORDER BY version DESC LIMIT 1`, [projectId]);
      return { ...base, security: { denied, policy: policy ?? null, denials, audit, events, tasks, bans, windows } };
    });
    const security = data.security;
    const deniedAt = new Map(security?.denied.map(row => [row.minute.getTime(), Number(row.total)]));
    return {
      project: { id: project.id, name: project.name, status: project.status },
      generated_at: data.now,
      recent_window_minutes: 10,
      traffic: data.admitted.map(row => ({ minute: row.minute, admitted: Number(row.total), denied: security ? deniedAt.get(row.minute.getTime()) ?? 0 : null })),
      system: {
        database: 'CONNECTED',
        migrations: data.migrations,
        harness: await harness,
        upstream_mode: environment.upstreamMode,
        answered_by: environment.instanceId,
        nodes: data.nodes.map(node => ({ instance_id: node.instance_id, role: node.role, last_seen_at: node.last_seen_at,
          freshness: node.current ? 'CURRENT' : 'STALE' })),
      },
      access: { members: Number(data.access.members), active_tokens: Number(data.access.tokens),
        policy_version: data.access.policy_version === null ? null : Number(data.access.policy_version),
        upstream_configured: Number(data.access.upstreams) > 0 },
      calls: counts(data.calls),
      channel: { status: data.channel?.status ?? 'ACTIVE', last_reason: data.channel?.last_reason ?? null, updated_at: data.channel?.updated_at ?? null },
      gateway: security && { policy: security.policy, denials: counts(security.denials), replays: { total: Number(security.audit.replays), recent: Number(security.audit.recent_replays) } },
      detection: security && { mode: environment.onlineRuleMode === 'observe' ? 'OBSERVE' : 'DISABLED',
        auto_pause: environment.onlineRuleActionMode === 'controlled-harness-auto-pause' && environment.onlineRuleHarnessProjectId === projectId,
        windows: Number(security.windows.total), matched: Number(security.windows.matched), latest_window: security.windows.latest },
      disposition: security && { tasks: counts(security.tasks), active_bans: security.bans },
      audit: security && { total: Number(security.audit.total),
        events: security.events.map(row => ({ ...row, chain_sequence: String(row.chain_sequence) })) },
      restricted_sections: security ? [] : ['gateway', 'detection', 'disposition', 'audit'],
    };
  }

  /** What the independent Harness says it received, limited to records bound to this project's own calls. */
  async receipts(context: AuthContext, projectId: string, clientRequestId: string | undefined, requestId: string) {
    await this.observability.authorize(context, projectId, requestId, false);
    if (typeof clientRequestId !== 'string' || !CLIENT_REQUEST_ID.test(clientRequestId)) {
      throw new BadRequestException('A valid client_request_id is required');
    }
    const records = await this.control<HarnessRecord[]>('GET', `clients/${encodeURIComponent(clientRequestId)}`);
    if (!Array.isArray(records)) throw unavailable();
    const runIds = records.map(record => record.testRunId).filter((id): id is string => typeof id === 'string');
    const owned = runIds.length ? await this.dataSource.query<Array<{ request_id: string }>>(
      'SELECT request_id::text AS request_id FROM gateway_requests WHERE project_id=$1 AND request_id::text=ANY($2::text[])', [projectId, runIds]) : [];
    const allowed = new Set(owned.map(row => row.request_id));
    const items = records.filter(record => allowed.has(String(record.testRunId)));
    return { source: 'SIMULATED_HARNESS', client_request_id: clientRequestId, received: items.length,
      items: items.map(record => ({ request_id: record.testRunId, endpoint: record.endpoint, received_at: record.createdAt })) };
  }

  /** Arms one fault for one server-generated client ID, so it cannot be aimed at another caller's request. */
  async armScenario(context: AuthContext, projectId: string, scenario: ArmHarnessScenarioDto['scenario'], requestId: string) {
    const { project, role } = await this.observability.authorize(context, projectId, requestId, false);
    if (!SCENARIO_ROLES.includes(role)) {
      await this.audit(context, projectId, requestId, 'DENIED', scenario);
      throw new NotFoundException('Resource not found');
    }
    if (project.status !== 'ACTIVE') throw new ConflictException('Project is not active');
    const clientRequestId = `wb-${randomUUID()}`;
    await this.control('PUT', `scenarios/${clientRequestId}`, { scenario });
    await this.audit(context, projectId, requestId, 'SUCCESS', scenario);
    return { client_request_id: clientRequestId, scenario, source: 'SIMULATED_HARNESS' };
  }

  private async audit(context: AuthContext, projectId: string, requestId: string, outcome: 'SUCCESS' | 'DENIED', scenario: string) {
    const events = this.dataSource.getRepository(AuditEventEntity);
    await events.save(events.create({ id: randomUUID(), projectId, actorUserId: context.user.id, requestId,
      action: 'HARNESS_SCENARIO_ARM', outcome, resourceType: 'PROJECT', resourceId: projectId, metadata: { scenario } }));
  }

  private async harnessStatus(): Promise<'READY' | 'UNAVAILABLE' | 'NOT_USED'> {
    const { upstreamMode, harnessBaseUrl } = getEnvironment();
    if (upstreamMode !== 'harness' || !harnessBaseUrl) return 'NOT_USED';
    try {
      const response = await fetch(`${harnessBaseUrl.replace(/\/$/, '')}/health/ready`,
        { redirect: 'error', signal: AbortSignal.timeout(HARNESS_TIMEOUT_MS) });
      await response.body?.cancel();
      return response.ok ? 'READY' : 'UNAVAILABLE';
    } catch { return 'UNAVAILABLE'; }
  }

  private async control<T>(method: 'GET' | 'PUT', path: string, body?: unknown): Promise<T> {
    const { upstreamMode, harnessBaseUrl, harnessControlToken } = getEnvironment();
    if (upstreamMode !== 'harness' || !harnessBaseUrl || !harnessControlToken) throw unavailable();
    try {
      const response = await fetch(`${harnessBaseUrl.replace(/\/$/, '')}/_control/${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(HARNESS_TIMEOUT_MS),
        headers: { authorization: `Bearer ${harnessControlToken}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) throw unavailable();
      return await response.json() as T;
    } catch { throw unavailable(); }
  }
}

function counts(rows: CountRow[]): Array<{ key: string; total: number; recent: number }> {
  return rows.map(row => ({ key: row.key, total: Number(row.total), recent: Number(row.recent) }));
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({ code: 'HARNESS_UNAVAILABLE', message: 'Harness evidence is unavailable' });
}
