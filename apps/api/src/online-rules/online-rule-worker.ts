import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, type EntityManager } from 'typeorm';
import { getEnvironment } from '../config/environment.js';
import { AuditEventEntity, AutomationTaskEntity, ChannelStateEntity, OnlineRuleActionEntity } from '../access/access.entities.js';
import { projectOnlineWindow, type OnlineWindowSourceRow } from './online-rule-window.js';
import { FIXED_ONLINE_RULE_VERSION } from './online-fixed-rule.js';

interface PendingWindow { id: string; project_id: string; policy_version_id: string; window_start: Date; source_hash?: string | null; status?: string; summary?: Record<string, unknown> }
interface PublishedWindow extends PendingWindow { source_hash: string | null; quality_codes: string[] }
interface PendingActionCandidate { project_id: string; policy_version_id: string; previous_window_start: Date }
interface GapAnchorPair { older_window_id: string; newer_window_id: string; project_id: string;
  policy_version_id: string; rule_version: string; older_window_start: Date; newer_window_start: Date }

const MAX_PENDING_ACTION_CANDIDATES_PER_TICK = 10;
const GAP_SCAN_INTERVAL_MS = 30_000;

/** Fixed-rule projection; optional, explicitly scoped Harness pause is disabled by default. */
@Injectable()
export class OnlineRuleWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private busy = false;
  private lastGapScanAt = 0;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  onModuleInit(): void {
    const environment = getEnvironment();
    if (environment.role !== 'worker' || environment.onlineRuleMode !== 'observe') return;
    this.timer = setInterval(() => void this.tick(), 1_000);
    this.timer.unref();
    void this.tick();
  }

  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  async runOne(): Promise<boolean> {
    if (getEnvironment().onlineRuleMode !== 'observe') return false;
    const processed = await this.dataSource.transaction(async (manager) => {
      const eligible = await manager.query<Array<{ project_id: string; policy_version_id: string; window_start: Date }>>(`
        SELECT DISTINCT e.project_id, e.policy_version_id, e.window_start FROM online_rule_events e
        WHERE e.window_start + interval '3 minutes' <= clock_timestamp()
          AND NOT EXISTS (SELECT 1 FROM online_rule_windows w
            WHERE w.project_id = e.project_id AND w.policy_version_id = e.policy_version_id
              AND w.window_start = e.window_start AND w.rule_version = 'online-observer-v0')
        ORDER BY e.window_start, e.project_id, e.policy_version_id LIMIT 100
      `);
      for (const row of eligible) {
        await manager.query(`INSERT INTO online_rule_windows
          (id, project_id, policy_version_id, window_start, rule_version)
          VALUES ($1,$2,$3,$4,'online-observer-v0') ON CONFLICT DO NOTHING`,
        [randomUUID(), row.project_id, row.policy_version_id, row.window_start]);
      }

      const pending = await manager.query<PendingWindow[]>(`SELECT id, project_id, policy_version_id, window_start
        FROM online_rule_windows WHERE status IN ('OPEN','LATE_REVISION')
          AND NOT (quality_codes ? 'PRE_DENIAL_CAPTURE_UNVERIFIED')
          AND window_start + interval '3 minutes' <= clock_timestamp()
        ORDER BY window_start, id
        FOR UPDATE SKIP LOCKED LIMIT 1`);
      if (!pending[0]) return null;
      const window = pending[0];
      const rows = await this.sourceRows(manager, window);
      const projection = projectOnlineWindow(rows);
      const updated = await manager.query<unknown>(`UPDATE online_rule_windows
        SET status = $2, summary = $3::jsonb, quality_codes = $4::jsonb,
          source_hash = $5, assessed_at = clock_timestamp()
        WHERE id = $1 AND status IN ('OPEN','LATE_REVISION') RETURNING id`, [window.id, projection.status,
        JSON.stringify(projection.summary), JSON.stringify(projection.qualityCodes), projection.sourceHash]);
      // TypeORM returns PostgreSQL UPDATE rows as [rows, affected], unlike SELECT.
      const returnedRows = Array.isArray(updated) && Array.isArray(updated[0]) ? updated[0] : updated;
      if (!Array.isArray(returnedRows) || returnedRows.length !== 1 || returnedRows[0]?.id !== window.id) {
        throw new Error('online_window_changed');
      }
      return { projectId: window.project_id, policyVersionId: window.policy_version_id, windowStart: window.window_start };
    });
    // Always scan persisted candidates, not only the window processed in this invocation.
    // The observation projection commits before the action transaction; if that second
    // transaction fails or this process exits between them, a fresh Worker must rediscover
    // the adjacent pair without waiting for a future OPEN window.
    await this.retryPendingControlledHarnessPauses();
    return processed !== null;
  }

  /** Persist at most one absent-window interval between real policy-scoped anchors per call. */
  async recordOneGap(): Promise<boolean> {
    if (getEnvironment().onlineRuleMode !== 'observe') return false;
    return this.dataSource.transaction(async (manager) => {
      // A late event can split an old interval. This repair also handles the insert/event race.
      await manager.query(`UPDATE online_observation_gaps g SET status='SUPERSEDED',
        last_verified_at=clock_timestamp()
        WHERE g.status='RECORDED' AND EXISTS (SELECT 1 FROM online_rule_windows w
          WHERE w.project_id=g.project_id AND w.policy_version_id=g.policy_version_id
            AND w.rule_version=g.rule_version AND w.window_start>=g.from_inclusive
            AND w.window_start<g.until_exclusive)`);
      const pairs = await manager.query<GapAnchorPair[]>(`WITH ordered AS (
          SELECT w.id AS older_window_id, w.project_id, w.policy_version_id, w.rule_version,
            w.window_start AS older_window_start,
            LEAD(w.id) OVER partition_window AS newer_window_id,
            LEAD(w.window_start) OVER partition_window AS newer_window_start
          FROM online_rule_windows w
          WINDOW partition_window AS (PARTITION BY w.project_id,w.policy_version_id,w.rule_version
            ORDER BY w.window_start,w.id)
        ) SELECT o.older_window_id,o.newer_window_id,o.project_id,o.policy_version_id,
          o.rule_version,o.older_window_start,o.newer_window_start
          FROM ordered o LEFT JOIN online_observation_gaps g
            ON g.older_window_id=o.older_window_id AND g.newer_window_id=o.newer_window_id
          WHERE o.newer_window_start>o.older_window_start+interval '1 minute' AND g.id IS NULL
          ORDER BY o.older_window_start,o.project_id,o.policy_version_id LIMIT 1`);
      const pair = pairs[0];
      if (!pair) return false;
      const inserted = await manager.query<unknown>(`INSERT INTO online_observation_gaps
        (id,project_id,policy_version_id,rule_version,older_window_id,newer_window_id,
          from_inclusive,until_exclusive)
        SELECT $1,older.project_id,older.policy_version_id,older.rule_version,older.id,newer.id,
          older.window_start+interval '1 minute',newer.window_start
        FROM online_rule_windows older JOIN online_rule_windows newer
          ON newer.id=$3 AND newer.project_id=older.project_id
          AND newer.policy_version_id=older.policy_version_id AND newer.rule_version=older.rule_version
        WHERE older.id=$2 AND newer.window_start>older.window_start+interval '1 minute'
          AND NOT EXISTS (SELECT 1 FROM online_rule_windows middle
            WHERE middle.project_id=older.project_id AND middle.policy_version_id=older.policy_version_id
              AND middle.rule_version=older.rule_version AND middle.window_start>older.window_start
              AND middle.window_start<newer.window_start)
        ON CONFLICT (older_window_id,newer_window_id) DO NOTHING RETURNING id`,
      [randomUUID(), pair.older_window_id, pair.newer_window_id]);
      const rows = Array.isArray(inserted) && Array.isArray(inserted[0]) ? inserted[0] : inserted;
      return Array.isArray(rows) && rows.length === 1;
    });
  }

  private async retryPendingControlledHarnessPauses(): Promise<void> {
    const environment = getEnvironment();
    const projectId = environment.onlineRuleHarnessProjectId;
    if (environment.onlineRuleActionMode !== 'controlled-harness-auto-pause' ||
        environment.upstreamMode !== 'harness' || environment.nodeEnv === 'production' ||
        environment.onlineRuleMode !== 'observe' || !projectId) return;

    const candidates = await this.dataSource.transaction(async (manager) =>
      manager.query<PendingActionCandidate[]>(`SELECT current.project_id, current.policy_version_id,
          previous.window_start AS previous_window_start
        FROM online_rule_windows current
        JOIN online_rule_windows previous
          ON previous.project_id=current.project_id
          AND previous.policy_version_id=current.policy_version_id
          AND previous.rule_version=current.rule_version
          AND previous.window_start=current.window_start-interval '1 minute'
        WHERE current.project_id=$1 AND current.rule_version='online-observer-v0'
          AND current.status='COMPLETE'
          AND previous.status='COMPLETE'
          AND current.summary #>> '{fixed_rule,version}'=$2
          AND previous.summary #>> '{fixed_rule,version}'=$2
          AND current.summary #>> '{fixed_rule,status}'='OBSERVATION_MATCH'
          AND previous.summary #>> '{fixed_rule,status}'='OBSERVATION_MATCH'
          AND NOT EXISTS (SELECT 1 FROM online_rule_actions a
            WHERE a.project_id=current.project_id AND a.policy_version_id=current.policy_version_id
              AND a.second_window_id=current.id AND a.action_type='RULE_AUTO_PAUSE')
        ORDER BY current.window_start, current.policy_version_id
        LIMIT $3`, [projectId, FIXED_ONLINE_RULE_VERSION, MAX_PENDING_ACTION_CANDIDATES_PER_TICK]));

    for (const candidate of candidates) {
      // This query only nominates work. All authorization, adjacency, current source hashes,
      // channel state and task-conflict checks are repeated under the action transaction.
      await this.dataSource.transaction(async (manager) => {
        await this.tryApplyControlledHarnessPause(manager, candidate.project_id,
          candidate.policy_version_id, candidate.previous_window_start);
      });
    }
  }

  private async tryApplyControlledHarnessPause(manager: EntityManager, projectId: string,
    policyVersionId: string, processedWindowStart: Date): Promise<void> {
    const environment = getEnvironment();
    if (environment.onlineRuleActionMode !== 'controlled-harness-auto-pause' ||
        environment.upstreamMode !== 'harness' || environment.nodeEnv === 'production' ||
        environment.onlineRuleMode !== 'observe' || !environment.onlineRuleHarnessProjectId ||
        projectId !== environment.onlineRuleHarnessProjectId) return;

    // Serialize each project's action checks before acquiring window locks. A worker that
    // finishes the first of two adjacent windows will also recheck its already-finished successor.
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [projectId]);
    const candidates = await manager.query<PendingWindow[]>(`SELECT id,project_id,policy_version_id,window_start,
        status,summary,source_hash FROM online_rule_windows
      WHERE project_id=$1 AND policy_version_id=$2 AND rule_version='online-observer-v0'
        AND status IN ('COMPLETE','INSUFFICIENT_EVIDENCE')
        AND window_start IN ($3::timestamptz, $3::timestamptz + interval '1 minute')
      ORDER BY window_start,id`, [projectId, policyVersionId, processedWindowStart]);
    for (const currentCandidate of candidates) {
      const previousStart = new Date(new Date(currentCandidate.window_start).getTime() - 60_000);
      const pair = await manager.query<PendingWindow[]>(`SELECT id,project_id,policy_version_id,window_start,
          status,summary,source_hash FROM online_rule_windows
        WHERE project_id=$1 AND policy_version_id=$2 AND rule_version='online-observer-v0'
          AND status='COMPLETE' AND window_start IN ($3,$4)
        ORDER BY window_start,id FOR UPDATE`, [projectId, policyVersionId, previousStart, currentCandidate.window_start]);
      const previous = pair.find(row => new Date(row.window_start).getTime() === previousStart.getTime());
      const current = pair.find(row => new Date(row.window_start).getTime() === new Date(currentCandidate.window_start).getTime());
      if (!previous || !current || previous.project_id !== current.project_id ||
          previous.policy_version_id !== current.policy_version_id) continue;
      const previousProjection = projectOnlineWindow(await this.sourceRows(manager, previous));
      const currentProjection = projectOnlineWindow(await this.sourceRows(manager, current));
      const previousChanged = !previous.source_hash || previousProjection.sourceHash !== previous.source_hash;
      const currentChanged = !current.source_hash || currentProjection.sourceHash !== current.source_hash;
      if (previousChanged || currentChanged) {
        const stale = [previousChanged ? previous.id : null, currentChanged ? current.id : null].filter(Boolean);
        await manager.query(`UPDATE online_rule_windows SET status='LATE_REVISION',
          quality_codes=CASE WHEN quality_codes ? 'LATE_OUTCOME' THEN quality_codes
            ELSE quality_codes || '["LATE_OUTCOME"]'::jsonb END,
          last_verified_at=clock_timestamp() WHERE id = ANY($1::uuid[])`, [stale]);
        continue;
      }
      if (previousProjection.status !== 'COMPLETE' || currentProjection.status !== 'COMPLETE') continue;
      const previousRule = previousProjection.summary.fixed_rule as { version?: string; status?: string } | undefined;
      const currentRule = currentProjection.summary.fixed_rule as { version?: string; status?: string } | undefined;
      if (previousRule?.version !== FIXED_ONLINE_RULE_VERSION || previousRule.status !== 'OBSERVATION_MATCH' ||
          currentRule?.version !== FIXED_ONLINE_RULE_VERSION || currentRule.status !== 'OBSERVATION_MATCH') continue;

      const operationKey = `rule-pause:${projectId}:${policyVersionId}:${current.id}`;
      if (await manager.findOneBy(OnlineRuleActionEntity, { operationKey })) continue;
      await manager.createQueryBuilder().insert().into(ChannelStateEntity).values({
        id: randomUUID(), projectId, status: 'ACTIVE', consecutiveFailures: 0, probeAttempts: 0, lastReason: null,
      }).orIgnore().execute();
      const channels = await manager.query<Array<{ id: string; status: string; last_reason: string | null }>>(
        'SELECT id,status,last_reason FROM channel_states WHERE project_id=$1 FOR UPDATE', [projectId]);
      if (channels[0]?.status !== 'ACTIVE') continue;
      const recovery = await manager.query<Array<{ id: string }>>(`SELECT id FROM automation_tasks
        WHERE project_id=$1 AND type IN ('PROBE_UPSTREAM','EVALUATE_RECOVERY')
          AND status IN ('PENDING','RUNNING','RETRY_WAIT') LIMIT 1`, [projectId]);
      if (recovery.length) continue;

      const updated = await manager.query<Array<{ id: string }>>(`UPDATE channel_states
        SET status='AUTO_PAUSED', last_reason='ONLINE_FIXED_RULE_CONFIRMED', updated_at=clock_timestamp()
        WHERE project_id=$1 AND status='ACTIVE' RETURNING id`, [projectId]);
      const updatedRows = Array.isArray(updated) && Array.isArray(updated[0]) ? updated[0] : updated;
      if (!Array.isArray(updatedRows) || updatedRows.length !== 1) continue;
      const action = await manager.save(OnlineRuleActionEntity, manager.create(OnlineRuleActionEntity, {
        id: randomUUID(), operationKey, projectId, policyVersionId,
        actionType: 'RULE_AUTO_PAUSE', outcome: 'APPLIED', firstWindowId: previous.id, secondWindowId: current.id,
        firstSourceHash: previous.source_hash, secondSourceHash: current.source_hash,
        actorUserId: null, requestId: `rule:${current.id}`,
        reason: 'Two adjacent fixed-online-v1 observation windows matched; manual recovery required.', evidenceReference: null,
      }));
      await manager.save(manager.create(AuditEventEntity, {
        id: randomUUID(), projectId, actorUserId: null,
        requestId: `rule:${current.id}`, action: 'ONLINE_FIXED_RULE_AUTO_PAUSE', outcome: 'SUCCESS',
        resourceType: 'PROJECT_CHANNEL', resourceId: projectId,
        metadata: { action_id: action.id, rule_version: FIXED_ONLINE_RULE_VERSION,
          first_window_id: previous.id, second_window_id: current.id,
          first_source_hash: previous.source_hash, second_source_hash: current.source_hash,
          recovery: 'MANUAL_ONLY' },
      }));
      return;
    }
  }

  /** Fair, independent recheck: never blocks a post-send authoritative outcome transaction. */
  async recheckOne(): Promise<boolean> {
    if (getEnvironment().onlineRuleMode !== 'observe') return false;
    return this.dataSource.transaction(async (manager) => {
      const pending = await manager.query<PublishedWindow[]>(`SELECT id, project_id, policy_version_id,
          window_start, source_hash, status, quality_codes FROM online_rule_windows
        WHERE status IN ('COMPLETE','INSUFFICIENT_EVIDENCE') AND assessed_at IS NOT NULL
          AND (last_verified_at IS NULL OR last_verified_at <= clock_timestamp() - interval '15 seconds')
        ORDER BY last_verified_at ASC NULLS FIRST, assessed_at, id
        FOR UPDATE SKIP LOCKED LIMIT 1`);
      const window = pending[0];
      if (!window) return false;
      const current = projectOnlineWindow(await this.sourceRows(manager, window));
      if (!window.source_hash || current.sourceHash !== window.source_hash || current.status !== window.status ||
          JSON.stringify(current.qualityCodes) !== JSON.stringify(window.quality_codes)) {
        await manager.query(`UPDATE online_rule_windows SET status='LATE_REVISION',
          quality_codes = CASE WHEN quality_codes ? 'LATE_OUTCOME' THEN quality_codes
            ELSE quality_codes || '["LATE_OUTCOME"]'::jsonb END,
          last_verified_at=clock_timestamp() WHERE id=$1`, [window.id]);
      } else {
        await manager.query(`UPDATE online_rule_windows SET last_verified_at=clock_timestamp()
          WHERE id=$1`, [window.id]);
      }
      return true;
    });
  }

  private sourceRows(manager: EntityManager, window: PendingWindow): Promise<OnlineWindowSourceRow[]> {
    return manager.query<OnlineWindowSourceRow[]>(`SELECT e.id, e.kind, e.gateway_request_id, e.audit_event_id,
      CASE WHEN e.kind='PROJECT_DENIED' THEN a.metadata->>'code' ELSE NULL END AS denial_code,
      e.gateway_inflight, g.state, g.usage FROM online_rule_events e
      LEFT JOIN gateway_requests g ON g.id = e.gateway_request_id
      LEFT JOIN audit_events a ON a.id = e.audit_event_id AND a.project_id=e.project_id
      WHERE e.project_id = $1 AND e.policy_version_id = $2 AND e.window_start = $3
      ORDER BY e.created_at, e.id`, [window.project_id, window.policy_version_id, window.window_start]);
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.runOne();
      if (Date.now() - this.lastGapScanAt >= GAP_SCAN_INTERVAL_MS) {
        this.lastGapScanAt = Date.now();
        try {
          await this.recordOneGap();
        } catch (error) {
          // Gap evidence is independent of published-window source rechecks. A failed
          // scan must remain visible, but must not starve the latter in this tick.
          process.stderr.write(`${JSON.stringify({ level: 'error', event: 'online_observation_gap_scan_failed',
            error: error instanceof Error ? error.name : 'unknown' })}\n`);
        }
      }
      for (let checked = 0; checked < 10; checked++) {
        if (!await this.recheckOne()) break;
      }
    }
    catch (error) {
      process.stderr.write(`${JSON.stringify({ level: 'error', event: 'online_observer_failed',
        error: error instanceof Error ? error.name : 'unknown' })}\n`);
    } finally { this.busy = false; }
  }
}
