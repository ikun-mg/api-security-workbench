<script setup lang="ts">
import { computed } from 'vue';
import type { Flow } from '../workbench/flow';
import { outcomeLinks, outcomeOption, type OutcomeLink } from '../workbench/outcomes';
import DataChart from './DataChart.vue';

const props = defineProps<{ flow: Flow }>();
// Polling returns a new object every time; the text key keeps the chart still until a count changes.
const key = computed(() => JSON.stringify(outcomeLinks(props.flow)));
const links = computed<OutcomeLink[]>(() => JSON.parse(key.value));
const option = computed(() => outcomeOption(links.value));
</script>

<template>
  <section class="panel outcomes" aria-label="请求去向">
    <div class="section-title"><h2>请求去向</h2><span>{{ flow.gateway ? '累计，不含令牌无效和格式错误的请求' : '仅放行部分，拦截数据需更高权限' }}</span></div>
    <DataChart v-if="links.length" :option="option" label="请求去向" />
    <p v-else class="empty">还没有请求。到「网关检查」发送一次，这里会显示它的去向。</p>
    <div v-if="links.length" class="visually-hidden"><table><tbody><tr v-for="link in links" :key="link.source + link.target"><td>{{ link.source }}</td><td>{{ link.target }}</td><td>{{ link.value }}</td></tr></tbody></table></div>
  </section>
</template>
