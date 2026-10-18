import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from 'typeorm';
import { AuditEventEntity, GatewayRequestEntity } from '../access/access.entities.js';
import { appendAdmissionEvent, appendProjectDeniedEvent } from './online-rule-events.js';

afterEach(() => vi.unstubAllEnvs());

function fixture() {
  const events = new Map<string, Record<string, unknown>>();
  const query = vi.fn(async (sql: string, values: unknown[] = []): Promise<unknown> => {
    if (sql.startsWith('INSERT INTO online_rule_events')) {
      const key = String(values[1]);
      if (events.has(key)) return [];
      const row = { id: values[0], project_id: values[2], gateway_request_id: values[3],
        entry_request_id: values[4], policy_version_id: values[5], kind: values[7],
        window_start: new Date('2026-10-17T00:00:00Z') };
      events.set(key, row);
      return [row];
    }
    if (sql.startsWith('SELECT id,project_id')) return [events.get(String(values[0]))].filter(Boolean);
    if (sql.startsWith('INSERT INTO online_rule_windows')) return [];
    if (sql.startsWith('SELECT id FROM online_rule_windows')) return [{ id: 'window-one' }];
    if (sql.startsWith('UPDATE online_observation_gaps')) return [[], 0];
    if (sql.startsWith('UPDATE online_rule_windows')) return [[], 0];
    throw new Error('unexpected_sql');
  });
  const manager = { query } as unknown as EntityManager;
  const request = Object.assign(new GatewayRequestEntity(), {
    id: '11111111-1111-4111-8111-111111111111', projectId: '22222222-2222-4222-8222-222222222222',
    policyVersionId: '33333333-3333-4333-8333-333333333333', policyVersion: 4,
    requestDigest: 'a'.repeat(64), idempotencyKey: 'do-not-persist', outputText: 'private text',
  });
  return { query, events, manager, request };
}

describe('online rule admission events', () => {
  it('does nothing unless observe mode is explicit', async () => {
    const f = fixture();
    vi.stubEnv('ONLINE_RULE_MODE', 'disabled');
    await appendAdmissionEvent(f.manager, f.request, 'entry-a', 'ADMITTED', 2);
    expect(f.query).not.toHaveBeenCalled();
  });

  it('writes only project-scoped non-secret facts and prebuilds a window', async () => {
    const f = fixture();
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    await appendAdmissionEvent(f.manager, f.request, 'entry-a', 'ADMITTED', 2);
    await appendAdmissionEvent(f.manager, f.request, 'entry-b', 'IDEMPOTENCY_REPLAY');
    expect([...f.events.keys()]).toEqual([`admit:${f.request.id}`, `replay:${f.request.id}:entry-b`]);
    expect(f.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO online_rule_windows'))).toHaveLength(2);
    expect(f.query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE online_rule_windows'))).toHaveLength(2);
    expect(f.query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE online_observation_gaps'))).toHaveLength(2);
    expect(JSON.stringify(f.query.mock.calls)).not.toContain('private text');
    expect(JSON.stringify(f.query.mock.calls)).not.toContain('do-not-persist');
  });

  it('accepts a duplicate entry ID for the same original replay without double-counting', async () => {
    const f = fixture();
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    await appendAdmissionEvent(f.manager, f.request, 'same-entry', 'IDEMPOTENCY_REPLAY');
    await appendAdmissionEvent(f.manager, f.request, 'same-entry', 'IDEMPOTENCY_REPLAY');
    expect(f.events.size).toBe(1);
    expect(f.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO online_rule_windows'))).toHaveLength(1);
  });

  it('rejects a conflicting operation binding rather than laundering it as a replay', async () => {
    const f = fixture();
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    await appendAdmissionEvent(f.manager, f.request, 'entry-a', 'ADMITTED', 1);
    await expect(appendAdmissionEvent(f.manager, f.request, 'entry-b', 'ADMITTED', 1))
      .rejects.toThrow('online_event_operation_conflict');
  });

  it('fails admission when the atomic event insert fails', async () => {
    const f = fixture();
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    f.query.mockRejectedValueOnce(new Error('write failed'));
    await expect(appendAdmissionEvent(f.manager, f.request, 'entry-a', 'ADMITTED', 1)).rejects.toThrow('write failed');
  });
});

describe('online project-denied events', () => {
  it('binds a policy denial to its append-only audit row and prebuilds the same policy window', async () => {
    const query = vi.fn(async (sql: string, values: unknown[] = []): Promise<unknown> => {
      if (sql.startsWith('INSERT INTO online_rule_events')) return [{ id: values[0], project_id: values[2],
        audit_event_id: values[3], entry_request_id: values[4], policy_version_id: values[5], kind: 'PROJECT_DENIED',
        window_start: new Date('2026-10-17T00:00:00Z') }];
      if (sql.startsWith('INSERT INTO online_rule_windows')) return [];
      if (sql.startsWith('SELECT id FROM online_rule_windows')) return [{ id: 'window-one' }];
      if (sql.startsWith('UPDATE online_observation_gaps')) return [[], 0];
      if (sql.startsWith('UPDATE online_rule_windows')) return [[], 0];
      throw new Error('unexpected_sql');
    });
    const manager = { query } as unknown as EntityManager;
    const audit = Object.assign(new AuditEventEntity(), {
      id: 'audit-one', projectId: 'project-one', requestId: 'entry-one', action: 'GATEWAY_REQUEST',
      outcome: 'DENIED', metadata: { code: 'POLICY_DENIED' }, createdAt: new Date('2026-10-17T00:00:01Z'),
    });
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    await appendProjectDeniedEvent(manager, audit, { id: 'policy-one', version: 7 });
    expect(query.mock.calls[0]?.[0]).toContain('audit_event_id');
    expect(query.mock.calls[0]?.[1]).toContain('deny:audit-one');
    expect(query.mock.calls[0]?.[1]).toContain('policy-one');
    expect(query.mock.calls[0]?.[1]).not.toContain('POLICY_DENIED');
    expect(query.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO online_rule_windows'))).toBe(true);
    expect(query.mock.calls.some(([sql]) => sql.startsWith('UPDATE online_rule_windows'))).toBe(true);
  });

  it('does not coerce other audited denials into the policy-denial signal', async () => {
    const query = vi.fn();
    const audit = { id: 'audit-one', projectId: 'project-one', requestId: 'entry-one', action: 'GATEWAY_REQUEST',
      outcome: 'DENIED', metadata: { code: 'EXECUTION_UNKNOWN' } } as never;
    vi.stubEnv('ONLINE_RULE_MODE', 'observe');
    await appendProjectDeniedEvent({ query } as never, audit, { id: 'policy-one', version: 7 });
    expect(query).not.toHaveBeenCalled();
  });
});
