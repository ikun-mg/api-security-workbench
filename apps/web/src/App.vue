<script setup lang="ts">
import { onMounted, ref } from 'vue';

type ApiState = 'checking' | 'online' | 'offline';

const apiState = ref<ApiState>('checking');
const requestId = ref('尚未取得');
const checkedAt = ref('尚未检查');

async function checkApi(): Promise<void> {
  apiState.value = 'checking';
  try {
    const response = await fetch('/api/v1/health/live', {
      headers: { 'x-client-request-id': `dashboard-${Date.now()}` },
    });
    requestId.value = response.headers.get('x-request-id') ?? '响应未提供';
    apiState.value = response.ok ? 'online' : 'offline';
  } catch {
    apiState.value = 'offline';
    requestId.value = 'API 不可达';
  }
  checkedAt.value = new Date().toLocaleString('zh-CN');
}

onMounted(checkApi);
</script>

<template>
  <main class="shell">
    <header class="hero">
      <p class="eyebrow">SECURE API CONTROL PLANE</p>
      <h1>API 安全调用与自动化管控系统</h1>
      <p class="subtitle">
        统一身份、策略、调用状态、自动处置与证据追踪的工程控制面。
      </p>
    </header>

    <section class="status-grid" aria-label="系统状态">
      <article class="status-card">
        <span class="label">API 进程</span>
        <strong :class="['state', apiState]">{{ apiState }}</strong>
        <button type="button" @click="checkApi">重新检查</button>
      </article>
      <article class="status-card">
        <span class="label">Request ID</span>
        <code>{{ requestId }}</code>
        <small>用于关联浏览器、入口和后端日志</small>
      </article>
      <article class="status-card">
        <span class="label">最近检查</span>
        <strong>{{ checkedAt }}</strong>
        <small>健康不等于业务功能已验证</small>
      </article>
    </section>

    <section class="principles">
      <h2>当前工程基线</h2>
      <div class="principle-list">
        <p><b>默认拒绝</b><span>授权状态无法确认时不发送上游</span></p>
        <p><b>状态真实</b><span>超时进入执行未知，不盲目重发</span></p>
        <p><b>证据优先</b><span>所有结论必须回到原始记录</span></p>
      </div>
    </section>
  </main>
</template>
