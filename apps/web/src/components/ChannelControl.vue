<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { channelLabel, type Flow } from '../workbench/flow';

const props = defineProps<{ sessionToken: string; projectId: string; flow: Flow | null; canManage: boolean }>();
const emit = defineEmits<{ changed: []; 'go-access': []; 'session-expired': [] }>();
const reason = ref(''); const evidence = ref(''); const password = ref(''); const otp = ref('');
const busy = ref(false); const error = ref(''); const notice = ref('');
const channel = computed(() => props.flow?.channel ?? null);
const resumable = computed(() => props.canManage && channel.value?.status === 'AUTO_PAUSED' && channel.value.last_reason === 'ONLINE_FIXED_RULE_CONFIRMED');
const REASONS: Record<string, string> = { ONLINE_FIXED_RULE_CONFIRMED: '连续两个分钟窗口命中固定规则', MANUAL_RULE_RESUME: '规则暂停后已人工恢复' };

function clear(): void { reason.value = ''; evidence.value = ''; password.value = ''; otp.value = ''; error.value = ''; notice.value = ''; }
watch(() => [props.projectId, props.sessionToken], clear);

async function post(path: string, body: unknown): Promise<void> {
  const response = await fetch(`/api/v1${path}`, { method: 'POST', body: JSON.stringify(body),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${props.sessionToken}` } });
  if (response.status === 401 && path !== '/auth/reauth') emit('session-expired');
  if (!response.ok) throw new Error(path === '/auth/reauth' ? '复验失败，请核对密码并使用新的动态验证码' : `恢复失败（${response.status}）`);
}
async function resume(): Promise<void> {
  if (busy.value || !resumable.value) return;
  busy.value = true; error.value = ''; notice.value = '';
  try {
    await post('/auth/reauth', { password: password.value, otp: otp.value });
    await post(`/projects/${props.projectId}/channel/resume`, { reason: reason.value, evidence_reference: evidence.value });
    clear();
    notice.value = '通道已恢复，操作已写入审计';
    emit('changed');
  } catch (caught) { error.value = caught instanceof Error ? caught.message : '恢复失败'; }
  finally { password.value = ''; otp.value = ''; busy.value = false; }
}
</script>

<template>
  <section class="panel channel-control" aria-label="通道与封禁">
    <div class="section-title"><div><h2>通道与封禁</h2></div><span v-if="channel" :class="['badge', channel.status === 'ACTIVE' ? 'active' : 'denied']">{{ channelLabel(channel.status) }}</span></div>
    <div class="channel-body">
      <p v-if="channel?.last_reason">{{ REASONS[channel.last_reason] ?? channel.last_reason }}<template v-if="channel.updated_at"> · {{ new Date(channel.updated_at).toLocaleString('zh-CN') }}</template></p>
      <p v-else>通道没有暂停记录。</p>
      <form v-if="resumable" @submit.prevent="resume">
        <label>恢复理由（至少 20 字）<textarea v-model="reason" minlength="20" maxlength="500" rows="2" required></textarea></label>
        <label>证据引用<input v-model.trim="evidence" pattern="[A-Za-z0-9][A-Za-z0-9._:/-]{2,159}" placeholder="例如 EVD-LOCAL-001" required></label>
        <label>当前密码<input v-model="password" type="password" autocomplete="current-password" required></label>
        <label>动态验证码<input v-model="otp" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required></label>
        <button type="submit" :disabled="busy">{{ busy ? '提交中…' : '复验并恢复通道' }}</button>
      </form>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <p v-if="notice" role="status" class="scope-note">{{ notice }}</p>
      <h3>生效中的接口封禁</h3>
      <ul v-if="flow?.disposition?.active_bans.length" class="manage-list"><li v-for="ban in flow.disposition.active_bans" :key="ban.id"><span>{{ ban.operation }}</span><span>到期 {{ new Date(ban.expires_at).toLocaleString('zh-CN') }}</span></li></ul>
      <p v-else>{{ flow?.disposition ? '没有生效中的封禁。' : '当前角色无权查看。' }}</p>
      <button type="button" class="quiet" @click="emit('go-access')">到项目接入设置或解除封禁</button>
    </div>
  </section>
</template>
