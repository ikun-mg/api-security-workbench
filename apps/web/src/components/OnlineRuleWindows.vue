<script setup lang="ts">
import { computed, ref, watch } from 'vue';

type FixedRule = {
  version: string;
  status: 'INSUFFICIENT_EVIDENCE' | 'NO_MATCH' | 'OBSERVATION_MATCH';
  reasons: string[];
  admitted_count: number;
  replay_count: number;
  confirmed_failure_ratio: number | null;
  same_key_replay_ratio: number | null;
  minimum_admitted: number;
  confirmed_failure_threshold: number;
  same_key_replay_threshold: number;
};
type Summary = { [key: string]: number | null | FixedRule | undefined };
type WindowRow = {
  id: string;
  policy_version: number;
  window_start: string;
  rule_version: string;
  persisted_status: string;
  effective_status: string;
  freshness: string;
  quality_codes: string[];
  summary: Summary;
  source_hash: string | null;
  assessed_at: string | null;
  last_verified_at: string | null;
};
type CoverageGap = { policy_version: number; from_inclusive: string; until_exclusive: string;
  missing_minutes: number; reason: 'NO_WINDOW_RECORD_BETWEEN_OBSERVED_WINDOWS';
  evidence_state?: 'READ_DERIVED_UNOBSERVED' | 'PERSISTED_UNOBSERVED'; detected_at?: string | null };
type WindowResponse = { mode: 'DISABLED' | 'OBSERVE'; source: string; as_of: string | null;
  coverage_scope?: 'BETWEEN_RETURNED_SAME_POLICY_WINDOWS_ONLY'; coverage_gaps?: CoverageGap[];
  channel?: { status: string; last_reason: string | null; updated_at: string | null };
  latest_action?: { id: string; action_type: 'RULE_AUTO_PAUSE' | 'MANUAL_RESUME'; outcome: 'APPLIED';
    first_window_id: string | null; second_window_id: string | null; created_at: string } | null;
  items: WindowRow[] };

const props = defineProps<{ sessionToken: string; projectId: string; systemRole: string; projectRole: string | null }>();
const emit = defineEmits<{ 'session-expired': [] }>();
const canRead = computed(() => props.systemRole === 'SYSTEM_ADMIN' ||
  props.projectRole === 'PROJECT_OWNER' || props.projectRole === 'AUDITOR');
const report = ref<WindowResponse | null>(null);
const busy = ref(false);
const error = ref('');
let generation = 0;

async function load(): Promise<void> {
  const current = ++generation;
  const projectId = props.projectId;
  report.value = null;
  error.value = '';
  if (!props.sessionToken || !projectId || !canRead.value) { busy.value = false; return; }
  busy.value = true;
  try {
    const response = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/online-rule-windows?limit=10`, {
      headers: { accept: 'application/json', authorization: `Bearer ${props.sessionToken}` },
      cache: 'no-store',
    });
    if (current !== generation) return;
    if (response.status === 401) { emit('session-expired'); return; }
    if (!response.ok) throw new Error(response.status === 404
      ? '在线窗口不可读取：无权限或当前部署尚未提供此接口'
      : `在线窗口读取失败（${response.status}）`);
    const body = await response.json() as WindowResponse;
    if (current !== generation) return;
    if (!['DISABLED', 'OBSERVE'].includes(body.mode) || !Array.isArray(body.items)) throw new Error('在线窗口响应格式错误');
    const gaps = body.coverage_gaps ?? [];
    if (!Array.isArray(gaps) || gaps.length > 19 || gaps.some(gap =>
      gap.reason !== 'NO_WINDOW_RECORD_BETWEEN_OBSERVED_WINDOWS' ||
      !Number.isSafeInteger(gap.policy_version) || gap.policy_version < 1 ||
      !Number.isSafeInteger(gap.missing_minutes) || gap.missing_minutes < 1 ||
      !Number.isFinite(Date.parse(gap.from_inclusive)) || !Number.isFinite(Date.parse(gap.until_exclusive)) ||
      Date.parse(gap.until_exclusive) - Date.parse(gap.from_inclusive) !== gap.missing_minutes * 60_000 ||
      !['READ_DERIVED_UNOBSERVED', 'PERSISTED_UNOBSERVED'].includes(gap.evidence_state ?? 'READ_DERIVED_UNOBSERVED') ||
      (gap.evidence_state === 'PERSISTED_UNOBSERVED' && !Number.isFinite(Date.parse(gap.detected_at ?? ''))) ||
      body.coverage_scope !== 'BETWEEN_RETURNED_SAME_POLICY_WINDOWS_ONLY')) {
      throw new Error('在线观察缺口格式错误');
    }
    report.value = { ...body, coverage_gaps: gaps };
  } catch (caught) {
    if (current === generation) error.value = caught instanceof Error ? caught.message : '在线窗口读取失败';
  } finally { if (current === generation) busy.value = false; }
}

watch(() => [props.sessionToken, props.projectId, props.systemRole, props.projectRole], () => { void load(); }, { immediate: true });

function statusLabel(status: string): string {
  return ({ OPEN: '待评估', COMPLETE: '字段完整', INSUFFICIENT_EVIDENCE: '证据不足', LATE_REVISION: '原结论失效' } as Record<string, string>)[status] ?? '未知状态';
}
function ruleStatusLabel(status: FixedRule['status']): string {
  return ({ INSUFFICIENT_EVIDENCE: '规则证据不足', NO_MATCH: '组合规则未命中',
    OBSERVATION_MATCH: '组合规则观察命中' } as Record<FixedRule['status'], string>)[status];
}
function ruleReasonLabel(reason: string): string {
  return ({ MINIMUM_SAMPLE_NOT_MET: '低于最小样本', UNKNOWN_OUTCOME: '存在未知/未完成结果',
    DUPLICATE_ADMISSION: '准入来源重复', INVALID_OUTCOME_COUNTS: '结果计数无效',
    FAILURE_REPLAY_COMBINATION_MATCH: '确认失败率与同键重放率同时达阈值',
    FAILURE_RATIO_BELOW_THRESHOLD: '确认失败率未达阈值',
    SAME_KEY_REPLAY_RATIO_BELOW_THRESHOLD: '同键重放率未达阈值' } as Record<string, string>)[reason] ?? '未识别原因';
}
function count(value: number | null | undefined): string { return value == null ? '—' : String(value); }
function percent(value: number | null | undefined): string { return value == null ? '—' : `${(value * 100).toFixed(1)}%`; }
function when(value: string | null): string { return value ? new Date(value).toLocaleString('zh-CN') : '—'; }
function channelStatus(value: string | undefined): string {
  return ({ ACTIVE: '正常放行', AUTO_PAUSED: '自动暂停', PROBING: '探测中', RECOVERING: '恢复检查中',
    MANUAL_HOLD: '人工冻结', DISABLED: '已停用' } as Record<string, string>)[value ?? ''] ?? '未知';
}
</script>

<template>
  <section class="panel online-window-panel" aria-label="在线观察窗口">
    <div class="section-title">
      <div><p class="eyebrow">LIVE GATEWAY OBSERVATION</p><h2>在线观察窗口</h2></div>
      <button type="button" class="quiet" :disabled="busy || !canRead || !projectId" @click="load">刷新窗口</button>
    </div>
    <p class="online-window-boundary">窗口来源使用 <code>online-observer-v0</code>；独立固定规则为 <code>fixed-online-v1</code>，仅计算“确认未执行率 + 同键重放率”组合。下方命中只表示观察快照，不是异常真值、概率、告警或通道动作；读取按权威来源核验，时间之后仍可能变化。</p>
    <p v-if="!canRead" class="empty">当前角色无权查看项目安全窗口。</p>
    <p v-else-if="!projectId" class="empty">请选择项目。</p>
    <p v-else-if="busy" class="loading">正在核验窗口来源…</p>
    <p v-else-if="error" role="alert" class="error">{{ error }}</p>
    <p v-else-if="report?.mode === 'DISABLED'" class="empty">当前部署未开启在线观察；没有窗口结论可展示。</p>
    <template v-else-if="report?.mode === 'OBSERVE'">
      <p class="online-window-meta">来源：{{ report.source }} · 数据库快照：{{ when(report.as_of) }} · 仅本次读取时核验</p>
      <aside v-if="report.channel?.status === 'AUTO_PAUSED' && report.channel.last_reason === 'ONLINE_FIXED_RULE_CONFIRMED'" class="online-window-warning" aria-label="固定规则已暂停项目通道">
        <strong>当前通道已由双窗口固定规则暂停</strong>
        <span>暂停时间：{{ when(report.channel.updated_at) }}。该动作仅允许部署明确配置的单一受控 Harness 项目；不会自动探测或自动恢复，需项目所有者/系统管理员重新认证并提交人工恢复理由与证据引用。</span>
      </aside>
      <p v-else class="online-window-meta">当前通道：{{ channelStatus(report.channel?.status) }} · 本观察快照本身不触发动作；仅显式启用且限定受控 Harness 白名单时，两个相邻窗口命中才会暂停。恢复始终需要人工重新认证。</p>
      <p v-if="report.latest_action" class="online-window-meta">最近通道动作：{{ report.latest_action.action_type === 'RULE_AUTO_PAUSE' ? '规则双窗自动暂停' : '人工恢复' }} · {{ when(report.latest_action.created_at) }}</p>
      <aside v-if="report.coverage_gaps?.length" class="online-window-gap" aria-label="在线观察缺口">
        <strong>有分钟缺少观察窗口记录</strong>
        <p>仅根据本页相邻、同策略的已有窗口定位；无法判断当时有无调用，也不覆盖本页以外或策略切换的时间。缺口不计规则命中，不触发自动暂停。</p>
        <ul><li v-for="gap in report.coverage_gaps" :key="`${gap.policy_version}-${gap.from_inclusive}`">策略 v{{ gap.policy_version }} · {{ when(gap.from_inclusive) }} 至 {{ when(gap.until_exclusive) }}（终点不含），缺 {{ gap.missing_minutes }} 分钟 · {{ gap.evidence_state === 'PERSISTED_UNOBSERVED' ? `持久缺口记录于 ${when(gap.detected_at ?? null)}` : '仅本次读取推断' }}</li></ul>
      </aside>
      <p v-if="!report.items.length" class="empty">该项目尚无观察窗口；这不代表调用正常或规则未命中。</p>
      <div v-else class="online-window-list">
        <article v-for="row in report.items" :key="row.id" class="online-window-item">
          <div class="online-window-heading"><div><span class="label">{{ when(row.window_start) }} · 策略 v{{ row.policy_version }}</span><h3>{{ statusLabel(row.effective_status) }}</h3></div><span :class="['badge', row.effective_status.toLowerCase()]">{{ row.freshness }}</span></div>
          <p v-if="row.freshness === 'SOURCE_CHANGED_AT_READ'" class="online-window-warning">读取时发现来源已改变；持久状态 {{ row.persisted_status }} 不再作为完整结论使用。下方数值是原评估快照，不代表当前调用状态。</p>
          <div class="online-window-metrics"><span>新准入 <strong>{{ count(row.summary.admitted_count) }}</strong></span><span>项目策略拒绝 <strong>{{ count(row.summary.project_denied_count) }}</strong></span><span>同键重放 <strong>{{ count(row.summary.idempotency_replay_count) }}</strong></span><span>未知/未终结 <strong>{{ count(row.summary.unknown_or_unfinished_count) }}</strong></span><span>网关在途峰值 <strong>{{ count(row.summary.gateway_inflight_peak) }}</strong></span></div>
          <section v-if="row.summary.fixed_rule" class="online-fixed-rule" aria-label="固定故障重放规则结果">
            <div class="online-fixed-rule-heading"><span class="label">{{ row.summary.fixed_rule.version }}</span><strong>{{ ruleStatusLabel(row.summary.fixed_rule.status) }}</strong></div>
            <div class="online-window-metrics"><span>已准入样本 <strong>{{ row.summary.fixed_rule.admitted_count }} / {{ row.summary.fixed_rule.minimum_admitted }}</strong></span><span>确认未执行率 <strong>{{ percent(row.summary.fixed_rule.confirmed_failure_ratio) }} / {{ percent(row.summary.fixed_rule.confirmed_failure_threshold) }}</strong></span><span>同键重放率 <strong>{{ percent(row.summary.fixed_rule.same_key_replay_ratio) }} / {{ percent(row.summary.fixed_rule.same_key_replay_threshold) }}</strong></span></div>
            <p class="online-window-foot">判定原因：{{ row.summary.fixed_rule.reasons.map(ruleReasonLabel).join('、') || '无' }}。单窗结果只是观察；满足双窗条件时，已配置的受控 Harness 项目可自动暂停，不能自动恢复。</p>
          </section>
          <p v-if="row.effective_status === 'OPEN'" class="online-window-foot">尚未评估，不能据此认定字段完整或规则未命中。</p>
          <p v-else class="online-window-foot">质量：{{ row.quality_codes.join('、') || '无已记录缺项' }} · 评估：{{ when(row.assessed_at) }} · 复核：{{ when(row.last_verified_at) }} · 来源 SHA-256：<code>{{ row.source_hash ?? '无' }}</code></p>
        </article>
      </div>
    </template>
  </section>
</template>
