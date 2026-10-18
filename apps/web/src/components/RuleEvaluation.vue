<script setup lang="ts">
import { computed, ref } from 'vue';
import DataChart from './DataChart.vue';
import { scenarioOption, versionOption } from '../visualization/chart-options';
const props = withDefaults(defineProps<{ sessionToken?: string; canRunDevelopmentSearch?: boolean }>(), { sessionToken: '', canRunDevelopmentSearch: false });

type Metrics = {
  tp: number; fp: number; tn: number; fn: number;
  recall: number | null; false_positive_rate: number | null; precision: number | null;
  p95_decision_ms: number | null; event_recall: number | null; median_detection_delay_windows: number | null;
  anomalous_events?: number; detected_events?: number; missed_events?: number;
};
type Scenario = { id: string; name: string; windows: number; metrics: Metrics };
type Policy = { version: 'fixed-v2' | 'fixed-v3'; config_sha256: string; thresholds: Record<string, number>; temporal: Record<string, number>; priority: string[] };
type ExperimentReport = {
  schema_version: 3; run_id: string; created_at: string; mode: 'development_demo' | 'development_validation';
  source: 'SYNTHETIC_OFFLINE_REPLAY'; dataset_sha256: string; freeze_sha256: string;
  algorithms: [{ id: 'rule'; name: string; implementation: 'reference'; metrics: Metrics; by_scenario: Scenario[]; policy: Policy }];
  version_comparison: { baseline: { version: 'fixed-v2'; metrics: Metrics; by_scenario: Scenario[] }; candidate_version: 'fixed-v3'; same_dataset_sha256: string; predictions_committed_before_reveal: true };
  integrity: { input_hash_verified: boolean; labels_isolated: boolean; algorithm_frozen_before_generation: boolean };
  limitations: string[];
};

const report = ref<ExperimentReport | null>(null);
const loading = ref(false);
const searching = ref(false);
const searchResult = ref<SearchResult | null>(null);
const error = ref('');
const searchError = ref('');
type SearchMetrics = { tp: number; fp: number; tn: number; fn: number; recall: number | null; false_positive_rate: number | null; precision: number | null; p95_decision_ms: number | null; event_recall: number | null; median_detection_delay_windows: number | null; anomalous_events?: number; detected_events?: number; missed_events?: number };
type SearchScenario = { scenario: string; name: string; metrics: SearchMetrics };
type SearchCandidate = { id: string; version: string; config: { growth_count_ratio: number; growth_tokens_ratio: number }; metrics: SearchMetrics; by_scenario: SearchScenario[] };
type SearchResult = { request_id: string; schema_version: 1; scope: string; run_id: string; evaluated_at: string; mode: 'search'; dataset_count: number; streams_per_dataset: number; input_hashes_verified: true; predictions_committed_before_reveal: true; one_method: 'rule'; pareto_frontier: string[]; candidates: SearchCandidate[]; limitations: string[]; freeze_sha256: string };
const scenarioIds = ['normal', 'rule_violation', 'slow_growth', 'retry_outage', 'legitimate_batch'];
const scenarioNames: Record<string, string> = {
  normal: '正常调用', rule_violation: '明确违反规则', slow_growth: '缓慢增长等行为异常',
  retry_outage: '重试风暴和上游故障', legitimate_batch: '合法批量任务等正常业务变化',
};
const signalLabels: Record<string, string> = { request_count: '每窗口请求数', concurrency: '并发数', avg_tokens: '平均 Token', failure_ratio: '失败率', retry_ratio: '重试率' };
const temporalLabels: Record<string, string> = {
  growth_recent_windows: '增长近期窗口数', growth_reference_windows: '增长对照窗口数', growth_count_ratio: '请求数增长倍数', growth_count_gain: '请求数最小增量',
  growth_tokens_ratio: 'Token 增长倍数', growth_tokens_gain: 'Token 最小增量', growth_confirm_windows: '增长连续确认窗口数', growth_hold_windows: '增长事件固定锚延续窗口上限',
  retry_min_requests: '重试判定最小请求数', retry_failure_ratio: '重试组合失败率', retry_retry_ratio: '重试组合重试率', retry_confirm_windows: '重试连续确认窗口数',
  pressure_request_fraction: '持续压力请求阈值比例', pressure_confirm_windows: '压力连续确认窗口数',
  batch_healthy_failure_ratio: '健康批量失败率上限', batch_healthy_retry_ratio: '健康批量重试率上限',
};
const priorityIds = ['authorization/model', 'hard_threshold', 'retry_combination', 'growth/pressure'];
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
function exactKeys(value: Record<string, unknown>, keys: string[]) { return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)); }
function validMetrics(value: unknown): value is Metrics {
  if (!isObject(value)) return false;
  const required = ['tp', 'fp', 'tn', 'fn', 'recall', 'false_positive_rate', 'precision', 'p95_decision_ms', 'event_recall', 'median_detection_delay_windows'];
  const optional = ['anomalous_events', 'detected_events', 'missed_events'];
  if (!required.every((key) => Object.hasOwn(value, key)) || Object.keys(value).some((key) => ![...required, ...optional].includes(key))) return false;
  if (!['tp', 'fp', 'tn', 'fn'].every((key) => finite(value[key]) && Number.isSafeInteger(value[key]) && Number(value[key]) >= 0)) return false;
  for (const key of [...required.slice(4), ...optional]) {
    if (!Object.hasOwn(value, key)) continue;
    if (value[key] !== null && (!finite(value[key]) || Number(value[key]) < 0)) return false;
  }
  return ['recall', 'false_positive_rate', 'precision', 'event_recall'].every((key) => value[key] === null || Number(value[key]) <= 1);
}
function validScenarios(value: unknown): value is Scenario[] {
  if (!Array.isArray(value) || value.length !== scenarioIds.length) return false;
  return value.every((row: unknown) => isObject(row) && exactKeys(row, ['id', 'name', 'windows', 'metrics'])
    && typeof row.id === 'string' && scenarioIds.includes(row.id) && row.name === scenarioNames[row.id]
    && finite(row.windows) && Number.isSafeInteger(row.windows) && row.windows > 0 && validMetrics(row.metrics))
    && new Set(value.map((row: Scenario) => row.id)).size === scenarioIds.length;
}
function validPolicy(value: unknown): value is Policy {
  if (!isObject(value) || !exactKeys(value, ['version', 'config_sha256', 'thresholds', 'temporal', 'priority'])
    || !['fixed-v2', 'fixed-v3'].includes(String(value.version)) || !hash(value.config_sha256)
    || !isObject(value.thresholds) || !isObject(value.temporal)) return false;
  const thresholds = value.thresholds, temporal = value.temporal;
  const thresholdKeys = Object.keys(signalLabels);
  const temporalKeys = Object.keys(temporalLabels).filter((key) => key !== 'growth_hold_windows');
  if (value.version === 'fixed-v3') temporalKeys.push('growth_hold_windows');
  if (!exactKeys(thresholds, thresholdKeys) || !Object.values(thresholds).every((item) => finite(item) && item > 0)
    || !exactKeys(temporal, temporalKeys) || !Object.values(temporal).every((item) => finite(item) && item > 0)) return false;
  return Array.isArray(value.priority) && value.priority.length === priorityIds.length && value.priority.every((item, i) => item === priorityIds[i]);
}
function scenarioTotalsMatch(metrics: Metrics, rows: Scenario[]) {
  return (['tp', 'fp', 'tn', 'fn'] as const).every((key) => rows.reduce((sum, row) => sum + row.metrics[key], 0) === metrics[key])
    && rows.reduce((sum, row) => sum + row.windows, 0) === metrics.tp + metrics.fp + metrics.tn + metrics.fn;
}
function validReport(value: unknown): value is ExperimentReport {
  if (!isObject(value) || !exactKeys(value, ['schema_version', 'run_id', 'created_at', 'mode', 'source', 'dataset_sha256', 'freeze_sha256', 'algorithms', 'version_comparison', 'integrity', 'limitations'])
    || value.schema_version !== 3 || !['development_demo', 'development_validation'].includes(String(value.mode))
    || value.source !== 'SYNTHETIC_OFFLINE_REPLAY' || typeof value.run_id !== 'string' || typeof value.created_at !== 'string'
    || !hash(value.dataset_sha256) || !hash(value.freeze_sha256) || !Array.isArray(value.algorithms) || value.algorithms.length !== 1
    || !isObject(value.integrity) || !exactKeys(value.integrity, ['input_hash_verified', 'labels_isolated', 'algorithm_frozen_before_generation'])
    || !Object.values(value.integrity).every((item) => typeof item === 'boolean')
    || !Array.isArray(value.limitations) || !value.limitations.every((item) => typeof item === 'string')) return false;
  const algorithm = value.algorithms[0];
  if (!isObject(algorithm) || !exactKeys(algorithm, ['id', 'name', 'implementation', 'metrics', 'by_scenario', 'policy'])
    || algorithm.id !== 'rule' || algorithm.implementation !== 'reference' || typeof algorithm.name !== 'string'
    || !validMetrics(algorithm.metrics) || !validScenarios(algorithm.by_scenario) || !validPolicy(algorithm.policy)) return false;
  const comparison = value.version_comparison;
  const comparisonValid = isObject(comparison) && exactKeys(comparison, ['baseline', 'candidate_version', 'same_dataset_sha256', 'predictions_committed_before_reveal'])
    && comparison.candidate_version === 'fixed-v3' && comparison.same_dataset_sha256 === value.dataset_sha256
    && comparison.predictions_committed_before_reveal === true && isObject(comparison.baseline)
    && exactKeys(comparison.baseline, ['version', 'metrics', 'by_scenario']) && comparison.baseline.version === 'fixed-v2'
    && validMetrics(comparison.baseline.metrics) && validScenarios(comparison.baseline.by_scenario);
  if (!comparisonValid) return false;
  const baseline = comparison.baseline as { metrics: Metrics; by_scenario: Scenario[] };
  const current = algorithm as unknown as { metrics: Metrics; by_scenario: Scenario[] };
  return scenarioTotalsMatch(current.metrics, current.by_scenario) && scenarioTotalsMatch(baseline.metrics, baseline.by_scenario)
    && current.by_scenario.every((row, index) => row.id === baseline.by_scenario[index]?.id && row.windows === baseline.by_scenario[index]?.windows);
}
async function loadReport() {
  loading.value = true; error.value = ''; report.value = null;
  try {
    const response = await fetch('/experiments/latest.json', { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) throw new Error(response.status === 404 ? '尚未生成固定规则演示报告，请运行离线 demo。' : `实验报告读取失败（${response.status}）。`);
    const payload: unknown = await response.json();
    if (!validReport(payload)) throw new Error('报告格式不完整或包含不允许的逐窗口字段，已拒绝展示。');
    report.value = payload;
  } catch (cause) { error.value = cause instanceof Error ? cause.message : '实验报告读取失败，请检查服务后重试。'; }
  finally { loading.value = false; }
}
async function runDevelopmentSearch() {
  searching.value = true; searchError.value = ''; searchResult.value = null;
  try {
    const response = await fetch('/api/v1/experiments/fixed-rule-search', {
      method: 'POST', cache: 'no-store', headers: { accept: 'application/json', authorization: `Bearer ${props.sessionToken}` },
    });
    if (!response.ok) throw new Error(response.status === 409 ? '已有一次开发搜索正在运行，请稍后再试。' : response.status === 401 ? '登录会话已失效，请重新登录。' : response.status === 403 ? '当前账号无系统管理员权限。' : `搜索未完成（${response.status}），请检查 API 运行状态后重试。`);
    const result: unknown = await response.json();
    if (!validSearchResult(result)) throw new Error('服务端返回内容不符合聚合结果白名单，已拒绝展示。');
    searchResult.value = result;
  } catch (cause) { searchError.value = cause instanceof Error ? cause.message : '开发搜索失败，请检查服务后重试。'; }
  finally { searching.value = false; }
}
function validSearchResult(value: unknown): value is SearchResult {
  if (!isObject(value) || !exactKeys(value, ['request_id', 'schema_version', 'scope', 'run_id', 'evaluated_at', 'mode', 'dataset_count', 'streams_per_dataset', 'input_hashes_verified', 'predictions_committed_before_reveal', 'one_method', 'pareto_frontier', 'candidates', 'limitations', 'freeze_sha256'])) return false;
  if (typeof value.request_id !== 'string' || value.schema_version !== 1 || value.scope !== 'FIXED_RULE_DEVELOPMENT_ONLY' || value.mode !== 'search' || value.dataset_count !== 5 || value.streams_per_dataset !== 40 || value.input_hashes_verified !== true || value.predictions_committed_before_reveal !== true || value.one_method !== 'rule' || typeof value.run_id !== 'string' || !hash(value.freeze_sha256) || typeof value.evaluated_at !== 'string' || !Array.isArray(value.pareto_frontier) || !Array.isArray(value.limitations) || !value.limitations.every(item => typeof item === 'string')) return false;
  const ids = ['v3_baseline', 'growth_moderate', 'growth_recall_oriented', 'growth_conservative'];
  const scenarios = ['normal', 'rule_violation', 'slow_growth', 'retry_outage', 'legitimate_batch'];
  if (value.candidates.length !== ids.length || !value.candidates.every((candidate: unknown, index: number) => isObject(candidate)
    && exactKeys(candidate, ['id', 'version', 'config', 'metrics', 'by_scenario']) && candidate.id === ids[index] && candidate.version === 'fixed-v3'
    && isObject(candidate.config) && exactKeys(candidate.config, ['growth_count_ratio', 'growth_tokens_ratio'])
    && finite(candidate.config.growth_count_ratio) && finite(candidate.config.growth_tokens_ratio) && validSearchMetrics(candidate.metrics)
    && Array.isArray(candidate.by_scenario) && candidate.by_scenario.length === scenarios.length
    && candidate.by_scenario.every((row: unknown, scenarioIndex: number) => isObject(row) && exactKeys(row, ['scenario', 'name', 'metrics']) && row.scenario === scenarios[scenarioIndex] && typeof row.name === 'string' && validSearchMetrics(row.metrics)))) return false;
  return value.pareto_frontier.every(id => ids.includes(String(id)));
}
function validSearchMetrics(value: unknown): value is SearchMetrics {
  if (!isObject(value) || Object.keys(value).some(key => !['tp', 'fp', 'tn', 'fn', 'recall', 'false_positive_rate', 'precision', 'p95_decision_ms', 'event_recall', 'median_detection_delay_windows', 'anomalous_events', 'detected_events', 'missed_events'].includes(key)) || !['tp', 'fp', 'tn', 'fn', 'recall', 'false_positive_rate', 'precision', 'p95_decision_ms', 'event_recall', 'median_detection_delay_windows'].every(key => Object.hasOwn(value, key))) return false;
  if (!['tp', 'fp', 'tn', 'fn'].every(key => finite(value[key]) && Number.isSafeInteger(value[key]) && Number(value[key]) >= 0)) return false;
  return ['recall', 'false_positive_rate', 'precision', 'p95_decision_ms', 'event_recall', 'median_detection_delay_windows', 'anomalous_events', 'detected_events', 'missed_events'].every(key => !Object.hasOwn(value, key) || value[key] === null || (finite(value[key]) && Number(value[key]) >= 0));
}
const searchCandidateNames: Record<string, string> = { v3_baseline: '当前v3基线', growth_moderate: '适中增长敏感度', growth_recall_oriented: '召回倾向', growth_conservative: '保守增长敏感度' };
function percent(value: number | null) { return value === null ? '不适用' : `${(value * 100).toFixed(1)}%`; }
function measure(value: number | null, suffix = '') { return value === null ? '不适用' : `${value.toFixed(2)}${suffix}`; }
const algorithm = computed(() => report.value?.algorithms[0]);
const policy = computed(() => algorithm.value?.policy);
const selectedScenarioId = ref('slow_growth');
const selectedScenario = computed(() => algorithm.value?.by_scenario.find(row => row.id === selectedScenarioId.value));
const scenarioChart = computed(() => scenarioOption(algorithm.value?.by_scenario ?? []));
const comparisonChart = computed(() => report.value && algorithm.value ? versionOption(report.value.version_comparison.baseline.metrics, algorithm.value.metrics) : {});
const versionRows = computed(() => report.value && algorithm.value ? [
  { version: report.value.version_comparison.baseline.version, metrics: report.value.version_comparison.baseline.metrics },
  { version: report.value.version_comparison.candidate_version, metrics: algorithm.value.metrics },
] : []);
function baselineScenario(id: string) { return report.value?.version_comparison.baseline.by_scenario.find((row) => row.id === id); }
function ratio(value: number | null | undefined) { return value === null || value === undefined ? '不适用' : `${(value * 100).toFixed(1)}%`; }
function number(value: number | null | undefined, unit = '') { return value === null || value === undefined ? '不适用' : `${value.toFixed(2)}${unit}`; }
function parameterValue(key: string, value: number) {
  if (['failure_ratio', 'retry_ratio', 'retry_failure_ratio', 'retry_retry_ratio', 'pressure_request_fraction', 'batch_healthy_failure_ratio', 'batch_healthy_retry_ratio'].includes(key)) return ratio(value);
  return `${value}${key === 'growth_count_ratio' || key === 'growth_tokens_ratio' ? ' 倍' : ''}`;
}
</script>

<template>
  <section class="experiment panel" aria-labelledby="rule-evaluation-heading">
    <header class="experiment-header">
      <div><p class="experiment-kicker">FIXED-RULE EVALUATION</p><h2 id="rule-evaluation-heading">固定规则 · 五类场景表现</h2>
        <p class="experiment-description">看见检出能力，也看见误报与漏报。五类场景，同一组数据。</p></div>
      <button type="button" :disabled="loading" data-testid="load-experiment" @click="loadReport">{{ loading ? '读取实验报告…' : report ? '重新加载结果' : '加载固定规则结果' }}</button>
      <button v-if="canRunDevelopmentSearch" type="button" class="search-button" :disabled="searching || !sessionToken" data-testid="run-development-search" @click="runDevelopmentSearch">{{ searching ? '搜索运行中…' : '运行开发搜索' }}</button>
    </header>
    <p v-if="error" role="alert" class="experiment-error">{{ error }}</p>
    <div v-else-if="!report && !loading" class="experiment-empty welcome-analysis"><span class="empty-glyph" aria-hidden="true">▥</span><h3>从一组可追溯的数据开始</h3><p>加载已运行的五类场景报告，查看规则表现和版本取舍。<br>报告不存在时不会显示预设成绩。</p><div class="scenario-preview"><span>正常调用</span><span>明确违规</span><span>缓慢增长</span><span>重试 / 故障</span><span>合法批量</span></div></div>
    <p v-if="loading" role="status" class="experiment-empty">正在读取汇总指标…</p>

    <div v-if="canRunDevelopmentSearch" class="development-search">
      <details class="experiment-provenance"><summary>开发搜索的范围</summary><p>开发搜索会运行四个预设固定规则候选与五类合成数据；数据即时生成并揭盲，仅用于开发取舍，不会改变正式规则。页面不会接收或展示标签、随机种子及逐样本数据。</p></details>
      <p v-if="searching" role="status" class="experiment-empty">正在冻结候选、生成新数据并完成离线评分；请勿重复提交。</p>
      <p v-if="searchError" role="alert" class="experiment-error">{{ searchError }}</p>
      <template v-if="searchResult">
        <div class="experiment-context"><span class="experiment-pill">已揭盲合成开发数据</span><span class="experiment-pill">4个候选 · {{ searchResult.dataset_count }}组新数据</span><span class="experiment-run">{{ searchResult.run_id }} · {{ searchResult.evaluated_at }}</span></div>
        <p class="experiment-note">Pareto 前沿：{{ searchResult.pareto_frontier.map(id => searchCandidateNames[id]).join('、') || '无' }}。不存在加权总分或自动冠军；请结合缓增检出、合法批量误报、精确率和延迟判断取舍。冻结摘要 SHA-256：{{ searchResult.freeze_sha256 }}</p>
        <div class="experiment-table-scroll"><table aria-label="固定规则开发搜索候选汇总" data-testid="development-search-summary"><thead><tr><th>预设候选</th><th>增长请求/Token倍数</th><th>窗口召回 / 误报率</th><th>事件检出率</th><th>延迟中位 / P95耗时</th><th>TP / FP / TN / FN</th><th>Pareto</th></tr></thead>
          <tbody><tr v-for="candidate in searchResult.candidates" :key="candidate.id"><td>{{ searchCandidateNames[candidate.id] }}</td><td>{{ candidate.config.growth_count_ratio }} / {{ candidate.config.growth_tokens_ratio }}</td><td>{{ percent(candidate.metrics.recall) }} / {{ percent(candidate.metrics.false_positive_rate) }}</td><td>{{ percent(candidate.metrics.event_recall) }}</td><td>{{ measure(candidate.metrics.median_detection_delay_windows, '窗') }} / {{ measure(candidate.metrics.p95_decision_ms, 'ms') }}</td><td>{{ candidate.metrics.tp }} / {{ candidate.metrics.fp }} / {{ candidate.metrics.tn }} / {{ candidate.metrics.fn }}</td><td>{{ searchResult.pareto_frontier.includes(candidate.id) ? '是' : '否' }}</td></tr></tbody>
        </table></div>
        <details class="search-scenarios"><summary>展开五类场景分项指标</summary><div v-for="candidate in searchResult.candidates" :key="candidate.id" class="experiment-table-scroll"><h4>{{ searchCandidateNames[candidate.id] }}</h4><table><thead><tr><th>场景</th><th>召回 / 误报率</th><th>事件检出</th><th>TP / FP / TN / FN</th></tr></thead><tbody><tr v-for="row in candidate.by_scenario" :key="row.scenario"><td>{{ row.name }}</td><td>{{ percent(row.metrics.recall) }} / {{ percent(row.metrics.false_positive_rate) }}</td><td>{{ percent(row.metrics.event_recall) }}</td><td>{{ row.metrics.tp }} / {{ row.metrics.fp }} / {{ row.metrics.tn }} / {{ row.metrics.fn }}</td></tr></tbody></table></div></details>
      </template>
    </div>

    <template v-if="report && algorithm && policy">
      <div class="experiment-context">
        <span class="experiment-pill">{{ report.mode === 'development_demo' ? '开发演示 · 已揭盲' : '公开验证 · 已揭盲' }}</span>
        <span class="experiment-pill">合成数据 / 离线回放</span><span class="experiment-pill">仅固定规则方法</span>
      </div>
      <p class="experiment-note">离线合成窗口，不是实际 API 调用；已揭盲开发结果不属于独立验证或最终隐藏测试。</p>

      <div class="evaluation-summary">
        <div><strong>{{ ratio(algorithm.metrics.recall) }}</strong><span>异常窗口检出率</span></div>
        <div><strong>{{ ratio(algorithm.metrics.false_positive_rate) }}</strong><span>正常窗口误报率</span></div>
        <div><strong>{{ ratio(algorithm.metrics.event_recall) }}</strong><span>异常事件检出率</span></div>
        <div><strong>{{ algorithm.metrics.tp }} / {{ algorithm.metrics.fp }} / {{ algorithm.metrics.tn }} / {{ algorithm.metrics.fn }}</strong><span>TP / FP / TN / FN</span></div>
      </div>
      <div class="chart-grid">
        <article class="chart-card"><div class="chart-heading"><div><h3>五类场景 · 判定分布</h3><p>每段为实际窗口数量，保留全部误报和漏报。</p></div><span class="chart-tag">{{ algorithm.by_scenario.reduce((sum, row) => sum + row.windows, 0).toLocaleString() }} 窗口</span></div><DataChart :option="scenarioChart" label="五类场景判定分布图" /></article>
        <article class="chart-card"><div class="chart-heading"><div><h3>版本之间，如何取舍</h3><p>检出率与误报率分母不同；误报率越低越好。</p></div><span class="chart-tag">v2 / v3</span></div><DataChart :option="comparisonChart" label="固定规则版本指标对比图" /></article>
      </div>
      <section class="scenario-inspector" aria-label="场景聚合解读">
        <div class="scenario-switch" aria-label="选择场景"><button v-for="row in algorithm.by_scenario" :key="row.id" type="button" :aria-pressed="selectedScenarioId === row.id" @click="selectedScenarioId = row.id">{{ row.name.replace('等行为异常', '').replace('等正常业务变化', '') }}</button></div>
        <div v-if="selectedScenario" :key="selectedScenarioId" class="scenario-reading" aria-live="polite"><div><span class="label">场景解读 / {{ selectedScenario.windows }} 个窗口</span><h3>{{ selectedScenario.name }}</h3><p>检出 {{ selectedScenario.metrics.tp }} · 正常放行 {{ selectedScenario.metrics.tn }} · 误报 {{ selectedScenario.metrics.fp }} · 漏报 {{ selectedScenario.metrics.fn }}</p></div><div class="scenario-insight"><strong>{{ selectedScenario.metrics.fp || selectedScenario.metrics.fn ? '仍有识别边界' : '本组未见误报或漏报' }}</strong><p>{{ selectedScenario.metrics.fp ? '正常变化与异常信号可能重叠；固定规则不能保证区分意图。' : selectedScenario.metrics.fn ? '未满足固定触发条件的异常仍会遗漏，不能把预警观察计为检出。' : '仅说明这组开发数据的结果，不承诺其他数据或线上流量同样表现。' }}</p></div></div>
      </section>
      <details class="experiment-provenance" data-testid="result-tables"><summary>查看精确数据表 · 五类场景与版本回归</summary>
      <div class="experiment-table-scroll">
        <table aria-label="五类场景固定规则汇总" data-testid="scenario-summary">
          <thead><tr><th>调用场景</th><th>测试窗口</th><th>版本 {{ report.version_comparison.baseline.version }}<small>检出率 / 误报率</small></th><th>版本 {{ report.version_comparison.candidate_version }}<small>检出率 / 误报率</small></th><th>TP / FP / TN / FN</th></tr></thead>
          <tbody><tr v-for="row in algorithm.by_scenario" :key="row.id">
            <td><strong>{{ row.name }}</strong></td><td>{{ row.windows }}</td>
            <td>{{ ratio(baselineScenario(row.id)?.metrics.recall) }} / {{ ratio(baselineScenario(row.id)?.metrics.false_positive_rate) }}<small>{{ baselineScenario(row.id)?.metrics.tp }} / {{ baselineScenario(row.id)?.metrics.fp }} / {{ baselineScenario(row.id)?.metrics.tn }} / {{ baselineScenario(row.id)?.metrics.fn }}</small></td>
            <td>{{ ratio(row.metrics.recall) }} / {{ ratio(row.metrics.false_positive_rate) }}<small>{{ row.metrics.tp }} / {{ row.metrics.fp }} / {{ row.metrics.tn }} / {{ row.metrics.fn }}</small></td>
            <td>{{ row.metrics.tp }} / {{ row.metrics.fp }} / {{ row.metrics.tn }} / {{ row.metrics.fn }}</td>
          </tr></tbody>
        </table>
      </div>
      <p class="experiment-note">“不适用”表示该场景没有对应类别的样本（例如全为正常的场景没有异常检出率分母）。误报与漏报按生成器的业务真值在预测冻结后汇总，不能据此反推具体样本。</p>

      <div class="experiment-subheading"><h3>固定规则版本回归</h3><span>同一无标签输入 · 评分后比较</span></div>
      <div class="experiment-table-scroll">
        <table aria-label="固定规则版本回归"><thead><tr><th>固定规则版本</th><th>窗口检出率</th><th>误报率</th><th>事件检出率</th><th>检测延迟中位数</th><th>P95判定耗时</th><th>TP / FP / TN / FN</th></tr></thead>
          <tbody><tr v-for="row in versionRows" :key="row.version"><td><strong>{{ row.version }}</strong></td><td>{{ ratio(row.metrics.recall) }}</td><td>{{ ratio(row.metrics.false_positive_rate) }}</td><td>{{ ratio(row.metrics.event_recall) }}</td><td>{{ number(row.metrics.median_detection_delay_windows, ' 窗口') }}</td><td>{{ number(row.metrics.p95_decision_ms, ' ms') }}</td><td>{{ row.metrics.tp }} / {{ row.metrics.fp }} / {{ row.metrics.tn }} / {{ row.metrics.fn }}</td></tr></tbody>
        </table>
      </div>
      <p class="experiment-note">两版固定规则使用同一无标签输入，预测固化后再评分。对比不预设改进版在所有场景都更好；本报告只包含固定规则，不代表与队友方法比较。</p>
      </details>

      <details class="experiment-provenance" data-testid="rule-policy"><summary>固定规则参数与优先级 · {{ policy.version }}</summary>
        <p>所有参数在回放前固定，运行期间不学习或调整。顺序为身份/模型、硬阈值、重试故障组合、连续增长/容量观察。</p>
        <p v-if="policy.version === 'fixed-v3'" class="growth-hold-note">联合增长触发后使用固定事件锚，最多延续 {{ policy.temporal.growth_hold_windows }} 个窗口；当前证据失配即退出。它不训练行为基线，也不能保证区分具有相同观测特征的合法批量。</p>
        <dl><div v-for="(value, key) in policy.thresholds" :key="key"><dt>{{ signalLabels[key] }} · 硬阈值</dt><dd>{{ parameterValue(key, value) }}</dd></div></dl>
        <dl><div v-for="(value, key) in policy.temporal" :key="key"><dt>{{ temporalLabels[key] }}</dt><dd>{{ parameterValue(key, value) }}</dd></div></dl>
        <p>批量上下文不能豁免身份、模型许可或硬阈值。报告中的完整性标志由实验工具生成，是可复核线索，不等于独立审计签署。</p>
        <p>配置 SHA-256：<code>{{ policy.config_sha256 }}</code></p>
      </details>
      <details class="experiment-provenance"><summary>运行摘要与来源</summary><dl>
        <div><dt>运行编号</dt><dd>{{ report.run_id }}</dd></div><div><dt>报告生成时间</dt><dd>{{ report.created_at }}</dd></div>
        <div><dt>数据集摘要 SHA-256</dt><dd>{{ report.dataset_sha256 }}</dd></div><div><dt>冻结配置摘要 SHA-256</dt><dd>{{ report.freeze_sha256 }}</dd></div>
        <div><dt>预测先于揭盲</dt><dd>{{ report.version_comparison.predictions_committed_before_reveal ? '是（由本地实验工具记录）' : '否' }}</dd></div>
        <div><dt>实验工具完整性标志</dt><dd>{{ Object.values(report.integrity).every(Boolean) ? '全部为真（非独立审计）' : '存在未通过项' }}</dd></div>
      </dl></details>
      <details class="experiment-provenance experiment-limitations"><summary>数据边界与本次结果的局限</summary><p>报告只含评分后的聚合指标，不含单条样本、正确标签、生成参数或随机种子。规则变化后须重新冻结生成数据，不能用这份报告证明线上拦截。</p><ul><li v-for="(item, index) in report.limitations" :key="index">{{ item }}</li></ul></details>
    </template>
  </section>
</template>

<style scoped>
.experiment { margin: 0; overflow: hidden; }
.experiment-header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: .8rem; padding: 1.5rem 1.5rem 1.1rem; border-bottom: 1px solid var(--line); }
.experiment-header > div { flex: 1; min-width: min(100%, 300px); }
.experiment-header > button { flex-shrink: 0; }
.experiment-header .search-button { color: var(--accent); background: #f3f7ff; border-color: #dce5f7; }
.experiment-kicker { font-size: .65rem; letter-spacing: .15em; font-weight: 700; color: var(--accent); margin: 0 0 .5rem; }
.experiment-description { font-size: .8rem; line-height: 1.7; color: var(--muted); margin: .5rem 0 0; }
.experiment-error { margin: 1rem 1.5rem; padding: .8rem 1rem; color: var(--danger); border: 1px solid #edc7d0; border-radius: 8px; background: #fff3f5; font-size: .8rem; }
.experiment-empty { color: var(--muted); font-size: .84rem; text-align: center; padding: 1.3rem; }
.welcome-analysis { padding: 3.5rem 1.5rem 3rem; background: linear-gradient(180deg, #fafcff, #fff); }
.welcome-analysis h3 { font-size: 1.2rem; margin: 1rem 0 .65rem; }
.welcome-analysis p { line-height: 1.9; }
.empty-glyph { display: inline-grid; place-content: center; width: 58px; height: 58px; border-radius: 16px; font-size: 32px; color: var(--accent); background: #eaf1ff; }
.scenario-preview { display: flex; justify-content: center; flex-wrap: wrap; gap: .55rem; margin-top: 1.8rem; }
.scenario-preview span { padding: .45rem .75rem; border: 1px solid var(--line); border-radius: 6px; font-size: .72rem; background: #fff; }
.experiment-context { display: flex; flex-wrap: wrap; gap: .5rem; padding: 1.1rem 1.5rem .2rem; }
.experiment-pill, .chart-tag { border: 1px solid #e0e8f5; color: #526c94; background: #f6f9fe; border-radius: 5px; padding: .3rem .55rem; font-size: .68rem; white-space: nowrap; }
.experiment-run { color: var(--muted); font: .68rem ui-monospace, monospace; overflow-wrap: anywhere; }
.experiment-note { margin: .65rem 1.5rem; color: var(--muted); font-size: .74rem; line-height: 1.7; }
.evaluation-summary { display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); gap: 1rem; margin: 1.3rem 1.5rem; }
.evaluation-summary > div { display: flex; flex-direction: column-reverse; gap: .65rem; padding: .5rem 1rem .8rem 0; border-right: 1px solid var(--line); }
.evaluation-summary > div:last-child { border: 0; }
.evaluation-summary strong { color: var(--text); font-size: clamp(1.15rem, 2.4vw, 2rem); font-weight: 650; font-variant-numeric: tabular-nums; letter-spacing: -.04em; }
.evaluation-summary > div:last-child strong { font-size: clamp(.85rem, 1.6vw, 1.4rem); }
.evaluation-summary span { color: var(--muted); font-size: .73rem; }
.chart-grid { display: grid; grid-template-columns: 1.2fr 1fr; gap: 1rem; margin: 0 1.5rem 1.2rem; }
.chart-card { border: 1px solid var(--line); border-radius: 10px; min-width: 0; padding: 1.05rem .8rem .65rem; }
.chart-heading { display: flex; justify-content: space-between; align-items: flex-start; gap: .5rem; padding: 0 .3rem; }
.chart-heading h3 { font-size: .89rem; margin: 0; }
.chart-heading p { font-size: .7rem; color: var(--muted); margin: .45rem 0 .8rem; line-height: 1.65; }
.scenario-inspector { margin: 0 1.5rem 1.3rem; border: 1px solid var(--line); border-radius: 9px; overflow: hidden; }
.scenario-switch { display: flex; flex-wrap: wrap; gap: .3rem; padding: .6rem; background: #f8fafd; border-bottom: 1px solid var(--line); }
.scenario-switch button { color: var(--muted); font-size: .72rem; background: transparent; border-color: transparent; padding: .55rem .7rem; box-shadow: none; transform: none; }
.scenario-switch button[aria-pressed=true] { background: #fff; border-color: #d7e2f5; color: var(--accent); }
.scenario-reading { display: grid; grid-template-columns: 1fr 1fr; gap: 1.2rem; padding: 1.1rem 1.2rem; animation: scenario-in .28s ease-out; }
.scenario-reading h3 { margin: .45rem 0; font-size: 1rem; }
.scenario-reading p { margin: .4rem 0 0; font-size: .76rem; color: var(--muted); line-height: 1.75; }
.scenario-insight { border-left: 2px solid #d7e3fb; padding-left: 1rem; }
.scenario-insight strong { font-size: .8rem; color: var(--muted-strong); }
.experiment-table-scroll { overflow-x: auto; margin: .8rem 0; border: 1px solid var(--line); border-radius: 7px; }
table { width: 100%; border-collapse: collapse; min-width: 660px; font-size: .75rem; }
th, td { padding: .75rem; text-align: left; border-bottom: 1px solid var(--line); white-space: nowrap; }
th { color: var(--muted); background: #f8fafd; font-weight: 600; }
td { color: var(--text); }
td small, th small { display: block; margin-top: .22rem; color: var(--muted); font-size: .66rem; }
tbody tr:last-child td { border-bottom: 0; }
tbody tr:hover { background: #f8faff; }
.experiment-subheading { display: flex; justify-content: space-between; gap: .8rem; margin: 1.2rem 0 .35rem; }
.experiment-subheading h3 { margin: 0; font-size: .9rem; }
.experiment-subheading span { color: var(--muted); font-size: .7rem; }
.experiment-provenance { margin: .7rem 1.5rem; padding: .9rem 1rem; border: 1px solid var(--line); border-radius: 8px; color: var(--muted-strong); font-size: .76rem; }
.experiment-provenance summary { cursor: pointer; color: var(--muted-strong); font-weight: 600; }
.experiment-provenance[open] { background: #fafbfd; }
.experiment-provenance .experiment-note { margin: .65rem 0; }
.experiment-provenance dl { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: .7rem 1.2rem; }
.experiment-provenance dl div { min-width: 0; }
.experiment-provenance dt { color: var(--muted); }
.experiment-provenance dd { margin: .3rem 0 0; overflow-wrap: anywhere; font-family: ui-monospace,monospace; font-size: .7rem; }
.experiment-provenance > p { line-height: 1.8; }
.experiment-provenance code { overflow-wrap: anywhere; }
.experiment-limitations { margin-bottom: 1.5rem; }
.experiment-limitations ul { margin: .65rem 0 0; padding-left: 1.1rem; color: var(--muted); font-size: .75rem; line-height: 1.8; }
.growth-hold-note { color: var(--warning); }
.development-search { margin-top: .8rem; }
.development-search .experiment-table-scroll { margin-inline: 1.5rem; }
.search-scenarios { margin: 1rem 1.5rem; }
.search-scenarios summary { color: var(--muted-strong); }
@keyframes scenario-in { from { opacity: .4; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
@media(max-width:1050px) { .chart-grid { grid-template-columns: 1fr; } }
@media(max-width:600px) { .experiment-header { padding: 1.1rem; }.experiment-header > button { flex: 1; }.experiment-context { padding-inline: 1rem; }.evaluation-summary { grid-template-columns: repeat(2,minmax(0,1fr)); }.chart-grid,.evaluation-summary,.scenario-inspector { margin-inline: 1rem; }.experiment-provenance { margin-inline: 1rem; }.experiment-note { margin-inline: 1rem; }.scenario-reading,.experiment-provenance dl { grid-template-columns: 1fr; }.experiment-subheading { flex-direction: column; }.scenario-switch { display: grid; grid-template-columns: repeat(2, 1fr); }.scenario-switch button:last-child { grid-column: 1 / -1; }.chart-heading { flex-wrap: wrap; } }
@media(prefers-reduced-motion:reduce) { .scenario-reading { animation: none; } }
</style>
