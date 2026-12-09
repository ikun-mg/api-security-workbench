import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RuleEvaluation from './RuleEvaluation.vue';
vi.mock('./DataChart.vue', () => ({ default: { props: ['option', 'label'], template: '<div role="figure" :aria-label="label" />' } }));

const scenarioNames = {
  normal: '正常调用', rule_violation: '明确违反规则', slow_growth: '缓慢增长等行为异常',
  retry_outage: '重试风暴和上游故障', legitimate_batch: '合法批量任务等正常业务变化',
};
function metrics(tp: number, fp: number, tn: number, fn: number) {
  return { tp, fp, tn, fn, recall: tp + fn ? tp / (tp + fn) : null, false_positive_rate: fp + tn ? fp / (fp + tn) : null,
    precision: tp + fp ? tp / (tp + fp) : null, p95_decision_ms: 0.02, event_recall: tp + fn ? tp / (tp + fn) : null, median_detection_delay_windows: tp ? 0 : null };
}
function report() {
  const rows = Object.entries(scenarioNames).map(([id, name], index) => ({ id, name, windows: 12,
    metrics: index === 0 ? metrics(0, 1, 11, 0) : index === 4 ? metrics(0, 3, 9, 0) : index === 2 ? metrics(2, 0, 0, 10) : metrics(8, 0, 4, 0) }));
  const policy = { version: 'fixed-v3', config_sha256: 'e'.repeat(64),
    thresholds: { request_count: 100, concurrency: 10, avg_tokens: 10000, failure_ratio: 0.5, retry_ratio: 0.6 },
    temporal: { growth_recent_windows: 3, growth_reference_windows: 6, growth_count_ratio: 1.4, growth_count_gain: 8,
      growth_tokens_ratio: 1.25, growth_tokens_gain: 25, growth_confirm_windows: 2, growth_hold_windows: 12,
      retry_min_requests: 10, retry_failure_ratio: 0.2, retry_retry_ratio: 0.15, retry_confirm_windows: 2,
      pressure_request_fraction: 0.8, pressure_confirm_windows: 3, batch_healthy_failure_ratio: 0.05, batch_healthy_retry_ratio: 0.05 },
    priority: ['authorization/model', 'hard_threshold', 'retry_combination', 'growth/pressure'] };
  return { schema_version: 3, run_id: 'development_demo-actual-run', created_at: '2026-10-17T09:00:00.000Z', mode: 'development_demo',
    source: 'SYNTHETIC_OFFLINE_REPLAY', dataset_sha256: 'a'.repeat(64), freeze_sha256: 'b'.repeat(64),
    algorithms: [{ id: 'rule', name: '固定规则参考实现', implementation: 'reference', metrics: metrics(18, 4, 28, 10), by_scenario: rows, policy }],
    version_comparison: { baseline: { version: 'fixed-v2', metrics: metrics(18, 4, 28, 10), by_scenario: rows }, candidate_version: 'fixed-v3', same_dataset_sha256: 'a'.repeat(64), predictions_committed_before_reveal: true },
    integrity: { input_hash_verified: true, labels_isolated: true, algorithm_frozen_before_generation: true },
    limitations: ['阈值以下缓慢增长仍可能漏报；合法批量若与固定规则信号重叠仍可能误报。'] };
}
async function load(payload = report()) {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => payload })));
  const wrapper = mount(RuleEvaluation);
  await wrapper.get('[data-testid=load-experiment]').trigger('click');
  await flushPromises();
  return wrapper;
}
function searchReport() {
  const scenarios = ['normal', 'rule_violation', 'slow_growth', 'retry_outage', 'legitimate_batch'];
  const ids = ['v3_baseline', 'growth_moderate', 'growth_recall_oriented', 'growth_conservative'];
  const counts = [1.4, 1.3, 1.2, 1.6], tokenRatios = [1.25, 1.2, 1.1, 1.35];
  return { request_id: 'req-test-001', schema_version: 1, scope: 'FIXED_RULE_DEVELOPMENT_ONLY', run_id: 'soft-optimization-dev-2026-10-17T12-30-00-000Z-a1b2c3d4', evaluated_at: '2026-10-17T12:30:00.000Z', mode: 'search', dataset_count: 5, streams_per_dataset: 40, input_hashes_verified: true, predictions_committed_before_reveal: true, one_method: 'rule', pareto_frontier: ids, candidates: ids.map((id, index) => ({ id, version: 'fixed-v3', config: { growth_count_ratio: counts[index], growth_tokens_ratio: tokenRatios[index] }, metrics: metrics(12, 4, 10, 3), by_scenario: scenarios.map(scenario => ({ scenario, name: scenarioNames[scenario as keyof typeof scenarioNames], metrics: metrics(2, 1, 3, 1) })) })), limitations: ['全部为本轮新生成并揭盲的合成开发数据。'], freeze_sha256: 'f'.repeat(64) };
}

describe('RuleEvaluation public aggregate report', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('does not fetch or invent a result before the user loads a report', () => {
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    const wrapper = mount(RuleEvaluation);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('不会显示预设成绩');
  });

  it('shows actual five-category aggregates, fixed-rule version regression, policy and limits', async () => {
    const wrapper = await load();
    expect(wrapper.text()).toContain('development_demo-actual-run');
    expect(wrapper.get('[aria-label="五类场景固定规则汇总"] tbody').findAll('tr')).toHaveLength(5);
    expect(wrapper.get('[aria-label="五类场景固定规则汇总"]').text()).toContain('重试风暴和上游故障');
    expect(wrapper.get('[aria-label="五类场景固定规则汇总"]').text()).toContain('合法批量任务');
    expect(wrapper.get('[aria-label="固定规则版本回归"] tbody').findAll('tr')).toHaveLength(2);
    expect(wrapper.text()).toContain('仅固定规则方法');
    expect(wrapper.text()).toContain('不属于独立验证');
    expect(wrapper.get('[data-testid=rule-policy]').text()).toContain('最多延续 12 个窗口');
    expect(wrapper.text()).toContain('误报与漏报');
    expect(wrapper.find('[data-testid=experiment-window]').exists()).toBe(false);
    expect(wrapper.find('[data-testid=result-filter]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('seed_commitment');
    expect(vi.mocked(fetch)).toHaveBeenCalledWith('/experiments/latest.json', { cache: 'no-store', credentials: 'same-origin' });
  });

  it('keeps exact tables collapsed, exposes chart figures and switches actual scenario aggregates', async () => {
    const wrapper = await load();
    expect(wrapper.findAll('[role=figure]')).toHaveLength(2);
    expect(wrapper.get('[data-testid=result-tables]').attributes('open')).toBeUndefined();
    expect(wrapper.get('.scenario-reading').text()).toContain('检出 2 · 正常放行 0 · 误报 0 · 漏报 10');
    const buttons = wrapper.findAll('.scenario-switch button');
    await buttons[4].trigger('click');
    expect(buttons[4].attributes('aria-pressed')).toBe('true');
    expect(wrapper.get('.scenario-reading').text()).toContain('检出 0 · 正常放行 9 · 误报 3 · 漏报 0');
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it('shows an explicit missing-report error and no charts for a 404', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    const wrapper = mount(RuleEvaluation);
    await wrapper.get('[data-testid=load-experiment]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[role=alert]').text()).toContain('尚未生成');
    expect(wrapper.find('[role=figure]').exists()).toBe(false);
  });

  it.each([
    ['legacy full report', (data: Record<string, any>) => { data.schema_version = 2; data.timeline = []; }],
    ['per-window truth', (data: Record<string, any>) => { data.timeline = [{ truth: true }]; }],
    ['seed commitment', (data: Record<string, any>) => { data.seed_commitment = 'secret-derived'; }],
    ['second method', (data: Record<string, any>) => { data.algorithms.push({ ...data.algorithms[0], id: 'adaptive' }); }],
    ['missing scenario', (data: Record<string, any>) => { data.algorithms[0].by_scenario.pop(); }],
    ['inconsistent aggregate', (data: Record<string, any>) => { data.algorithms[0].metrics.tp += 1; }],
  ])('rejects unsafe or unsupported report: %s', async (_name, mutate) => {
    const invalid = report() as unknown as Record<string, any>;
    mutate(invalid);
    const wrapper = await load(invalid);
    expect(wrapper.get('[role=alert]').text()).toContain('已拒绝展示');
    expect(wrapper.find('table').exists()).toBe(false);
  });

  it('keeps offline evaluation distinct from live calls and does not label tool attestations as independent audit', async () => {
    const wrapper = await load();
    expect(wrapper.text()).toContain('不是实际 API 调用');
    expect(wrapper.text()).toContain('非独立审计');
    expect(wrapper.text()).toContain('不能据此反推具体样本');
  });

  it('clears the parent session when authenticated search returns 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401 })));
    const wrapper = mount(RuleEvaluation, { props: { sessionToken: 'usr_' + 'x'.repeat(43), canRunDevelopmentSearch: true } });
    await wrapper.get('[data-testid=run-development-search]').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('session-expired')).toHaveLength(1);
  });

  it('offers a development-only search to administrators and renders actual returned aggregates', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => searchReport() })));
    const wrapper = mount(RuleEvaluation, { props: { sessionToken: 'usr_' + 'x'.repeat(43), canRunDevelopmentSearch: true } });
    await wrapper.get('[data-testid=run-development-search]').trigger('click');
    await flushPromises();
    expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/v1/experiments/fixed-rule-search', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ authorization: `Bearer usr_${'x'.repeat(43)}` }) }));
    expect(wrapper.get('[data-testid=development-search-summary] tbody').findAll('tr')).toHaveLength(4);
    expect(wrapper.text()).toContain('已揭盲合成开发数据');
    expect(wrapper.text()).toContain('不存在加权总分或自动冠军');
    expect(wrapper.text()).not.toContain('seed_commitment');
  });

  it('does not offer the search action to other roles and rejects an unsafe API response', async () => {
    const wrapper = mount(RuleEvaluation, { props: { sessionToken: 'usr_' + 'x'.repeat(43), canRunDevelopmentSearch: false } });
    expect(wrapper.find('[data-testid=run-development-search]').exists()).toBe(false);
    const unsafe = searchReport() as unknown as Record<string, any>; unsafe.seed = 'secret';
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => unsafe })));
    const admin = mount(RuleEvaluation, { props: { sessionToken: 'usr_' + 'x'.repeat(43), canRunDevelopmentSearch: true } });
    await admin.get('[data-testid=run-development-search]').trigger('click');
    await flushPromises();
    expect(admin.get('[role=alert]').text()).toContain('已拒绝展示');
    expect(admin.find('[data-testid=development-search-summary]').exists()).toBe(false);
  });
});
