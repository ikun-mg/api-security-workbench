import { afterEach, describe, expect, it, vi } from 'vitest';
import { projectOnlineWindow } from './online-rule-window.js';
import { OnlineRuleReadService } from './online-rule-read.service.js';

const projectId = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';
const context = { user: { id: 'user-one' }, session: {} } as never;
const source = [{ id: '33333333-3333-4333-8333-333333333333', kind: 'ADMITTED' as const,
  gateway_request_id: requestId, gateway_inflight: 1, state: 'EXECUTION_CONFIRMED', usage: { total_tokens: 5 } }];
const checkedAt = new Date('2026-10-17T00:00:00.000Z');

function fixture(status: string, hash: string | null, sourceRows = source, windowStarts = [checkedAt], gapRecords: unknown[] = []) {
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.startsWith('SELECT transaction_timestamp()')) return [{ as_of: checkedAt }];
    if (sql.includes('FROM channel_states')) return [{ status: 'AUTO_PAUSED', last_reason: 'ONLINE_FIXED_RULE_CONFIRMED', updated_at: checkedAt }];
    if (sql.includes('FROM online_rule_actions')) return [{ id: 'action-one', action_type: 'RULE_AUTO_PAUSE',
      outcome: 'APPLIED', first_window_id: 'window-zero', second_window_id: 'window-one', created_at: checkedAt }];
    if (sql.includes('FROM online_rule_windows w')) {
      expect(params).toEqual([projectId, 10]);
      const fixedRule = projectOnlineWindow(sourceRows).summary.fixed_rule as Record<string, unknown>;
      return windowStarts.map((windowStart, index) => ({ id: `window-${index}`, project_id: projectId,
        policy_version_id: 'policy-one', policy_version: 1,
        window_start: windowStart, rule_version: 'online-observer-v0', status,
        summary: { ...projectOnlineWindow(sourceRows).summary,
          fixed_rule: { ...fixedRule, untrusted: '<img src=x onerror=alert(1)>',
            reasons: [...(fixedRule.reasons as string[]), '<script>'] },
          input: 'secret-must-not-leak' },
        quality_codes: ['MISSING_USAGE', '<img src=x onerror=alert(1)>'], source_hash: hash,
        assessed_at: checkedAt, last_verified_at: null }));
    }
    if (sql.includes('FROM online_observation_gaps')) return gapRecords;
    if (sql.includes('FROM online_rule_events e')) {
      expect(params?.slice(0, 2)).toEqual([projectId, 'policy-one']);
      return sourceRows;
    }
    throw new Error('unexpected query');
  });
  const transaction = vi.fn(async (_isolation: string, action: (manager: { query: typeof query }) => unknown) => action({ query }));
  const authorizeSecurityRead = vi.fn(async () => {});
  const service = new OnlineRuleReadService({ transaction } as never, { authorizeSecurityRead } as never);
  return { service, query, transaction, authorizeSecurityRead };
}

afterEach(() => { vi.unstubAllEnvs(); });

describe('online observer read boundary', () => {
  it('authorizes before disabled-mode response without touching unmigrated window tables', async () => {
    vi.stubEnv('ONLINE_RULE_MODE', 'disabled');
    const f = fixture('COMPLETE', null);
    const result = await f.service.list(context, projectId, 10, requestId);
    expect(result).toEqual({ mode: 'DISABLED', source: 'CONFIG', as_of: null, coverage_gaps: [], items: [] });
    expect(f.authorizeSecurityRead).toHaveBeenCalledWith(context, projectId, requestId);
    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('does not reveal mode or rows when project security-read authorization fails', async () => {
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    const f = fixture('COMPLETE', null);
    f.authorizeSecurityRead.mockRejectedValueOnce(new Error('not found'));
    await expect(f.service.list(context, projectId, 10, requestId)).rejects.toThrow('not found');
    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('downgrades stale persisted COMPLETE at read and strips non-allowlisted data', async () => {
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    const f = fixture('COMPLETE', '0'.repeat(64));
    const result = await f.service.list(context, projectId, 10, requestId);
    expect(f.transaction).toHaveBeenCalledWith('REPEATABLE READ', expect.any(Function));
    expect(result.items[0]).toMatchObject({ persisted_status: 'COMPLETE', effective_status: 'LATE_REVISION',
      freshness: 'SOURCE_CHANGED_AT_READ', quality_codes: ['MISSING_USAGE', 'SOURCE_CHANGED_AT_READ'] });
    expect(JSON.stringify(result)).not.toContain('secret-must-not-leak');
    expect(JSON.stringify(result)).not.toContain('<img');
    expect(result.items[0]?.summary.fixed_rule).not.toHaveProperty('untrusted');
    expect(result.items[0]?.summary.fixed_rule).not.toMatchObject({ reasons: expect.arrayContaining(['<script>']) });
  });

  it('calls matching evidence complete only as of the database snapshot', async () => {
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    const f = fixture('COMPLETE', projectOnlineWindow(source).sourceHash);
    const result = await f.service.list(context, projectId, 10, requestId);
    expect(result).toMatchObject({ mode: 'OBSERVE', as_of: checkedAt,
      items: [{ effective_status: 'COMPLETE', freshness: 'MATCH_AT_READ' }] });
  });

  it('returns a bounded unobserved interval without creating a fake window or changing verdicts', async () => {
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    const f = fixture('OPEN', null, source, [new Date('2026-10-17T00:04:00Z'), checkedAt]);
    const result = await f.service.list(context, projectId, 10, requestId);
    expect(result.items).toHaveLength(2);
    expect(result.items.every(item => item.effective_status === 'OPEN')).toBe(true);
    expect(result.coverage_gaps).toEqual([{ policy_version: 1,
      from_inclusive: new Date('2026-10-17T00:01:00Z'), until_exclusive: new Date('2026-10-17T00:04:00Z'),
      missing_minutes: 3, reason: 'NO_WINDOW_RECORD_BETWEEN_OBSERVED_WINDOWS',
      evidence_state: 'READ_DERIVED_UNOBSERVED', detected_at: null }]);
    expect(f.query.mock.calls.some(([sql]) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql))).toBe(false);
  });

  it('credits persisted evidence only when exact adjacent anchors and interval still match', async () => {
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    const newer = new Date('2026-10-17T00:04:00Z');
    const record = { older_window_id: 'window-1', newer_window_id: 'window-0',
      from_inclusive: new Date('2026-10-17T00:01:00Z'), until_exclusive: newer,
      detected_at: new Date('2026-10-17T00:05:00Z') };
    const f = fixture('OPEN', null, source, [newer, checkedAt], [record]);
    const result = await f.service.list(context, projectId, 10, requestId);
    expect(result.coverage_gaps[0]).toMatchObject({ evidence_state: 'PERSISTED_UNOBSERVED',
      detected_at: record.detected_at });
    const stale = fixture('OPEN', null, source, [newer, checkedAt],
      [{ ...record, newer_window_id: 'different-window' }]);
    const staleResult = await stale.service.list(context, projectId, 10, requestId);
    expect(staleResult.coverage_gaps[0]).toMatchObject({ evidence_state: 'READ_DERIVED_UNOBSERVED',
      detected_at: null });
  });

  it('rechecks the audit-backed denial source used by the Worker', async () => {
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    const denial = { id: 'denied-one', kind: 'PROJECT_DENIED' as const, gateway_request_id: null,
      audit_event_id: 'audit-one', denial_code: 'POLICY_DENIED', gateway_inflight: null, state: null, usage: null };
    const rows = [...source, denial];
    const f = fixture('COMPLETE', projectOnlineWindow(rows).sourceHash, rows);
    const result = await f.service.list(context, projectId, 10, requestId);
    expect(result.items[0]).toMatchObject({ effective_status: 'COMPLETE', freshness: 'MATCH_AT_READ',
      summary: { project_denied_count: 1 } });
  });

  it.each(['OPEN', 'LATE_REVISION'])('never upgrades an already %s window', async (status) => {
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    const f = fixture(status, projectOnlineWindow(source).sourceHash);
    const result = await f.service.list(context, projectId, 10, requestId);
    expect(result.items[0]?.effective_status).toBe(status);
    expect(f.query.mock.calls.filter(([sql]) => sql.includes('FROM online_rule_events e'))).toHaveLength(0);
  });

  it('rejects unbounded pagination and propagates database faults instead of returning a healthy empty list', async () => {
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    const f = fixture('COMPLETE', null);
    await expect(f.service.list(context, projectId, 21, requestId)).rejects.toThrow('limit');
    f.transaction.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(f.service.list(context, projectId, 10, requestId)).rejects.toThrow('database unavailable');
  });
});
