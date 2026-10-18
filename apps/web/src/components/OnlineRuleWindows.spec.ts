import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OnlineRuleWindows from './OnlineRuleWindows.vue';

const projectA = '11111111-1111-4111-8111-111111111111';
const projectB = '22222222-2222-4222-8222-222222222222';
const row = { id: 'window-1', policy_version: 1, window_start: '2026-10-17T00:00:00Z', rule_version: 'online-observer-v0',
  persisted_status: 'COMPLETE', effective_status: 'LATE_REVISION', freshness: 'SOURCE_CHANGED_AT_READ',
  quality_codes: ['SOURCE_CHANGED_AT_READ'], summary: { admitted_count: 1, idempotency_replay_count: 0,
    unknown_or_unfinished_count: 0, gateway_inflight_peak: 1, fixed_rule: {
      version: 'fixed-online-v1', status: 'OBSERVATION_MATCH', reasons: ['FAILURE_REPLAY_COMBINATION_MATCH'],
      admitted_count: 10, replay_count: 2, confirmed_failure_ratio: 0.2, same_key_replay_ratio: 2 / 12,
      minimum_admitted: 10, confirmed_failure_threshold: 0.2, same_key_replay_threshold: 0.15,
    } }, source_hash: 'a'.repeat(64),
  assessed_at: '2026-10-17T00:03:00Z', last_verified_at: null };
let calls: string[];
let responses: Record<string, Response>;

function mountPanel(role = 'PROJECT_OWNER', projectId = projectA) {
  return mount(OnlineRuleWindows, { props: { sessionToken: 'usr_fixture', projectId,
    systemRole: 'NONE', projectRole: role } });
}

beforeEach(() => {
  calls = [];
  responses = {
    [projectA]: Response.json({ mode: 'OBSERVE', source: 'REAL_POSTGRESQL_LOCAL_CANDIDATE',
      as_of: '2026-10-17T00:04:00Z',
      channel: { status: 'AUTO_PAUSED', last_reason: 'ONLINE_FIXED_RULE_CONFIRMED', updated_at: '2026-10-17T00:04:00Z' },
      latest_action: { id: 'action-1', action_type: 'RULE_AUTO_PAUSE', outcome: 'APPLIED',
        first_window_id: 'window-0', second_window_id: 'window-1', created_at: '2026-10-17T00:04:00Z' }, items: [row] }),
    [projectB]: Response.json({ mode: 'DISABLED', source: 'CONFIG', as_of: null, items: [] }),
  };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    calls.push(path);
    return responses[path.includes(projectB) ? projectB : projectA]!;
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('online window workbench', () => {
  it('renders source-changed, the actual rule pause and its manual-only recovery boundary', async () => {
    const wrapper = mountPanel();
    await flushPromises();
    expect(wrapper.text()).toContain('原结论失效');
    expect(wrapper.text()).toContain('SOURCE_CHANGED_AT_READ');
    expect(wrapper.text()).toContain('组合规则观察命中');
    expect(wrapper.text()).toContain('当前通道已由双窗口固定规则暂停');
    expect(wrapper.text()).toContain('不会自动探测或自动恢复');
    expect(wrapper.text()).toContain('规则双窗自动暂停');
    expect(wrapper.text()).not.toContain('TP');
  });

  it('does not fetch security windows for ordinary members', async () => {
    const wrapper = mountPanel('PROJECT_MEMBER');
    await flushPromises();
    expect(calls).toHaveLength(0);
    expect(wrapper.text()).toContain('无权查看');
  });

  it('shows missing minute ranges as unobserved coverage, not a fixed-rule result', async () => {
    responses[projectA] = Response.json({ mode: 'OBSERVE', source: 'REAL_POSTGRESQL_LOCAL_CANDIDATE',
      as_of: '2026-10-17T00:04:00Z', coverage_scope: 'BETWEEN_RETURNED_SAME_POLICY_WINDOWS_ONLY',
      coverage_gaps: [{ policy_version: 1, from_inclusive: '2026-10-17T00:01:00Z',
        until_exclusive: '2026-10-17T00:03:00Z', missing_minutes: 2,
        reason: 'NO_WINDOW_RECORD_BETWEEN_OBSERVED_WINDOWS' }], items: [row] });
    const wrapper = mountPanel();
    await flushPromises();
    expect(wrapper.get('[aria-label="在线观察缺口"]').text()).toContain('缺 2 分钟');
    expect(wrapper.get('[aria-label="在线观察缺口"]').text()).toContain('无法判断当时有无调用');
    expect(wrapper.get('[aria-label="在线观察缺口"]').text()).not.toContain('规则观察命中');
    expect(wrapper.get('[aria-label="在线观察缺口"]').text()).toContain('仅本次读取推断');
  });

  it('labels only an independently recorded, timestamped gap as persisted evidence', async () => {
    responses[projectA] = Response.json({ mode: 'OBSERVE', source: 'REAL_POSTGRESQL_LOCAL_CANDIDATE',
      as_of: '2026-10-17T00:04:00Z', coverage_scope: 'BETWEEN_RETURNED_SAME_POLICY_WINDOWS_ONLY',
      coverage_gaps: [{ policy_version: 1, from_inclusive: '2026-10-17T00:01:00Z',
        until_exclusive: '2026-10-17T00:03:00Z', missing_minutes: 2,
        reason: 'NO_WINDOW_RECORD_BETWEEN_OBSERVED_WINDOWS', evidence_state: 'PERSISTED_UNOBSERVED',
        detected_at: '2026-10-17T00:05:00Z' }], items: [row] });
    const wrapper = mountPanel();
    await flushPromises();
    expect(wrapper.get('[aria-label="在线观察缺口"]').text()).toContain('持久缺口记录于');
  });

  it('rejects a claimed persisted gap without a valid detection timestamp', async () => {
    responses[projectA] = Response.json({ mode: 'OBSERVE', source: 'REAL_POSTGRESQL_LOCAL_CANDIDATE',
      as_of: '2026-10-17T00:04:00Z', coverage_scope: 'BETWEEN_RETURNED_SAME_POLICY_WINDOWS_ONLY',
      coverage_gaps: [{ policy_version: 1, from_inclusive: '2026-10-17T00:01:00Z',
        until_exclusive: '2026-10-17T00:03:00Z', missing_minutes: 2,
        reason: 'NO_WINDOW_RECORD_BETWEEN_OBSERVED_WINDOWS', evidence_state: 'PERSISTED_UNOBSERVED',
        detected_at: null }], items: [row] });
    const wrapper = mountPanel();
    await flushPromises();
    expect(wrapper.text()).toContain('在线观察缺口格式错误');
  });

  it('rejects malformed gap lengths rather than displaying false coverage', async () => {
    responses[projectA] = Response.json({ mode: 'OBSERVE', source: 'REAL_POSTGRESQL_LOCAL_CANDIDATE',
      as_of: '2026-10-17T00:04:00Z', coverage_scope: 'BETWEEN_RETURNED_SAME_POLICY_WINDOWS_ONLY',
      coverage_gaps: [{ policy_version: 1, from_inclusive: '2026-10-17T00:01:00Z',
        until_exclusive: '2026-10-17T00:03:00Z', missing_minutes: 1,
        reason: 'NO_WINDOW_RECORD_BETWEEN_OBSERVED_WINDOWS' }], items: [row] });
    const wrapper = mountPanel();
    await flushPromises();
    expect(wrapper.text()).toContain('在线观察缺口格式错误');
    expect(wrapper.text()).not.toContain('原结论失效');
  });

  it('does not describe an unassessed open window as having no missing fields', async () => {
    responses[projectA] = Response.json({ mode: 'OBSERVE', source: 'REAL_POSTGRESQL_LOCAL_CANDIDATE',
      as_of: '2026-10-17T00:04:00Z', coverage_gaps: [],
      items: [{ ...row, persisted_status: 'OPEN', effective_status: 'OPEN',
        freshness: 'NOT_ASSESSED', quality_codes: [], assessed_at: null, source_hash: null }] });
    const wrapper = mountPanel();
    await flushPromises();
    expect(wrapper.text()).toContain('尚未评估，不能据此认定字段完整');
    expect(wrapper.text()).not.toContain('无已记录缺项');
  });

  it('clears the prior project immediately on switch and shows disabled separately from no anomaly', async () => {
    const wrapper = mountPanel();
    await flushPromises();
    expect(wrapper.text()).toContain('原结论失效');
    await wrapper.setProps({ projectId: projectB });
    expect(wrapper.text()).not.toContain('原结论失效');
    await flushPromises();
    expect(wrapper.text()).toContain('未开启在线观察');
  });

  it('does not retain prior rows after a failed refresh', async () => {
    const wrapper = mountPanel();
    await flushPromises();
    responses[projectA] = Response.json({ code: 'ERROR' }, { status: 503 });
    await wrapper.get('button').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('读取失败');
    expect(wrapper.text()).not.toContain('原结论失效');
  });
});
