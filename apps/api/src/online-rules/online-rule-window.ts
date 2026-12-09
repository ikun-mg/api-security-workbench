import { createHash } from 'node:crypto';
import { evaluateFixedOnlineRule } from './online-fixed-rule.js';

export interface OnlineWindowSourceRow {
  id: string;
  kind: 'ADMITTED' | 'IDEMPOTENCY_REPLAY' | 'PROJECT_DENIED';
  gateway_request_id: string | null;
  audit_event_id?: string | null;
  denial_code?: string | null;
  gateway_inflight: number | null;
  state: string | null;
  usage: Record<string, unknown> | null;
}

export interface OnlineWindowProjection {
  status: 'COMPLETE' | 'INSUFFICIENT_EVIDENCE';
  summary: Record<string, unknown>;
  qualityCodes: string[];
  sourceHash: string;
}

/** Deterministic, non-actioning projection; it never substitutes missing usage or outcomes with zero. */
export function projectOnlineWindow(rows: OnlineWindowSourceRow[]): OnlineWindowProjection {
  const sorted = [...rows].sort((left, right) => left.id.localeCompare(right.id));
  const admitted = sorted.filter((row) => row.kind === 'ADMITTED');
  const replayCount = sorted.filter((row) => row.kind === 'IDEMPOTENCY_REPLAY').length;
  const denied = sorted.filter((row) => row.kind === 'PROJECT_DENIED');
  const qualityCodes: string[] = [];
  if (admitted.length === 0) qualityCodes.push('NO_ADMISSIONS');
  if (denied.some((row) => !row.audit_event_id || !row.denial_code)) qualityCodes.push('MISSING_DENIAL_AUDIT');
  const uniqueAdmissions = new Set(admitted.map((row) => row.gateway_request_id));
  if (uniqueAdmissions.size !== admitted.length) qualityCodes.push('DUPLICATE_ADMISSION');

  let confirmedCount = 0;
  let notExecutedCount = 0;
  let unknownCount = 0;
  let knownTotalTokens = 0;
  let knownUsageCount = 0;
  for (const row of admitted) {
    if (row.state === 'EXECUTION_CONFIRMED') {
      confirmedCount++;
      const tokens = row.usage?.total_tokens;
      if (typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0) {
        knownUsageCount++;
        knownTotalTokens += tokens;
      } else if (!qualityCodes.includes('MISSING_USAGE')) qualityCodes.push('MISSING_USAGE');
    } else if (row.state === 'CONFIRMED_NOT_EXECUTED') {
      notExecutedCount++;
    } else {
      unknownCount++;
      if (!qualityCodes.includes('MISSING_USAGE')) qualityCodes.push('MISSING_USAGE');
      if (!qualityCodes.includes('UNKNOWN_OUTCOME')) qualityCodes.push('UNKNOWN_OUTCOME');
    }
    if (row.gateway_inflight === null || !Number.isSafeInteger(row.gateway_inflight) || row.gateway_inflight < 1) {
      if (!qualityCodes.includes('MISSING_INFLIGHT')) qualityCodes.push('MISSING_INFLIGHT');
    }
  }

  const gatewayInflightPeak = admitted.every((row) => row.gateway_inflight !== null && Number.isSafeInteger(row.gateway_inflight) && row.gateway_inflight >= 1)
    && admitted.length > 0 ? Math.max(...admitted.map((row) => row.gateway_inflight!)) : null;
  const complete = qualityCodes.length === 0;
  const fixedRule = evaluateFixedOnlineRule({ admittedCount: admitted.length, replayCount,
    confirmedNotExecutedCount: notExecutedCount, unknownCount,
    duplicateAdmissions: qualityCodes.includes('DUPLICATE_ADMISSION') });
  const summary = {
    admitted_count: admitted.length,
    project_denied_count: denied.length,
    idempotency_replay_count: replayCount,
    replay_ratio: admitted.length + replayCount > 0 ? replayCount / (admitted.length + replayCount) : null,
    gateway_inflight_peak: gatewayInflightPeak,
    confirmed_count: confirmedCount,
    confirmed_not_executed_count: notExecutedCount,
    unknown_or_unfinished_count: unknownCount,
    known_average_total_tokens: complete && knownUsageCount > 0 ? knownTotalTokens / knownUsageCount : null,
    confirmed_failure_ratio: unknownCount === 0 && admitted.length > 0 ? notExecutedCount / admitted.length : null,
    fixed_rule: fixedRule,
    limitations: ['REPLAY_NOT_ALL_RETRIES', 'INFLIGHT_NOT_UPSTREAM_CONCURRENCY', 'BATCH_AUTH_UNAVAILABLE'],
    decision: complete ? 'OBSERVATION_ONLY' : 'INSUFFICIENT_EVIDENCE',
  };
  const sourceFacts = sorted.map((row) => ({ id: row.id, kind: row.kind, request: row.gateway_request_id,
    audit: row.audit_event_id ?? null, denial: row.denial_code ?? null,
    inflight: row.gateway_inflight, state: row.state, tokens: row.usage?.total_tokens ?? null }));
  const sourceHash = createHash('sha256').update(JSON.stringify(sourceFacts)).digest('hex');
  return { status: complete ? 'COMPLETE' : 'INSUFFICIENT_EVIDENCE', summary, qualityCodes, sourceHash };
}
