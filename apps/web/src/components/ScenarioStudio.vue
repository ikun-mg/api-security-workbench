<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import DataChart from './DataChart.vue';
import { flowOption, versionOption, outcomeSeries, type ChartScenario, type Outcome } from '../visualization/chart-options';

type StudioScenario = ChartScenario & { metrics: ChartScenario['metrics'] & { median_detection_delay_windows?: number | null } };
const props = defineProps<{ rows: StudioScenario[]; baseline: StudioScenario[] }>();
const selectedId = ref('slow_growth');
const version = ref<'v2' | 'v3'>('v3');
const focus = ref<Outcome | null>(null);
const presenting = ref(false);
const studio = ref<HTMLElement>();
let priorFocus: HTMLElement | null = null;
let priorOverflow = '';
const index = computed(() => Math.max(0, props.rows.findIndex(row => row.id === selectedId.value)));
const current = computed(() => props.rows[index.value]);
const previous = computed(() => props.baseline.find(row => row.id === current.value?.id));
const active = computed(() => version.value === 'v2' ? previous.value : current.value);
const flow = computed(() => active.value ? flowOption(active.value.metrics, focus.value) : {});
const comparison = computed(() => previous.value && current.value ? versionOption(previous.value.metrics, current.value.metrics) : {});
const names: Record<string, string> = { normal: '正常调用', rule_violation: '明确违规', slow_growth: '缓慢增长', retry_outage: '重试与故障', legitimate_batch: '合法批量' };
const captions: Record<string, string> = { normal: '正常业务会被误伤吗？', rule_violation: '明确越界能否识别？', slow_growth: '不越过硬阈值，能发现吗？', retry_outage: '故障和重试怎样暴露？', legitimate_batch: '业务增长为何触发误报？' };
const explanations: Record<Outcome, string> = {
  tn: '业务真值正常，规则也判为正常。这是离线判定，不是网关实际放行记录。',
  tp: '业务真值异常，规则成功检出。计数是窗口数，不等于独立攻击事件数。',
  fp: '业务真值正常，但规则判为异常。固定阈值可能将正常业务变化识别为风险。',
  fn: '业务真值异常，但规则未检出。未满足触发条件、等待确认或事件退出都可能产生漏报；聚合报告不能定位具体原因。',
};
const selectedOutcome = computed(() => outcomeSeries.find(row => row.key === focus.value));
const percent = (value: number | null) => value === null ? '不适用' : `${(value * 100).toFixed(1)}%`;
const delta = (value: number | null, old: number | null) => value === null || old === null ? '无对应分母' : `${value - old >= 0 ? '+' : ''}${((value - old) * 100).toFixed(1)} pp`;
function choose(id: string) { if (props.rows.some(row => row.id === id)) { selectedId.value = id; focus.value = null; } }
function step(direction: number) { choose(props.rows[Math.max(0, Math.min(props.rows.length - 1, index.value + direction))]?.id ?? ''); }
function toggleFocus(key: Outcome) { focus.value = focus.value === key ? null : key; }
function selectFlow(event: { dataType?: string; data?: unknown }) {
  if (event.dataType !== 'edge' || !event.data || typeof event.data !== 'object') return;
  const key = (event.data as { outcome?: unknown }).outcome;
  if (outcomeSeries.some(row => row.key === key)) toggleFocus(key as Outcome);
}
function tour() { presenting.value = !presenting.value; if (presenting.value) { choose(props.rows[0]?.id ?? ''); version.value = 'v3'; } }
function onKey(event: KeyboardEvent) {
  if (!presenting.value || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'Tab') {
    const elements = Array.from(studio.value?.querySelectorAll<HTMLElement>('button:not(:disabled), summary') ?? []).filter(el => el.getClientRects().length > 0);
    const first = elements[0], last = elements.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    return;
  }
  if (event.key === 'Escape') { presenting.value = false; return; }
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { event.preventDefault(); step(event.key === 'ArrowRight' ? 1 : -1); }
}
watch(() => props.rows, () => { focus.value = null; presenting.value = false; version.value = 'v3'; });
watch(presenting, async enabled => {
  if (enabled) {
    priorFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    priorOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
    await nextTick();
    if (presenting.value) studio.value?.querySelector<HTMLButtonElement>('.tour-toggle')?.focus();
  } else { document.body.style.overflow = priorOverflow; priorFocus?.focus(); }
});
onBeforeUnmount(() => { if (presenting.value) document.body.style.overflow = priorOverflow; });
</script>

<template>
  <section v-if="active && current && previous" ref="studio" :class="['scenario-studio', { presenting }]" :role="presenting ? 'dialog' : 'region'" :aria-modal="presenting || undefined" aria-label="场景联动分析" @keydown="onKey">
    <header class="studio-toolbar">
      <span class="studio-label">实验台 <span>/</span> 场景与判定</span>
      <button type="button" class="tour-toggle" :aria-pressed="presenting" @click="tour">{{ presenting ? '退出讲解' : '进入讲解模式' }} <span aria-hidden="true">↗</span></button>
    </header>
    <div v-if="presenting" class="tour-controls" aria-live="polite">
      <span><b>{{ String(index + 1).padStart(2, '0') }}</b> / 05 · 手动讲解已有聚合结果，不是实时回放</span>
      <div><button type="button" :disabled="index === 0" @click="step(-1)">← 上一场景</button><button type="button" :disabled="index === rows.length - 1" @click="step(1)">下一场景 →</button></div>
      <small>焦点在实验台内时可用 ← →，Esc 退出</small>
    </div>
    <div class="studio-layout">
      <aside class="scenario-directory">
        <p class="directory-heading">五种场景，同一套规则</p>
        <div class="scenario-switch" aria-label="选择场景">
          <button v-for="(row, i) in rows" :key="row.id" type="button" :aria-pressed="current.id === row.id" @click="choose(row.id)">
            <span class="scenario-number">0{{ i + 1 }}</span><span class="scenario-name">{{ names[row.id] }}<small>{{ row.windows }} 个评分窗口</small></span><span class="scenario-arrow" aria-hidden="true">↗</span>
            <span class="mini-distribution" aria-hidden="true"><i v-for="outcome in outcomeSeries" :key="outcome.key" :style="{ width: `${row.metrics[outcome.key] / row.windows * 100}%`, background: outcome.color }" /></span>
          </button>
        </div>
        <p class="directory-note">侧栏色带为 v3 判定比例。<br>选择一个场景，查看它的识别边界。</p>
      </aside>
      <div class="analysis-stage">
        <div class="stage-title">
          <div><span class="section-index">CASE / 0{{ index + 1 }}</span><h3>{{ captions[current.id] }}</h3></div>
          <div class="version-switch" aria-label="查看规则版本"><button v-for="v in (['v2', 'v3'] as const)" :key="v" type="button" :aria-pressed="version === v" @click="version = v; focus = null">{{ v }}</button></div>
        </div>
        <div class="flow-caption"><span>业务真值</span><span>{{ active.windows }} 个窗口 · fixed-{{ version }}</span><span>规则判定</span></div>
        <div class="flow-chart chart-card"><DataChart :option="flow" label="场景真实类别与规则判定分流" @select="selectFlow" /></div>
        <div class="flow-legend"><span v-for="outcome in outcomeSeries" :key="outcome.key"><i :style="{ background: outcome.color }" />{{ outcome.name }}</span></div>
        <p class="flow-hint">点击流带或右侧判定格聚焦；宽度表示窗口数量，不是时间轨迹。</p>
        <div class="scenario-reading" aria-live="polite"><strong>{{ current.name }}</strong><span>检出 {{ active.metrics.tp }} · 正常放行 {{ active.metrics.tn }} · 误报 {{ active.metrics.fp }} · 漏报 {{ active.metrics.fn }}</span><small>“正常放行”仅为离线正常判定；真实网关处置需另查调用证据。</small></div>
      </div>
      <aside class="outcome-inspector">
        <p class="directory-heading">判定透镜 <span>点击聚焦</span></p>
        <div class="outcome-matrix" aria-label="四类判定数量">
          <button v-for="outcome in outcomeSeries" :key="outcome.key" type="button" :aria-pressed="focus === outcome.key" :style="{ '--outcome': outcome.color }" @click="toggleFocus(outcome.key)"><span>{{ outcome.name }}</span><strong>{{ active.metrics[outcome.key] }}</strong><small>个窗口</small></button>
        </div>
        <div class="focus-explanation" aria-live="polite"><span class="section-index">{{ selectedOutcome ? selectedOutcome.key.toUpperCase() : 'READ THE RESULT' }}</span><h4>{{ selectedOutcome ? selectedOutcome.name : '看见规则的边界' }}</h4><p>{{ focus ? explanations[focus] : active.metrics.fp || active.metrics.fn ? '这组数据仍有误报或漏报。点击判定格，沿流带查看错误来自哪一种真实类别。' : '这组场景没有误报或漏报，不代表其他数据也会如此。切换场景继续观察。' }}</p></div>
        <dl class="latency-readout"><dt>检测延迟中位数</dt><dd>{{ active.metrics.median_detection_delay_windows == null ? '不适用' : `${active.metrics.median_detection_delay_windows} 窗` }}</dd></dl>
      </aside>
    </div>
    <details :key="presenting ? 'presentation' : 'analysis'" class="version-lens">
      <summary>版本取舍 <span>同场景 · 同数据 · v2 → v3</span></summary>
      <div class="version-lens-body"><div class="chart-card"><DataChart :option="comparison" label="当前场景固定规则版本指标对比图" /></div><div class="version-deltas"><p>变化不是单一的“更好”</p><div><span>窗口检出率</span><strong>{{ delta(current.metrics.recall, previous.metrics.recall) }}</strong><small>{{ percent(previous.metrics.recall) }} → {{ percent(current.metrics.recall) }}</small></div><div><span>正常误报率</span><strong>{{ delta(current.metrics.false_positive_rate, previous.metrics.false_positive_rate) }}</strong><small>{{ percent(previous.metrics.false_positive_rate) }} → {{ percent(current.metrics.false_positive_rate) }} · 越低越好</small></div><p>pp 为百分点；不适用不按 0 计算。事件检出率与窗口检出率分母不同。</p></div></div>
    </details>
  </section>
</template>

<style scoped>
.scenario-studio { margin: 1rem 0 1.5rem; border-block: 1px solid var(--line-strong); background: #fffefb; }
.scenario-studio.presenting { position:fixed; inset:16px; z-index:80; margin:0; overflow:auto; border:1px solid var(--line-strong); box-shadow:0 0 0 24px #1a2e26e8; }
.studio-toolbar { display:flex; justify-content:space-between; align-items:center; padding: .85rem 1.5rem; border-bottom:1px solid var(--line); }
.studio-label { font-weight:650; font-size:.82rem; }.studio-label > span { margin:0 .8rem; color:#abb0a7; }
.tour-toggle { background:#263b33; border-color:#263b33; border-radius:3px; font-size:.74rem; }.tour-toggle span { margin-left:1.4rem; }
.studio-layout { display:grid; grid-template-columns:195px minmax(0,1fr) 235px; }
.scenario-directory { border-right:1px solid var(--line); padding:1.35rem .8rem; background:#f4f3ed; }
.directory-heading { margin:0 0 1.25rem; font-size:.72rem; color:var(--muted); }.directory-heading > span { float:right; font-size:.65rem; }
.scenario-directory .directory-heading { padding-left:.35rem; }
.scenario-switch { display:grid; gap:.25rem; }
.scenario-switch button { position:relative; display:grid; grid-template-columns:22px 1fr 12px; gap:.4rem; align-items:center; padding:1rem .55rem 1.25rem; border:0; border-radius:2px; color:#4d5951; background:transparent; text-align:left; box-shadow:none; transform:none; transition:background .2s, color .2s; }
.scenario-switch button[aria-pressed=true] { color:#fff; background:#263b33; }.scenario-switch button:hover:not([aria-pressed=true]) { background:#e9e9df; }
.scenario-number { font: .65rem Consolas,monospace; opacity:.65; }.scenario-name { font-size:.85rem; }.scenario-name small { display:block; font-size:.62rem; margin-top:.45rem; font-weight:400; opacity:.7; }.scenario-arrow { font-size:.9rem; }
.mini-distribution { position:absolute; bottom:7px; left:34px; right:20px; height:3px; display:flex; gap:0; overflow:hidden; }.mini-distribution i { height:3px; }
.directory-note { margin:1.5rem .4rem 0; font-size:.65rem; color:var(--muted); line-height:1.8; }
.analysis-stage { padding:1.6rem 1.4rem 1rem; min-width:0; }.stage-title { display:flex; justify-content:space-between; align-items:center; gap:.6rem; }.section-index { font:.61rem Consolas,monospace; letter-spacing:.1em; color:var(--accent); }.stage-title h3 { font-size:clamp(1rem,1.6vw,1.45rem); margin:.55rem 0 1.4rem; letter-spacing:-.03em; }
.version-switch { display:flex; padding:3px; border:1px solid var(--line-strong); border-radius:3px; align-self:flex-start; }.version-switch button { background:transparent; border:0; border-radius:1px; color:var(--muted); padding:.35rem .6rem; font: .72rem Consolas,monospace; box-shadow:none; transform:none; }.version-switch button[aria-pressed=true] { background:#263b33; color:#fff; }
.flow-caption { display:flex; justify-content:space-between; color:var(--muted); font-size:.64rem; padding-block:.6rem; border-block:1px solid var(--line); gap:.3rem; }.flow-caption span:nth-child(2) { color:var(--accent); }
.flow-chart { background-image:radial-gradient(#d7d9cd 0.65px,transparent 0.65px); background-size:16px 16px; }.flow-chart :deep(.chart-canvas) { height:280px; }
.flow-legend { display:flex; flex-wrap:wrap; justify-content:center; gap:.6rem; font-size:.63rem; color:var(--muted); }.flow-legend span { display:flex; gap:.3rem; align-items:center; }.flow-legend i { width:7px; height:7px; border-radius:1px; }
.flow-hint { font-size:.65rem; text-align:center; color:var(--muted); margin:.7rem 0 1.25rem; }
.scenario-reading { border-top:1px solid var(--line); padding-top:.9rem; display:grid; gap:.4rem; }.scenario-reading strong { font-size:.81rem; }.scenario-reading span { color:var(--muted-strong); font-size:.71rem; }.scenario-reading small { font-size:.61rem; color:var(--muted); }
.outcome-inspector { padding:1.4rem 1rem; border-left:1px solid var(--line); background:#faf9f4; }.outcome-matrix { display:grid; grid-template-columns:1fr 1fr; gap:5px; }.outcome-matrix button { display:grid; gap:.5rem; color:#38443d; text-align:left; padding:.8rem .7rem; border:1px solid #e4e5dc; border-top:3px solid var(--outcome); background:#fffefb; border-radius:1px; box-shadow:none; transform:none; }.outcome-matrix button[aria-pressed=true] { border-color:var(--outcome); background:#edeee5; }.outcome-matrix span { font-size:.64rem; }.outcome-matrix strong { font:500 1.65rem Consolas,monospace; color:var(--text); }.outcome-matrix small { font-size:.58rem; font-weight:400; color:var(--muted); }
.focus-explanation { margin-top:1.6rem; min-height:135px; }.focus-explanation h4 { margin:.55rem 0; font-size:.88rem; }.focus-explanation p { font-size:.73rem; line-height:1.9; color:var(--muted-strong); margin:0; }.latency-readout { border-top:1px solid var(--line-strong); padding-top:1rem; margin-bottom:0; }.latency-readout dt { font-size:.68rem; color:var(--muted); }.latency-readout dd { margin:.5rem 0 0; font:1.2rem Consolas,monospace; }
.version-lens { border-top:1px solid var(--line); }.version-lens summary { padding:1rem 1.5rem; font-size:.8rem; font-weight:600; }.version-lens summary span { font-size:.65rem; color:var(--muted); font-weight:400; margin-left:1rem; }.version-lens-body { display:grid; grid-template-columns:1.5fr 1fr; border-top:1px solid var(--line); padding:.8rem 1.5rem; gap:2rem; }.version-lens-body .chart-card { min-width:0; }.version-deltas { border-left:1px solid var(--line); padding-left:1.5rem; }.version-deltas > div { display:grid; grid-template-columns:1fr auto; padding:.8rem 0; border-top:1px solid var(--line); gap:.5rem; }.version-deltas span { font-size:.75rem; }.version-deltas strong { font:1.1rem Consolas,monospace; }.version-deltas small { grid-column:1/-1; font-size:.65rem; color:var(--muted); }.version-deltas p { font-size:.72rem; line-height:1.8; color:var(--muted); }
.tour-controls { display:flex; align-items:center; flex-wrap:wrap; justify-content:space-between; gap:.7rem; padding:.8rem 1.5rem; background:#eee8d5; color:#574d30; font-size:.75rem; }.tour-controls b { font:1.2rem Consolas,monospace; }.tour-controls div { display:flex; gap:.4rem; }.tour-controls button { padding:.4rem .6rem; background:transparent; border-color:#bcb69f; color:#574d30; border-radius:2px; }.tour-controls small { flex-basis:100%; font-size:.62rem; }
@media(min-width:1200px) { .presenting .flow-chart :deep(.chart-canvas) { height:340px; } }
@media(max-width:1100px) { .studio-layout { grid-template-columns:170px minmax(0,1fr); }.outcome-inspector { grid-column:1/-1; display:grid; grid-template-columns:1fr 1fr; gap:1rem; border-left:0; border-top:1px solid var(--line); }.outcome-inspector > .directory-heading { grid-column:1/-1; margin:0; }.focus-explanation { margin:0; min-height:0; }.latency-readout { grid-column:1/-1; }.outcome-matrix { grid-template-columns:repeat(4,1fr); grid-column:1/-1; } }
@media(max-width:650px) { .studio-toolbar { padding:.8rem; }.studio-label { font-size:.7rem; }.studio-label > span { margin:0 .3rem; }.tour-toggle { padding:.5rem; font-size:.65rem; }.tour-toggle span { margin-left:.5rem; }.studio-layout { display:block; }.scenario-directory { padding:.8rem; border-right:0; border-bottom:1px solid var(--line); }.scenario-directory > p { display:none; }.scenario-switch { grid-template-columns:repeat(3,minmax(0,1fr)); gap:4px; }.scenario-switch button { display:block; padding:.65rem .4rem .9rem; text-align:center; }.scenario-number,.scenario-arrow,.scenario-name small { display:none; }.scenario-name { font-size:.72rem; }.mini-distribution { left:12px; right:12px; bottom:5px; }.analysis-stage { padding:1.2rem .7rem .8rem; }.stage-title h3 { font-size:1.05rem; }.flow-caption { font-size:.6rem; }.flow-chart :deep(.chart-canvas) { height:240px; }.outcome-inspector { display:block; padding:1rem .8rem; }.outcome-inspector > .directory-heading { margin-bottom:.8rem; }.outcome-matrix button { padding:.55rem .35rem; }.outcome-matrix span { font-size:.56rem; }.outcome-matrix strong { font-size:1.25rem; }.focus-explanation { margin-top:1rem; }.latency-readout { display:flex; align-items:center; justify-content:space-between; }.latency-readout dd { margin:0; }.version-lens summary { padding:1rem .8rem; }.version-lens summary span { display:block; margin:.5rem 0 0; }.version-lens-body { grid-template-columns:1fr; padding:.8rem; gap:0; }.version-deltas { border-left:0; padding:0; }.tour-controls { padding:.8rem; } }
</style>
