<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { EChartsCoreOption, EChartsType } from 'echarts/core';
const props = defineProps<{ option: EChartsCoreOption; label: string }>();
const emit = defineEmits<{ select: [event: { dataType?: string; data?: unknown }] }>();
const select = (event: { dataType?: string; data?: unknown }) => emit('select', { dataType: event.dataType, data: event.data });
const host = ref<HTMLDivElement>();
const failed = ref(false);
let chart: EChartsType | undefined;
let observer: ResizeObserver | undefined;
let preference: MediaQueryList | undefined;
let disposed = false;
const resize = () => chart?.resize();
function update() {
  chart?.setOption({ ...props.option, animation: !preference?.matches, animationDuration: 600, animationDurationUpdate: 500, animationEasing: 'cubicOut' }, { notMerge: false, replaceMerge: ['series'] });
}
onMounted(async () => {
  try {
    const engine = await import('../visualization/echarts');
    if (disposed || !host.value) return;
    preference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    preference?.addEventListener('change', update);
    chart = engine.init(host.value, undefined, { renderer: 'svg' });
    chart.on('click', select);
    update();
    if (typeof ResizeObserver !== 'undefined') { observer = new ResizeObserver(resize); observer.observe(host.value); }
    window.addEventListener('resize', resize);
  } catch { failed.value = true; }
});
watch(() => props.option, update, { deep: true });
onBeforeUnmount(() => {
  disposed = true;
  observer?.disconnect();
  preference?.removeEventListener('change', update);
  window.removeEventListener('resize', resize);
  chart?.dispose();
});
</script>

<template>
  <div class="data-chart" role="figure" :aria-label="label">
    <div ref="host" class="chart-canvas" :aria-label="label" />
    <p v-if="failed" role="status" class="chart-fallback">图表暂不可用，请展开下方数据表查看实际结果。</p>
  </div>
</template>

<style scoped>
.data-chart { position: relative; min-width: 0; }
.chart-canvas { width: 100%; height: 300px; }
.chart-fallback { position: absolute; inset: 35% 1rem auto; text-align: center; color: var(--muted); line-height: 1.7; }
@media (max-width: 600px) { .chart-canvas { height: 310px; } }
</style>
