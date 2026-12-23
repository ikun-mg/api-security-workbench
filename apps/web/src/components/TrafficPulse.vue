<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Flow } from '../workbench/flow';

const props = defineProps<{ traffic: Flow['traffic'] }>();
const W = 440, H = 150, BASE = 126, TOP = 10, LEFT = 30, RIGHT = 12;
const hovered = ref<number | null>(null);
const showDenied = computed(() => props.traffic.some(row => row.denied !== null));
const max = computed(() => {
  const peak = Math.max(4, ...props.traffic.map(row => row.admitted + (row.denied ?? 0)));
  const step = [2, 5, 10, 20, 50, 100, 200, 500, 1000].find(value => peak <= value * 2) ?? Math.ceil(peak / 2);
  return step * 2;
});
const slot = computed(() => (W - LEFT - RIGHT) / Math.max(1, props.traffic.length));
const clock = (value: string) => new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const bars = computed(() => props.traffic.map((row, index) => {
  const scale = (BASE - TOP) / max.value, width = Math.min(24, slot.value * .6), x = LEFT + slot.value * index + (slot.value - width) / 2;
  const denied = row.denied ?? 0, low = row.admitted * scale, high = denied * scale, gap = low && high ? 2 : 0;
  return { row, x, slotX: LEFT + slot.value * index, time: clock(row.minute), admitted: column(x, BASE, low, width, !high), denied: column(x, BASE - low - gap, Math.max(0, high - gap), width, true) };
}));
function column(x: number, bottom: number, height: number, width: number, rounded: boolean): string {
  if (height <= 0) return '';
  const r = rounded ? Math.min(4, height) : 0, top = bottom - height;
  return `M${x} ${bottom}V${top + r}Q${x} ${top} ${x + r} ${top}H${x + width - r}Q${x + width} ${top} ${x + width} ${top + r}V${bottom}Z`;
}
const sum = (key: 'admitted' | 'denied') => props.traffic.reduce((value, row) => value + (row[key] ?? 0), 0);
const shown = computed(() => hovered.value === null ? null : bars.value[hovered.value]);
</script>

<template>
  <section class="pulse" aria-label="请求走势">
    <p class="pulse-legend">
      <template v-if="shown"><b>{{ shown.time }}</b></template><template v-else>每分钟请求，近 {{ traffic.length }} 分钟</template>
      <span class="admitted">放行 <b>{{ shown ? shown.row.admitted : sum('admitted') }}</b></span><span v-if="showDenied" class="denied">拦截 <b>{{ shown ? shown.row.denied : sum('denied') }}</b></span></p>
    <svg :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="`近 ${traffic.length} 分钟放行 ${sum('admitted')} 次${showDenied ? `，拦截 ${sum('denied')} 次` : ''}`" @mouseleave="hovered = null">
      <g v-for="tick in [0, max / 2, max]" :key="tick" class="tick"><line :x1="LEFT" :x2="W" :y1="BASE - tick / max * (BASE - TOP)" :y2="BASE - tick / max * (BASE - TOP)" /><text :x="LEFT - 8" :y="BASE - tick / max * (BASE - TOP) + 4" text-anchor="end">{{ tick }}</text></g>
      <g v-for="(bar, index) in bars" :key="bar.row.minute" :class="['bar', { dim: hovered !== null && hovered !== index }]">
        <path class="admitted" :d="bar.admitted" /><path class="denied" :d="bar.denied" />
        <text v-if="(bars.length - 1 - index) % 3 === 0" :x="bar.slotX + slot / 2" :y="H - 6" text-anchor="middle">{{ bar.time }}</text>
        <rect :x="bar.slotX" y="0" :width="slot" :height="H" @mouseenter="hovered = index"><title>{{ bar.time }} 放行 {{ bar.row.admitted }}{{ bar.row.denied === null ? '' : `，拦截 ${bar.row.denied}` }}</title></rect>
      </g>
    </svg>
    <div class="visually-hidden"><table><thead><tr><th>时间</th><th>放行</th><th>拦截</th></tr></thead><tbody><tr v-for="bar in bars" :key="bar.row.minute"><td>{{ bar.time }}</td><td>{{ bar.row.admitted }}</td><td>{{ bar.row.denied ?? '不可见' }}</td></tr></tbody></table></div>
  </section>
</template>
