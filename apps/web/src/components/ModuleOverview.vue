<script setup lang="ts">
import { computed } from 'vue';
import type { Flow } from '../workbench/flow';
import type { ModuleRow, Target } from '../workbench/modules';
import TrafficPulse from './TrafficPulse.vue';

const props = defineProps<{ modules: ModuleRow[]; traffic: Flow['traffic']; updatedAt: string | null }>();
defineEmits<{ open: [target: Target] }>();
const LEVELS = { ok: '正常', attention: '需关注', blocked: '异常', idle: '无数据' };
const by = (level: ModuleRow['level']) => props.modules.filter(item => item.level === level);
const headline = computed(() => {
  const [blocked, attention, idle] = [by('blocked'), by('attention'), by('idle')];
  if (blocked.length) return { level: 'blocked', text: `${blocked.length} 个模块异常`, names: blocked };
  if (attention.length) return { level: 'attention', text: `${attention.length} 个模块需要关注`, names: attention };
  if (idle.length) return { level: 'idle', text: `${idle.length} 个模块没有数据`, names: idle };
  return { level: 'ok', text: `${props.modules.length} 个模块全部正常`, names: [] };
});
// Two nodes can be down together, so each link reports only the modules at its own ends.
const down = (...codes: string[]) => props.modules.some(item => codes.includes(item.code) && item.level === 'blocked');
// Dots move only while calls were admitted in the current or previous minute.
const moving = computed(() => props.traffic.slice(-2).some(row => row.admitted > 0));
const links = computed(() => [
  { id: 'call', label: '请求', dir: 'right', off: down('P04') }, { id: 'forward', label: '转发', dir: 'right', off: down('P02', 'P04') },
  { id: 'identity', label: '归属', dir: 'down', off: down('P01') }, { id: 'policy', label: '限权', dir: 'down', off: false }, { id: 'ban', label: '拦截', dir: 'down', off: false },
  { id: 'record', label: '留痕', dir: 'down', off: false }, { id: 'control', label: '检测 · 暂停', dir: 'both', off: down('P05') }, { id: 'reconcile', label: '核对', dir: 'up', off: down('P05', 'P02') },
]);
</script>

<template>
  <section class="module-map" aria-label="模块总览">
    <header class="map-head">
      <span :class="['map-signal', headline.level]" aria-hidden="true"></span>
      <div><h3>{{ headline.text }}</h3><p v-if="headline.names.length">{{ headline.names.map(item => item.reason ? `${item.name}：${item.reason}` : item.name).join('；') }}</p></div>
      <time v-if="updatedAt">{{ new Date(updatedAt).toLocaleTimeString('zh-CN') }} 更新</time>
    </header>
    <div class="map-grid">
      <div class="map-caller"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18v11H3zM8 20h8M12 16v4" /></svg><strong>调用方</strong><small>持项目令牌</small></div>
      <div v-for="link in links" :key="link.id" :class="['map-link', `link-${link.id}`, link.dir, { off: link.off, moving: moving && !link.off && ['call', 'forward', 'record'].includes(link.id) }]" aria-hidden="true"><i></i><span>{{ link.label }}</span></div>
      <article v-for="item in modules" :key="item.code" :data-module="item.code" :class="['node', `node-${item.code.toLowerCase()}`, item.level]">
        <header><div><h4>{{ item.name }}</h4><small>{{ item.code }} · {{ item.duty }}</small></div><span class="node-level">{{ LEVELS[item.level] }}</span></header>
        <p v-if="item.reason" class="node-reason">{{ item.reason }}</p>
        <dl v-if="item.facts.length" class="module-facts"><div v-for="fact in item.facts" :key="fact.label"><dd>{{ fact.value }}</dd><dt>{{ fact.label }}</dt></div></dl>
        <TrafficPulse v-if="item.code === 'P04' && traffic.length" :traffic="traffic" />
        <small v-if="item.unmonitored" class="node-note">{{ item.unmonitored }}</small>
        <footer><button v-for="link in item.links" :key="link.target" type="button" @click="$emit('open', link.target)">{{ link.label }}</button></footer>
      </article>
    </div>
  </section>
</template>
