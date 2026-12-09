import { describe, expect, it } from 'vitest';
import { projectOnlineWindow, type OnlineWindowSourceRow } from './online-rule-window.js';

const admitted = (id: string, state = 'EXECUTION_CONFIRMED', tokens: number | null = 3, inflight: number | null = 1): OnlineWindowSourceRow => ({
  id, kind: 'ADMITTED', gateway_request_id: `request-${id}`, gateway_inflight: inflight,
  state, usage: tokens === null ? null : { total_tokens: tokens },
});

describe('online observer window projection', () => {
  it('produces the same complete non-actioning summary regardless of event order', () => {
    const rows: OnlineWindowSourceRow[] = [admitted('b', 'EXECUTION_CONFIRMED', 7, 2),
      { ...admitted('r'), id: 'r', kind: 'IDEMPOTENCY_REPLAY', gateway_request_id: 'request-a', gateway_inflight: null },
      admitted('a', 'EXECUTION_CONFIRMED', 3, 1)];
    const result = projectOnlineWindow(rows);
    expect(result.status).toBe('COMPLETE');
    expect(result.summary).toMatchObject({ admitted_count: 2, idempotency_replay_count: 1,
      gateway_inflight_peak: 2, known_average_total_tokens: 5, decision: 'OBSERVATION_ONLY' });
    expect(result.summary).not.toHaveProperty('alert');
    expect(projectOnlineWindow([...rows].reverse()).sourceHash).toBe(result.sourceHash);
  });

  it('does not launder unknown outcomes or missing usage into healthy zeros', () => {
    const result = projectOnlineWindow([admitted('a', 'EXECUTION_UNKNOWN', null), admitted('b', 'EXECUTION_CONFIRMED', null)]);
    expect(result.status).toBe('INSUFFICIENT_EVIDENCE');
    expect(result.qualityCodes).toEqual(expect.arrayContaining(['UNKNOWN_OUTCOME', 'MISSING_USAGE']));
    expect(result.summary).toMatchObject({ known_average_total_tokens: null, confirmed_failure_ratio: null,
      decision: 'INSUFFICIENT_EVIDENCE' });
  });

  it('closes a confirmed-failure window without inventing token usage', () => {
    const failures = Array.from({ length: 10 }, (_, index) => admitted(`failed-${index}`, 'CONFIRMED_NOT_EXECUTED', null));
    expect(projectOnlineWindow([admitted('ok', 'EXECUTION_CONFIRMED', 7), ...failures]).summary.known_average_total_tokens).toBe(7);
    const replays = [0, 1].map((index) => ({ ...admitted(`replay-${index}`), id: `replay-event-${index}`,
      kind: 'IDEMPOTENCY_REPLAY' as const, gateway_request_id: `request-failed-${index}`, gateway_inflight: null }));
    const result = projectOnlineWindow([...failures, ...replays]);
    expect(result.status).toBe('COMPLETE');
    expect(result.qualityCodes).toEqual([]);
    expect(result.summary).toMatchObject({ decision: 'OBSERVATION_ONLY', known_average_total_tokens: null, fixed_rule: {
      version: 'fixed-online-v1', status: 'OBSERVATION_MATCH', confirmed_failure_ratio: 1,
    } });
  });

  it('counts policy denials separately and includes their audit source in the stable hash', () => {
    const denial: OnlineWindowSourceRow = { id: 'denied-a', kind: 'PROJECT_DENIED', gateway_request_id: null,
      audit_event_id: 'audit-a', denial_code: 'POLICY_DENIED', gateway_inflight: null, state: null, usage: null };
    const mixed = projectOnlineWindow([admitted('allowed'), denial]);
    expect(mixed.summary).toMatchObject({ admitted_count: 1, project_denied_count: 1, confirmed_failure_ratio: 0 });
    expect(mixed.status).toBe('COMPLETE');
    expect(projectOnlineWindow([admitted('allowed')]).sourceHash).not.toBe(mixed.sourceHash);
    expect(projectOnlineWindow([{ ...denial, audit_event_id: null }]).qualityCodes).toContain('MISSING_DENIAL_AUDIT');
  });

  it('separates replay-only windows and duplicate admissions from a complete verdict', () => {
    expect(projectOnlineWindow([{ ...admitted('a'), kind: 'IDEMPOTENCY_REPLAY' }]).qualityCodes).toContain('NO_ADMISSIONS');
    expect(projectOnlineWindow([admitted('a'), { ...admitted('a'), id: 'b' }]).qualityCodes).toContain('DUPLICATE_ADMISSION');
  });

  it('does not expose an invalid inflight peak as a valid capacity signal', () => {
    const result = projectOnlineWindow([admitted('a', 'EXECUTION_CONFIRMED', 3, 0)]);
    expect(result.status).toBe('INSUFFICIENT_EVIDENCE');
    expect(result.qualityCodes).toContain('MISSING_INFLIGHT');
    expect(result.summary.gateway_inflight_peak).toBeNull();
  });
});
