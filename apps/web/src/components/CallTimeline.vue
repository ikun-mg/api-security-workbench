<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ detail: Record<string, unknown> }>();
type Row = Record<string, unknown>;
type Item = { rank: number; at: string; kind: '调用' | '任务' | '人工' | '审计'; title: string; note: string };
const list = (value: unknown): Row[] => Array.isArray(value) ? value.filter((row): row is Row => !!row && typeof row === 'object') : [];
const str = (value: unknown) => value == null ? '' : String(value);
const STATES: Record<string, string> = { RECEIVED: '收到请求', READY_TO_SEND: '检查通过，准备发送', SENDING: '已发往上游', EXECUTION_CONFIRMED: '确认已执行',
  EXECUTION_UNKNOWN: '执行结果未知', CONFIRMED_NOT_EXECUTED: '确认未执行', MANUAL_REVIEW: '转人工复核', CLOSED: '已关闭', VALIDATION_REJECTED: '校验拒绝' };
// Steps of one admission transaction share a timestamp; the documented state order breaks the tie.
const ORDER = ['RECEIVED', 'READY_TO_SEND', 'SENDING'];
const ACTIONS: Record<string, string> = { GATEWAY_ADMITTED: '网关准入', GATEWAY_IDEMPOTENCY_REPLAY: '重复请求，返回原结果' };

const call = computed(() => (props.detail.call ?? {}) as Row);
const items = computed<Item[]>(() => {
  const rows: Item[] = [];
  for (const row of list(props.detail.transitions)) {
    const meta = (row.metadata ?? {}) as Row;
    const step = ORDER.indexOf(str(row.to_state));
    rows.push({ rank: step < 0 ? 4 : step, at: str(row.created_at), kind: '调用', title: STATES[str(row.to_state)] ?? str(row.to_state),
      note: [meta.policy_version && `策略 v${str(meta.policy_version)}`, str(meta.instance_id), str(meta.worker_id), str(meta.error_code)].filter(Boolean).join(' · ') });
  }
  for (const task of list(props.detail.tasks)) {
    rows.push({ rank: 5, at: str(task.created_at), kind: '任务', title: `创建自动任务 ${str(task.type)}`, note: `当前状态 ${str(task.status)}` });
    for (const attempt of list(task.attempts)) rows.push({ rank: 6, at: str(attempt.started_at), kind: '任务', title: `第 ${str(attempt.attempt_number)} 次核对`,
      note: [str(attempt.worker_id), str(attempt.outcome), str(attempt.error_code)].filter(Boolean).join(' · ') });
    const manual = task.manual_disposition as Row | null;
    if (manual) rows.push({ rank: 7, at: str(manual.created_at), kind: '人工', title: `人工处置 ${str(manual.decision)}`, note: str(manual.reason) });
  }
  for (const row of list(props.detail.audit_events)) rows.push({ rank: 3, at: str(row.created_at), kind: '审计', title: ACTIONS[str(row.action)] ?? str(row.action),
    note: `链序号 ${str(row.chain_sequence)} · ${str(row.event_hash).slice(0, 12)}` });
  return rows.filter(row => row.at).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.rank - b.rank);
});
function time(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : `${date.toLocaleTimeString('zh-CN', { hour12: false })}.${String(date.getMilliseconds()).padStart(3, '0')}`;
}
</script>

<template>
  <div class="call-timeline">
    <p class="call-id"><code>{{ call.request_id }}</code></p>
    <ol v-if="items.length"><li v-for="(item, index) in items" :key="index"><time>{{ time(item.at) }}</time><span class="kind">{{ item.kind }}</span><div><strong>{{ item.title }}</strong><small v-if="item.note">{{ item.note }}</small></div></li></ol>
    <p v-if="Array.isArray(detail.restricted_sections) && detail.restricted_sections.length" class="field-help">当前角色看不到自动任务部分。</p>
    <details><summary>原始记录</summary><pre>{{ JSON.stringify(detail, null, 2) }}</pre></details>
  </div>
</template>
