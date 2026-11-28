<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import ProjectManagement from './components/ProjectManagement.vue';
import RuleEvaluation from './components/RuleEvaluation.vue';
import OnlineRuleWindows from './components/OnlineRuleWindows.vue';

type Project = { id: string; name: string; slug: string; status: string };
type Call = { id: string; request_id: string; state: string; model: string; error_code: string | null; created_at: string };
type Task = { id: string; type: string; status: string; attempt_count: number; last_error_code: string | null; manual_disposition?: { decision: string; evidence_reference: string | null } | null };
type Identity = { system_role: string; mfa_enabled: boolean; memberships?: Array<{ project_id: string; role: string }> };
type NodeRow = { instance_id: string; role: string; freshness: string; last_seen_at: string };
type Overview = {
  counts: { calls: number; execution_unknown: number; denied_events: number; automation_tasks: number; manual_required: number };
  channel: { status: string; consecutive_failures: number; probe_attempts: number };
  updated_at: string;
  data_scope: { authority: string; upstream: string; missing: string[] };
};

const email = ref('');
const password = ref('');
const otp = ref('');
const token = ref('');
const mfaEnrollment = ref<{ secret: string; otpauth_uri: string } | null>(null);
const enrollmentCode = ref('');
const identity = ref<Identity | null>(null);
const projects = ref<Project[]>([]);
const selectedProjectId = ref('');
const workspaceView = ref('experiments');
const workspaceViews = [
  { id: 'experiments', label: '实验分析', caption: '固定规则 · 五类场景', index: '01' },
  { id: 'evidence', label: '调用与任务', caption: '网关记录与执行状态', index: '02' },
  { id: 'online', label: '在线观察', caption: '权威窗口与来源核验', index: '03' },
  { id: 'settings', label: '项目设置', caption: '成员、凭据与策略', index: '04' },
];
const overview = ref<Overview | null>(null);
const calls = ref<Call[]>([]);
const tasks = ref<Task[]>([]);
const tasksAvailable = ref(true);
const nodes = ref<NodeRow[]>([]);
const selectedCall = ref<Record<string, unknown> | null>(null);
const loading = ref(false);
const error = ref('');
const apiState = ref<'checking' | 'online' | 'offline'>('checking');
const dispositionTaskId = ref('');
const dispositionDecision = ref<'CONFIRM_EXECUTED' | 'CONFIRM_NOT_EXECUTED' | 'CANCEL'>('CANCEL');
const dispositionReason = ref('');
const dispositionEvidence = ref('');
const dispositionPassword = ref('');
const dispositionOtp = ref('');

class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const selectedProject = computed(() => projects.value.find(project => project.id === selectedProjectId.value));
const selectedProjectRole = computed(() => identity.value?.memberships?.find(item => item.project_id === selectedProjectId.value)?.role ?? null);
const canManageTasks = computed(() => identity.value?.system_role === 'SYSTEM_ADMIN' ||
  identity.value?.memberships?.some(item => item.project_id === selectedProjectId.value && item.role === 'PROJECT_OWNER'));

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('accept', 'application/json');
  if (token.value) headers.set('authorization', `Bearer ${token.value}`);
  if (init.body) headers.set('content-type', 'application/json');
  const response = await fetch(`/api/v1${path}`, { ...init, headers });
  if (!response.ok) throw new ApiError(response.status, response.status === 401 ? '身份验证失败或会话已失效' : `请求失败（${response.status}）`);
  return response.json() as Promise<T>;
}

async function checkApi(): Promise<void> {
  apiState.value = 'checking';
  try {
    const response = await fetch('/api/v1/health/live');
    apiState.value = response.ok ? 'online' : 'offline';
  } catch { apiState.value = 'offline'; }
}

async function login(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const result = await request<{ token: string }>('/auth/login', {
      method: 'POST', body: JSON.stringify({ email: email.value, password: password.value, ...(otp.value ? { otp: otp.value } : {}) }),
    });
    token.value = result.token;
    password.value = '';
    otp.value = '';
    identity.value = await request<Identity>('/auth/me');
    if (identity.value.system_role === 'SYSTEM_ADMIN' && !identity.value.mfa_enabled) {
      mfaEnrollment.value = await request<{ secret: string; otpauth_uri: string }>('/auth/mfa/enroll', { method: 'POST' });
      return;
    }
    projects.value = await request<Project[]>('/projects');
    selectedProjectId.value = projects.value[0]?.id ?? '';
    if (selectedProjectId.value) await loadWorkspace();
  } catch (caught) { error.value = caught instanceof Error ? caught.message : '登录失败'; }
  finally { loading.value = false; }
}

function beginDisposition(taskId: string): void {
  dispositionTaskId.value = taskId;
  dispositionDecision.value = 'CANCEL';
  dispositionReason.value = '';
  dispositionEvidence.value = '';
}

async function submitDisposition(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    await request('/auth/reauth', { method: 'POST', body: JSON.stringify({ password: dispositionPassword.value, otp: dispositionOtp.value }) });
    await request(`/projects/${selectedProjectId.value}/automation-tasks/${dispositionTaskId.value}/disposition`, {
      method: 'POST', body: JSON.stringify({ decision: dispositionDecision.value, reason: dispositionReason.value,
        ...(dispositionEvidence.value ? { evidence_reference: dispositionEvidence.value } : {}) }),
    });
    dispositionTaskId.value = '';
    await loadWorkspace();
  } catch (caught) { error.value = caught instanceof Error ? caught.message : '人工处置失败'; }
  finally { dispositionPassword.value = ''; dispositionOtp.value = ''; loading.value = false; }
}

async function confirmEnrollment(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const previouslySelectedProjectId = selectedProjectId.value;
    await request('/auth/mfa/confirm', { method: 'POST', body: JSON.stringify({ code: enrollmentCode.value }) });
    mfaEnrollment.value = null;
    enrollmentCode.value = '';
    identity.value = await request<Identity>('/auth/me');
    projects.value = await request<Project[]>('/projects');
    selectedProjectId.value = projects.value.find(project => project.id === previouslySelectedProjectId)?.id ?? projects.value[0]?.id ?? '';
    if (selectedProjectId.value) await loadWorkspace();
  } catch (caught) { error.value = caught instanceof Error ? caught.message : 'MFA 确认失败'; }
  finally { loading.value = false; }
}

async function startEnrollment(): Promise<void> {
  error.value = '';
  try { mfaEnrollment.value = await request<{ secret: string; otpauth_uri: string }>('/auth/mfa/enroll', { method: 'POST' }); }
  catch (caught) { error.value = caught instanceof Error ? caught.message : 'MFA 设置失败'; }
}

async function loadWorkspace(): Promise<void> {
  if (!selectedProjectId.value) return;
  const projectId = selectedProjectId.value;
  loading.value = true;
  error.value = '';
  selectedCall.value = null;
  overview.value = null;
  calls.value = [];
  tasks.value = [];
  nodes.value = [];
  const base = `/projects/${projectId}`;
  try {
    const [overviewResult, callsResult, tasksResult, nodesResult] = await Promise.all([
      request<Overview>(`${base}/observability/overview`),
      request<{ items: Call[] }>(`${base}/calls?limit=50`),
      request<{ items: Task[] }>(`${base}/automation-tasks?limit=50`).catch((caught) => {
        if (caught instanceof ApiError && [403, 404].includes(caught.status)) return null;
        throw caught;
      }),
      request<{ items: NodeRow[] }>(`${base}/nodes`),
    ]);
    if (selectedProjectId.value !== projectId) return;
    overview.value = overviewResult;
    calls.value = callsResult.items;
    tasksAvailable.value = tasksResult !== null;
    tasks.value = tasksResult?.items ?? [];
    nodes.value = nodesResult.items;
  } catch (caught) { if (selectedProjectId.value === projectId) error.value = caught instanceof Error ? caught.message : '证据数据加载失败'; }
  finally { if (selectedProjectId.value === projectId) loading.value = false; }
}

async function refreshIdentityAndProjects(preferredProjectId?: string): Promise<void> {
  try {
    identity.value = await request<Identity>('/auth/me');
    projects.value = await request<Project[]>('/projects');
    selectedProjectId.value = projects.value.find(project => project.id === preferredProjectId)?.id ??
      projects.value.find(project => project.id === selectedProjectId.value)?.id ?? projects.value[0]?.id ?? '';
    if (selectedProjectId.value) await loadWorkspace();
    else { overview.value = null; calls.value = []; tasks.value = []; nodes.value = []; }
  } catch (caught) { error.value = caught instanceof Error ? caught.message : '项目刷新失败'; }
}

function expireSession(): void {
  token.value = '';
  identity.value = null;
  projects.value = [];
  selectedProjectId.value = '';
  overview.value = null;
  calls.value = [];
  tasks.value = [];
  nodes.value = [];
  selectedCall.value = null;
  error.value = '会话已失效，请重新登录';
}

async function showCall(requestId: string): Promise<void> {
  error.value = '';
  try { selectedCall.value = await request<Record<string, unknown>>(`/projects/${selectedProjectId.value}/calls/${requestId}`); }
  catch (caught) { error.value = caught instanceof Error ? caught.message : '调用详情加载失败'; }
}

async function exportEvidence(format: 'json' | 'csv'): Promise<void> {
  error.value = '';
  try {
    const response = await fetch(`/api/v1/projects/${selectedProjectId.value}/evidence/export?format=${format}`, {
      headers: { authorization: `Bearer ${token.value}` },
    });
    if (!response.ok) throw new Error(`导出失败（${response.status}）`);
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = `evidence-${selectedProjectId.value}.${format}`;
    link.click();
    URL.revokeObjectURL(url);
  } catch (caught) { error.value = caught instanceof Error ? caught.message : '导出失败'; }
}

async function signOut(): Promise<void> {
  error.value = '';
  try { await request<{ revoked: boolean }>('/auth/logout', { method: 'POST' }); }
  catch (caught) { error.value = caught instanceof Error ? `${caught.message}；本地会话已清除` : '服务端退出失败；本地会话已清除'; }
  finally {
    token.value = '';
    identity.value = null;
    mfaEnrollment.value = null;
    projects.value = [];
    overview.value = null;
    selectedCall.value = null;
  }
}

onMounted(checkApi);
</script>

<template>
  <main class="shell">
    <header class="topbar">
      <div class="brand"><span class="brand-mark" aria-hidden="true">S<span>·</span></span><div><h1>API 安全管控</h1><p class="eyebrow">调用网关 · 规则管控 · 运行证据</p></div></div>
      <div class="topbar-meta"><span class="environment-label">本地工作台</span><span :class="['health', apiState]">{{ apiState === 'online' ? 'API 已连接' : apiState === 'offline' ? 'API 未连接' : '检查连接中' }}</span></div>
    </header>

    <section v-if="!token" class="login panel">
      <div class="login-intro"><p class="eyebrow">SECURITY, WITH EVIDENCE.</p><h2>每一次调用，<br>都有据可查。</h2><p>固定规则判定、自动任务与运行证据，在同一工作台查看。</p><div class="login-features"><span>01 / 规则实验</span><span>02 / 调用追踪</span><span>03 / 安全管控</span></div><p class="login-footnote">会话仅保存在页面内存，刷新后需重新登录。</p></div>
      <form @submit.prevent="login">
        <label>邮箱<input v-model="email" type="email" autocomplete="username" required></label>
        <label>密码<input v-model="password" type="password" autocomplete="current-password" required></label>
        <label>动态验证码（如已启用）<input v-model="otp" inputmode="numeric" pattern="[0-9]{6}" maxlength="6"></label>
        <button type="submit" :disabled="loading">{{ loading ? '验证中…' : '登录' }}</button>
      </form>
    </section>

    <section v-else-if="mfaEnrollment" class="login panel">
      <div><h2>{{ identity?.system_role === 'SYSTEM_ADMIN' ? '管理员安全初始化' : 'MFA 安全设置' }}</h2><p>请将一次性密钥导入验证器，确认成功后密钥将不再显示。项目管理的近期复验需要 MFA。</p></div>
      <form @submit.prevent="confirmEnrollment">
        <label>一次性密钥<input :value="mfaEnrollment.secret" readonly autocomplete="off"></label>
        <label>动态验证码<input v-model="enrollmentCode" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required></label>
        <button type="submit" :disabled="loading">{{ loading ? '确认中…' : '确认并继续' }}</button>
      </form>
    </section>

    <template v-else>
      <nav class="toolbar panel" aria-label="项目控制">
        <label>当前项目<select v-model="selectedProjectId" @change="loadWorkspace"><option v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }} · {{ project.status }}</option></select></label>
        <div class="actions"><button type="button" @click="loadWorkspace">刷新</button><button type="button" @click="exportEvidence('json')">导出 JSON</button><button type="button" @click="exportEvidence('csv')">导出 CSV</button><button type="button" class="quiet" @click="signOut">退出</button></div>
      </nav>

      <nav class="workspace-nav" aria-label="工作台导航">
        <button v-for="view in workspaceViews" :key="view.id" type="button" :aria-pressed="workspaceView === view.id" :aria-controls="'view-' + view.id" @click="workspaceView = view.id">
          <span class="nav-index">{{ view.index }}</span><span><strong>{{ view.label }}</strong><small>{{ view.caption }}</small></span>
        </button>
      </nav>

      <div id="view-settings" v-show="workspaceView === 'settings'" class="workspace-view">
      <ProjectManagement
        :session-token="token"
        :project-id="selectedProjectId"
        :project="selectedProject ?? null"
        :system-role="identity?.system_role ?? 'NONE'"
        :project-role="selectedProjectRole"
        :mfa-enabled="identity?.mfa_enabled ?? false"
        @projects-changed="refreshIdentityAndProjects"
        @identity-changed="refreshIdentityAndProjects()"
        @enroll-mfa="startEnrollment"
        @session-expired="expireSession"
      />
      </div>

      <div id="view-experiments" v-show="workspaceView === 'experiments'" class="workspace-view">
      <RuleEvaluation :session-token="token" :can-run-development-search="identity?.system_role === 'SYSTEM_ADMIN'" />
      </div>

      <div id="view-online" v-show="workspaceView === 'online'" class="workspace-view">
      <OnlineRuleWindows
        :session-token="token"
        :project-id="selectedProjectId"
        :system-role="identity?.system_role ?? 'NONE'"
        :project-role="selectedProjectRole"
        @session-expired="expireSession"
      />
      </div>

      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <p v-if="loading" role="status" class="loading">正在读取权威记录…</p>
      <p v-if="!selectedProjectId" class="empty panel">当前账号没有可访问的项目。</p>

      <div id="view-evidence" v-show="workspaceView === 'evidence'" class="workspace-view">
      <template v-if="overview && selectedProject">
        <section class="context panel">
          <div><span class="label">项目</span><strong>{{ selectedProject.name }}</strong></div>
          <div><span class="label">权威数据</span><strong>{{ overview.data_scope.authority }}</strong></div>
          <div><span class="label">上游证据</span><strong>{{ overview.data_scope.upstream }}</strong></div>
          <div><span class="label">更新时间</span><strong>{{ new Date(overview.updated_at).toLocaleString('zh-CN') }}</strong></div>
        </section>

        <section class="metrics" aria-label="项目指标">
          <article><span>调用总数</span><strong>{{ overview.counts.calls }}</strong></article>
          <article :class="{ alert: overview.counts.execution_unknown > 0 }"><span>执行未知</span><strong>{{ overview.counts.execution_unknown }}</strong></article>
          <article><span>自动任务</span><strong>{{ overview.counts.automation_tasks }}</strong></article>
          <article :class="{ alert: overview.counts.manual_required > 0 }"><span>需人工介入</span><strong>{{ overview.counts.manual_required }}</strong></article>
          <article><span>拒绝事件</span><strong>{{ overview.counts.denied_events }}</strong></article>
          <article><span>通道状态</span><strong>{{ overview.channel.status }}</strong></article>
        </section>

        <section class="grid">
          <article class="panel table-panel">
            <div class="section-title"><div><h2>调用记录</h2></div><span>{{ calls.length }} 条</span></div>
            <div class="table-scroll"><table><thead><tr><th>Request ID</th><th>状态</th><th>模型</th><th>时间</th></tr></thead><tbody><tr v-for="call in calls" :key="call.id" tabindex="0" @click="showCall(call.request_id)" @keydown.enter="showCall(call.request_id)"><td><code>{{ call.request_id }}</code></td><td><span :class="['badge', call.state.toLowerCase()]">{{ call.state }}</span></td><td>{{ call.model }}</td><td>{{ new Date(call.created_at).toLocaleString('zh-CN') }}</td></tr><tr v-if="!calls.length"><td colspan="4" class="empty">暂无调用证据</td></tr></tbody></table></div>
          </article>

          <aside class="panel detail">
            <h2>调用证据链</h2>
            <pre v-if="selectedCall">{{ JSON.stringify(selectedCall, null, 2) }}</pre>
            <p v-else class="empty">选择一条调用记录，查看状态转换、任务尝试和审计事件。</p>
          </aside>
        </section>

        <section class="grid lower">
          <article class="panel table-panel"><div class="section-title"><div><h2>自动任务</h2></div></div><div class="table-scroll"><table><thead><tr><th>类型</th><th>状态</th><th>尝试</th><th>结果</th><th>处置</th></tr></thead><tbody><tr v-for="task in tasks" :key="task.id"><td>{{ task.type }}</td><td><span :class="['badge', task.status.toLowerCase()]">{{ task.status }}</span></td><td>{{ task.attempt_count }}</td><td>{{ task.manual_disposition?.decision ?? task.last_error_code ?? '—' }}</td><td><button v-if="canManageTasks && task.status === 'MANUAL_REQUIRED'" type="button" @click="beginDisposition(task.id)">人工处置</button><span v-else>—</span></td></tr><tr v-if="!tasks.length"><td colspan="5" class="empty">{{ tasksAvailable ? '暂无自动任务' : '当前角色无权查看任务安全视图' }}</td></tr></tbody></table></div>
            <form v-if="dispositionTaskId" class="manual-form" @submit.prevent="submitDisposition">
              <label>处置决定<select v-model="dispositionDecision"><option value="CANCEL">取消自动任务</option><option value="CONFIRM_EXECUTED">确认已执行</option><option value="CONFIRM_NOT_EXECUTED">确认未执行</option></select></label>
              <label>处置理由<textarea v-model="dispositionReason" minlength="20" maxlength="500" required></textarea></label>
              <label>证据引用（确认执行结论时必填）<input v-model="dispositionEvidence" pattern="[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}"></label>
              <label>当前密码<input v-model="dispositionPassword" type="password" autocomplete="current-password" required></label>
              <label>动态验证码<input v-model="dispositionOtp" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required></label>
              <button type="submit" :disabled="loading">复验并提交</button>
            </form>
          </article>
          <article class="panel nodes"><div class="section-title"><div><h2>运行节点</h2></div></div><ul><li v-for="node in nodes" :key="node.instance_id"><div><strong>{{ node.instance_id }}</strong><span>{{ node.role }}</span></div><span :class="['badge', node.freshness.toLowerCase()]">{{ node.freshness }}</span></li><li v-if="!nodes.length" class="empty">暂无节点心跳</li></ul></article>
        </section>
      </template>
      </div>
    </template>
  </main>
</template>
