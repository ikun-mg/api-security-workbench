<script setup lang="ts">
import type { AuditRow } from '../workbench/flow';

defineProps<{ events: AuditRow[] | null }>();
defineEmits<{ open: [] }>();
const NAMES: Record<string, string> = { GATEWAY_ADMITTED: '请求放行', GATEWAY_IDEMPOTENCY_REPLAY: '重复请求，返回原结果', GATEWAY_REQUEST: '请求被拦截',
  ONLINE_FIXED_RULE_AUTO_PAUSE: '规则连续命中，通道自动暂停', CHANNEL_MANUAL_RESUME: '人工恢复通道', AUTOMATION_MANUAL_DISPOSITION: '人工处置任务',
  HARNESS_SCENARIO_ARM: '设置模拟上游异常', PROJECT_API_BAN_CREATE: '设置接口封禁', PROJECT_API_BAN_REVOKE: '解除接口封禁', PROJECT_TOKEN_ISSUE: '签发项目令牌',
  LOCAL_WORKBENCH_PROJECT_CREATED: '创建工作台项目' };
const tone = (row: AuditRow) => row.action === 'ONLINE_FIXED_RULE_AUTO_PAUSE' || row.outcome === 'DENIED' ? 'stop' : /RESUME|DISPOSITION|BAN|ARM/.test(row.action) ? 'act' : 'pass';
</script>

<template>
  <section class="panel recent" aria-label="最近动态">
    <div class="section-title"><h2>最近动态</h2><button v-if="events" type="button" class="link" @click="$emit('open')">全部审计</button></div>
    <p v-if="!events" class="empty">当前角色无权查看。</p>
    <p v-else-if="!events.length" class="empty">还没有记录。</p>
    <ol v-else><li v-for="row in events.slice(0, 6)" :key="row.id" :class="tone(row)"><time>{{ new Date(row.created_at).toLocaleTimeString('zh-CN', { hour12: false }) }}</time><span>{{ NAMES[row.action] ?? row.action }}</span><code v-if="row.code">{{ row.code }}</code></li></ol>
  </section>
</template>
