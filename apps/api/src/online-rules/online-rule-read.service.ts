import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { AuthContext } from '../auth/auth.context.js';
import { getEnvironment } from '../config/environment.js';
import { ObservabilityService } from '../observability/observability.service.js';
import { projectOnlineWindow, type OnlineWindowSourceRow } from './online-rule-window.js';
import { coverageGapsBetweenReturnedWindows } from './online-rule-coverage.js';
import { FIXED_ONLINE_RULE_REASONS, FIXED_ONLINE_RULE_VERSION, type FixedOnlineRuleResult } from './online-fixed-rule.js';

interface WindowRow {
  id: string;
  project_id: string;
  policy_version_id: string;
  policy_version: number;
  window_start: Date;
  rule_version: string;
  status: 'OPEN' | 'COMPLETE' | 'INSUFFICIENT_EVIDENCE' | 'LATE_REVISION';
  summary: Record<string, unknown>;
  quality_codes: unknown;
  source_hash: string | null;
  assessed_at: Date | null;
  last_verified_at: Date | null;
}
interface GapRecord { older_window_id: string; newer_window_id: string;
  from_inclusive: Date; until_exclusive: Date; detected_at: Date }

/** Authorized, read-only project view. A persisted COMPLETE is never trusted without a fresh source check. */
@Injectable()
export class OnlineRuleReadService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource,
    private readonly observability: ObservabilityService) {}

  async list(context: AuthContext, projectId: string, limit: number, requestId: string) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new BadRequestException('limit must be between 1 and 20');
    await this.observability.authorizeSecurityRead(context, projectId, requestId);
    if (getEnvironment().onlineRuleMode !== 'observe') {
      return { mode: 'DISABLED', source: 'CONFIG', as_of: null, coverage_gaps: [], items: [] };
    }

    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      const [{ as_of }] = await manager.query<Array<{ as_of: Date }>>('SELECT transaction_timestamp() AS as_of');
      const channelRows = await manager.query<Array<{ status: string; last_reason: string | null; updated_at: Date }>>(
        'SELECT status,last_reason,updated_at FROM channel_states WHERE project_id=$1', [projectId]);
      const latestActions = await manager.query<Array<{ id: string; action_type: string; outcome: string;
        first_window_id: string | null; second_window_id: string | null; created_at: Date }>>(`SELECT id,action_type,outcome,
          first_window_id,second_window_id,created_at FROM online_rule_actions
        WHERE project_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1`, [projectId]);
      const windows = await manager.query<WindowRow[]>(`SELECT w.id, w.project_id, w.policy_version_id,
          p.version AS policy_version, w.window_start, w.rule_version, w.status,
          w.summary, w.quality_codes, w.source_hash, w.assessed_at, w.last_verified_at
        FROM online_rule_windows w JOIN policy_versions p ON p.id = w.policy_version_id
        WHERE w.project_id = $1 ORDER BY w.window_start DESC, w.id DESC LIMIT $2`, [projectId, limit]);
      const derivedGaps = coverageGapsBetweenReturnedWindows(windows);
      const gapRecords = derivedGaps.length ? await manager.query<GapRecord[]>(`SELECT older_window_id,newer_window_id,
          from_inclusive,until_exclusive,detected_at FROM online_observation_gaps
        WHERE project_id=$1 AND status='RECORDED' AND older_window_id=ANY($2::uuid[])`,
      [projectId, windows.map((window) => window.id)]) : [];
      const coverageGaps = derivedGaps.map((gap) => {
        const newer = windows.find((window) => window.policy_version === gap.policy_version &&
          window.window_start.getTime() === gap.until_exclusive.getTime());
        const older = windows.find((window) => window.policy_version_id === newer?.policy_version_id &&
          window.rule_version === newer?.rule_version &&
          window.window_start.getTime() === gap.from_inclusive.getTime() - 60_000);
        const persisted = gapRecords.find((record) => record.older_window_id === older?.id &&
          record.newer_window_id === newer?.id &&
          record.from_inclusive.getTime() === gap.from_inclusive.getTime() &&
          record.until_exclusive.getTime() === gap.until_exclusive.getTime());
        return { ...gap, evidence_state: persisted ? 'PERSISTED_UNOBSERVED' : 'READ_DERIVED_UNOBSERVED',
          detected_at: persisted?.detected_at ?? null };
      });
      const items = [];
      for (const window of windows) {
        let freshness: 'MATCH_AT_READ' | 'SOURCE_CHANGED_AT_READ' | 'NOT_ASSESSED' | 'ORIGINAL_INVALID' = 'ORIGINAL_INVALID';
        let effectiveStatus = window.status;
        if (window.status === 'OPEN') freshness = 'NOT_ASSESSED';
        else if (window.status === 'COMPLETE' || window.status === 'INSUFFICIENT_EVIDENCE') {
          const rows = await manager.query<OnlineWindowSourceRow[]>(`SELECT e.id, e.kind, e.gateway_request_id,
              e.audit_event_id, CASE WHEN e.kind='PROJECT_DENIED' THEN a.metadata->>'code' ELSE NULL END AS denial_code,
              e.gateway_inflight, g.state, g.usage FROM online_rule_events e
            LEFT JOIN gateway_requests g ON g.id = e.gateway_request_id
            LEFT JOIN audit_events a ON a.id = e.audit_event_id AND a.project_id=e.project_id
            WHERE e.project_id = $1 AND e.policy_version_id = $2 AND e.window_start = $3
            ORDER BY e.created_at, e.id`, [projectId, window.policy_version_id, window.window_start]);
          const currentHash = projectOnlineWindow(rows).sourceHash;
          if (window.source_hash && currentHash === window.source_hash) freshness = 'MATCH_AT_READ';
          else {
            freshness = 'SOURCE_CHANGED_AT_READ';
            effectiveStatus = 'LATE_REVISION';
          }
        }
        const qualityCodes = safeQualityCodes(window.quality_codes);
        if (freshness === 'SOURCE_CHANGED_AT_READ') qualityCodes.push('SOURCE_CHANGED_AT_READ');
        items.push({ id: window.id, policy_version: window.policy_version,
          window_start: window.window_start, rule_version: window.rule_version,
          persisted_status: window.status, effective_status: effectiveStatus, freshness,
          quality_codes: qualityCodes, summary: safeSummary(window.summary),
          source_hash: window.source_hash, assessed_at: window.assessed_at,
          last_verified_at: window.last_verified_at });
      }
      return { mode: 'OBSERVE', source: 'REAL_POSTGRESQL_LOCAL_CANDIDATE', as_of,
        coverage_scope: 'BETWEEN_RETURNED_SAME_POLICY_WINDOWS_ONLY',
        coverage_gaps: coverageGaps,
        channel: safeChannel(channelRows[0] ?? null), latest_action: safeLatestAction(latestActions[0] ?? null), items };
    });
  }
}

function safeChannel(value: { status: string; last_reason: string | null; updated_at: Date } | null) {
  if (!value || !['ACTIVE', 'AUTO_PAUSED', 'PROBING', 'RECOVERING', 'MANUAL_HOLD', 'DISABLED'].includes(value.status)) {
    return { status: 'ACTIVE', last_reason: null, updated_at: null };
  }
  return { status: value.status, last_reason: value.last_reason && /^[A-Z0-9_]{2,64}$/.test(value.last_reason)
    ? value.last_reason : null, updated_at: value.updated_at };
}

function safeLatestAction(value: { id: string; action_type: string; outcome: string;
  first_window_id: string | null; second_window_id: string | null; created_at: Date } | null) {
  if (!value || !['RULE_AUTO_PAUSE', 'MANUAL_RESUME'].includes(value.action_type) || value.outcome !== 'APPLIED') return null;
  return { id: value.id, action_type: value.action_type, outcome: 'APPLIED',
    first_window_id: value.first_window_id, second_window_id: value.second_window_id, created_at: value.created_at };
}

function safeQualityCodes(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((code): code is string => typeof code === 'string' && /^[A-Z_]{2,64}$/.test(code)).slice(0, 16) : [];
}

function safeSummary(value: Record<string, unknown>): Record<string, unknown> {
  const fields = ['admitted_count', 'idempotency_replay_count', 'replay_ratio', 'gateway_inflight_peak',
    'project_denied_count',
    'confirmed_count', 'confirmed_not_executed_count', 'unknown_or_unfinished_count',
    'known_average_total_tokens', 'confirmed_failure_ratio'];
  const summary = Object.fromEntries(fields.map((field) => {
    const entry = value?.[field];
    return [field, typeof entry === 'number' && Number.isFinite(entry) && entry >= 0 ? entry : null];
  }));
  return { ...summary, fixed_rule: safeFixedRule(value?.fixed_rule) };
}

function safeFixedRule(value: unknown): FixedOnlineRuleResult | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== FIXED_ONLINE_RULE_VERSION ||
      !['INSUFFICIENT_EVIDENCE', 'NO_MATCH', 'OBSERVATION_MATCH'].includes(String(candidate.status))) return null;
  const numeric = (field: string, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): number | null => {
    const entry = candidate[field];
    return typeof entry === 'number' && Number.isFinite(entry) && entry >= minimum && entry <= maximum ? entry : null;
  };
  const admitted = numeric('admitted_count');
  const replays = numeric('replay_count');
  const minimum = numeric('minimum_admitted');
  const failureThreshold = numeric('confirmed_failure_threshold', 0, 1);
  const replayThreshold = numeric('same_key_replay_threshold', 0, 1);
  if (admitted === null || replays === null || minimum === null || failureThreshold === null || replayThreshold === null) return null;
  const failureRatio = numeric('confirmed_failure_ratio', 0, 1);
  const replayRatio = numeric('same_key_replay_ratio', 0, 1);
  const allowedReasons = new Set<string>(FIXED_ONLINE_RULE_REASONS);
  const reasons = Array.isArray(candidate.reasons)
    ? candidate.reasons.filter((reason): reason is string => typeof reason === 'string' && allowedReasons.has(reason)).slice(0, 8)
    : [];
  return { version: FIXED_ONLINE_RULE_VERSION,
    status: candidate.status as FixedOnlineRuleResult['status'], reasons,
    admitted_count: admitted, replay_count: replays,
    confirmed_failure_ratio: failureRatio, same_key_replay_ratio: replayRatio,
    minimum_admitted: minimum, confirmed_failure_threshold: failureThreshold,
    same_key_replay_threshold: replayThreshold };
}
