<script setup lang="ts">
import { computed } from 'vue';
import type { ModuleRow, Target } from '../workbench/modules';

const props = defineProps<{ modules: ModuleRow[]; updatedAt: string | null }>();
defineEmits<{ open: [target: Target] }>();
const LEVELS = { ok: '正常', attention: '需关注', blocked: '异常', idle: '无数据' };
const count = (level: ModuleRow['level']) => props.modules.filter(item => item.level === level).length;
const summary = computed(() => (['blocked', 'attention', 'ok', 'idle'] as const).filter(level => count(level)).map(level => ({ level, text: `${LEVELS[level]} ${count(level)}` })));
</script>

<template>
  <section class="panel module-panel" aria-label="模块总览">
    <div class="module-summary">
      <p><span v-for="item in summary" :key="item.level" :class="['module-level', item.level]">{{ item.text }}</span></p>
      <small v-if="updatedAt">{{ new Date(updatedAt).toLocaleTimeString('zh-CN') }} 更新</small>
    </div>
    <ul class="module-list">
      <li v-for="item in modules" :key="item.code" :data-module="item.code">
        <span :class="['module-level', item.level]">{{ LEVELS[item.level] }}</span>
        <div class="module-name"><strong>{{ item.name }}</strong><small>{{ item.code }} · {{ item.duty }}</small></div>
        <div class="module-facts">
          <p v-if="item.reason" class="module-reason">{{ item.reason }}</p>
          <dl v-if="item.facts.length"><div v-for="fact in item.facts" :key="fact.label"><dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd></div></dl>
          <small v-if="item.unmonitored">{{ item.unmonitored }}</small>
        </div>
        <div class="module-links"><button v-for="link in item.links" :key="link.target" type="button" class="quiet" @click="$emit('open', link.target)">{{ link.label }}</button></div>
      </li>
    </ul>
  </section>
</template>
