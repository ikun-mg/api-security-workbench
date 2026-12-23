<script setup lang="ts">
import type { Stage, StageId } from '../workbench/flow';

defineProps<{ stages: Stage[]; selected: StageId }>();
defineEmits<{ select: [id: StageId] }>();
const LEVELS = { ok: '正常', attention: '需关注', blocked: '已阻断', idle: '未启用或不可见' };
</script>

<template>
  <nav class="flow-rail" aria-label="系统运行流程">
    <button v-for="stage in stages" :key="stage.id" type="button" :class="['flow-stage', stage.level]" :aria-pressed="selected === stage.id" :aria-controls="'view-' + stage.id" @click="$emit('select', stage.id)">
      <span class="flow-stage-name"><i aria-hidden="true"></i>{{ stage.name }}<span class="visually-hidden">，{{ LEVELS[stage.level] }}</span></span>
      <strong>{{ stage.headline }}</strong>
      <small>{{ stage.detail }}</small>
    </button>
  </nav>
</template>
