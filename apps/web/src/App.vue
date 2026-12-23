<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import ProjectManagement from './components/ProjectManagement.vue';
import RuleEvaluation from './components/RuleEvaluation.vue';
import OnlineRuleWindows from './components/OnlineRuleWindows.vue';
import FlowRail from './components/FlowRail.vue';
import GatewayConsole from './components/GatewayConsole.vue';
import CallTimeline from './components/CallTimeline.vue';
import ChannelControl from './components/ChannelControl.vue';
import ModuleOverview from './components/ModuleOverview.vue';
import RecentEvents from './components/RecentEvents.vue';
import RequestOutcomes from './components/RequestOutcomes.vue';
import { buildModules, type Target } from './workbench/modules';
import { buildStages, channelLabel, flowSignature, STAGE_NAMES, type Flow, type StageId } from './workbench/flow';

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
const workspaceView = ref('modules');
const stage = ref<StageId>('gateway');
const STAGE_HELP: Record<StageId, string> = {
  access: '项目成员、上游凭据、项目令牌、调用策略和接口封禁。敏感操作需要近期复验。',
  gateway: '用真实网关发送正常、违规或上游异常的请求，查看它停在哪一关。',
  evidence: '每次调用的执行状态。选中一条可看到从准入到处置的完整时间线。',
  online: '网关按分钟汇总的观察窗口和固定规则判定，读取时按来源重新核验。',
  disposition: '自动核对任务、人工处置，以及通道暂停与恢复。',
  audit: '按哈希链排列的审计事件，可导出为运行证据。',
};
const workspaceViews = [
  { id: 'modules', label: '模块总览', description: '系统如何运转，以及每个模块现在的状态。',
    icon: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z' },
  { id: 'flow', label: '全流程工作台', description: '',
    icon: 'M4 6h5v5H4zM15 6h5v5h-5zM9 8.5h6M17.5 11v3.5a2 2 0 0 1-2 2H9M9 14v5H4v-5z' },
  { id: 'experiments', label: '实验数据', description: '固定规则在五类合成场景上的离线回放结果：检出、误报、漏报与版本对比。',
    icon: 'M9 3h6M10 3v6l-5.5 9.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3M7.5 15h9' },
  { id: 'system', label: '运行节点', description: '各运行实例的角色和最近心跳。',
    icon: 'M3 12h4l3-8 4 16 3-8h4' },
];
const FLOW_POLL_MS = 3_000;
const flow = ref<Flow | null>(null);
const flowError = ref('');
const projectToken = ref('');
const modules = computed(() => buildModules(flow.value));
const stages = computed(() => buildStages(flow.value));
const onlineRefreshKey = computed(() => flow.value?.detection ? `${flow.value.detection.windows}:${flow.value.detection.matched}:${flow.value.channel.status}` : undefined);
const liveNodes = computed<NodeRow[]>(() => flow.value?.system.nodes ?? nodes.value);
const systemItems = computed(() => {
  const system = flow.value?.system;
  const online = (role: string) => system?.nodes.filter(node => node.role === role && node.freshness === 'CURRENT').length ?? 0;
  const level = (good: boolean) => !system ? 'checking' : good ? 'online' : 'offline';
  return [
    { name: '网关', state: level(online('api') > 0), text: `${online('api')} 个在线` },
    { name: '后台任务', state: level(online('worker') > 0), text: `${online('worker')} 个在线` },
    { name: '数据库', state: level(system?.database === 'CONNECTED'), text: system ? '已连接' : '未知' },
    { name: '模拟上游', state: level(system?.harness === 'READY'), text: ({ READY: '就绪', UNAVAILABLE: '未响应', NOT_USED: '未使用' })[system?.harness ?? 'NOT_USED'] },
  ];
});
const overview = ref<Overview | null>(null);
const calls = ref<Call[]>([]);
const tasks = ref<Task[]>([]);
const tasksAvailable = ref(true);
const nodes = ref<NodeRow[]>([]);
const selectedCall = ref<Record<string, unknown> | null>(null);
const selectedCallId = ref('');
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
const currentView = computed(() => workspaceViews.find(view => view.id === workspaceView.value) ?? workspaceViews[0]);
const roleLabel = computed(() => {
  if (identity.value?.system_role === 'SYSTEM_ADMIN') return '系统管理员';
  return ({ PROJECT_OWNER: '项目负责人', PROJECT_MEMBER: '项目成员', AUDITOR: '审计员' } as Record<string, string>)[selectedProjectRole.value ?? ''] ?? '已登录';
});
const selectedProjectRole = computed(() => identity.value?.memberships?.find(item => item.project_id === selectedProjectId.value)?.role ?? null);
const pageTitle = computed(() => workspaceView.value === 'flow' ? STAGE_NAMES[stage.value] : currentView.value.label);
const pageDescription = computed(() => workspaceView.value === 'flow' ? STAGE_HELP[stage.value] : currentView.value.description);
const canManageTasks = computed(() => identity.value?.system_role === 'SYSTEM_ADMIN' ||
  identity.value?.memberships?.some(item => item.project_id === selectedProjectId.value && item.role === 'PROJECT_OWNER'));

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const session = token.value;
  const headers = new Headers(init.headers);
  headers.set('accept', 'application/json');
  if (token.value) headers.set('authorization', `Bearer ${token.value}`);
  if (init.body) headers.set('content-type', 'application/json');
  const response = await fetch(`/api/v1${path}`, { ...init, headers });
  if (session && session === token.value && response.status === 401) expireSession();
  if (!response.ok) throw new ApiError(response.status, response.status === 401 ? '身份验证失败或会话已失效' : `请求失败（${response.status}）`);
  const data: T = await response.json();
  if (token.value !== session) throw new ApiError(401, '会话已变更');
  return data;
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
  selectedCallId.value = '';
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
  void loadFlow();
}

let flowTimer: ReturnType<typeof setInterval> | undefined;
let flowBusy = false;
let signature = '';

/** Live read model. Failures stay local to the rail so existing evidence remains usable on older deployments. */
async function loadFlow(): Promise<void> {
  const projectId = selectedProjectId.value;
  if (!token.value || !projectId || flowBusy) return;
  flowBusy = true;
  try {
    const next = await request<Flow>(`/projects/${projectId}/observability/flow`, { cache: 'no-store' });
    if (selectedProjectId.value !== projectId) return;
    flow.value = next;
    flowError.value = '';
    const previous = signature;
    signature = flowSignature(next);
    if (previous && previous !== signature) await refreshEvidence();
  } catch (caught) {
    if (selectedProjectId.value !== projectId || !token.value) return;
    flow.value = null;
    flowError.value = caught instanceof ApiError && caught.status === 404 ? '当前部署没有流程状态接口，请更新后端' : '流程状态暂时读取失败，稍后自动重试';
  } finally { flowBusy = false; }
}

/** Quiet refresh: keeps the selected call and never blanks the tables. */
async function refreshEvidence(): Promise<void> {
  const projectId = selectedProjectId.value;
  const base = `/projects/${projectId}`;
  const [overviewResult, callsResult, tasksResult] = await Promise.all([
    request<Overview>(`${base}/observability/overview`),
    request<{ items: Call[] }>(`${base}/calls?limit=50`),
    tasksAvailable.value ? request<{ items: Task[] }>(`${base}/automation-tasks?limit=50`) : Promise.resolve(null),
  ]);
  if (selectedProjectId.value !== projectId) return;
  overview.value = overviewResult;
  calls.value = callsResult.items;
  if (tasksResult) tasks.value = tasksResult.items;
  const openId = selectedCallId.value;
  if (openId) {
    const detail = await request<Record<string, unknown>>(`${base}/calls/${openId}`);
    if (selectedProjectId.value === projectId && selectedCallId.value === openId) selectedCall.value = detail;
  }
}

function openStage(id: StageId): void { workspaceView.value = 'flow'; stage.value = id; }
function openTarget(target: Target): void { if (target === 'experiments' || target === 'system') workspaceView.value = target; else openStage(target); }
async function openCall(requestId: string): Promise<void> { openStage('evidence'); await showCall(requestId); }

watch([token, selectedProjectId], () => {
  flow.value = null;
  flowError.value = '';
  signature = '';
  projectToken.value = '';
});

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

function clearSessionState(): void {
  token.value = '';
  email.value = '';
  password.value = '';
  otp.value = '';
  identity.value = null;
  mfaEnrollment.value = null;
  enrollmentCode.value = '';
  projects.value = [];
  selectedProjectId.value = '';
  overview.value = null;
  calls.value = [];
  tasks.value = [];
  tasksAvailable.value = true;
  nodes.value = [];
  selectedCall.value = null;
  selectedCallId.value = '';
  dispositionTaskId.value = '';
  dispositionDecision.value = 'CANCEL';
  dispositionReason.value = '';
  dispositionEvidence.value = '';
  dispositionPassword.value = '';
  dispositionOtp.value = '';
  workspaceView.value = 'modules';
  stage.value = 'gateway';
  flow.value = null;
  flowError.value = '';
  projectToken.value = '';
  loading.value = false;
}

function expireSession(): void {
  clearSessionState();
  error.value = '会话已失效，请重新登录';
}

async function showCall(requestId: string): Promise<void> {
  error.value = '';
  selectedCallId.value = requestId;
  try {
    const detail = await request<Record<string, unknown>>(`/projects/${selectedProjectId.value}/calls/${requestId}`);
    if (selectedCallId.value === requestId) selectedCall.value = detail;
  } catch (caught) { error.value = caught instanceof Error ? caught.message : '调用详情加载失败'; }
}

async function exportEvidence(format: 'json' | 'csv'): Promise<void> {
  error.value = '';
  try {
    const session = token.value;
    const response = await fetch(`/api/v1/projects/${selectedProjectId.value}/evidence/export?format=${format}`, {
      headers: { authorization: `Bearer ${token.value}` },
    });
    if (session !== token.value) return;
    if (response.status === 401) { expireSession(); return; }
    if (!response.ok) throw new Error(`导出失败（${response.status}）`);
    const blob = await response.blob();
    if (session !== token.value) return;
    const url = URL.createObjectURL(blob);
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
  finally { clearSessionState(); }
}

onMounted(() => {
  void checkApi();
  flowTimer = setInterval(() => { if (!document.hidden) void loadFlow(); }, FLOW_POLL_MS);
});
onBeforeUnmount(() => clearInterval(flowTimer));
</script>

<template>
  <main :class="['shell', { 'is-console': token && !mfaEnrollment }]">
    <header class="topbar">
      <div class="brand"><span class="brand-mark" aria-hidden="true">S<span>·</span></span><h1>API 安全管控平台</h1></div>
      <nav v-if="token && !mfaEnrollment" class="toolbar" aria-label="项目控制">
        <label><span class="toolbar-label">项目</span><select v-model="selectedProjectId" @change="loadWorkspace"><option v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }} · {{ project.status }}</option></select></label>
        <div class="actions"><span class="identity" :title="identity?.system_role ?? ''">{{ roleLabel }}</span><button type="button" class="quiet" @click="signOut">退出</button></div>
      </nav>
      <div class="topbar-meta"><span class="environment-label">本地部署</span><span :class="['health', apiState]">{{ apiState === 'online' ? 'API 已连接' : apiState === 'offline' ? 'API 未连接' : '检查连接中' }}</span></div>
    </header>

    <section v-if="!token" class="login panel">
      <div class="login-intro"><p class="eyebrow">网络安全实训 · 本地部署</p><h2>API 安全调用与<br>自动化管控系统</h2><p>统一调用网关、项目级访问控制、固定规则检测与异常自动处置。</p><ul class="login-features"><li>调用网关与项目令牌</li><li>固定规则检测与在线观察</li><li>自动任务与人工处置</li><li>运行证据导出与审计</li></ul><p class="login-footnote">会话仅保存在页面内存，刷新后需重新登录。</p></div>
      <form @submit.prevent="login">
        <h3 class="login-title">登录控制台</h3>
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

    <div v-else class="console">
      <aside class="sidebar">
        <p class="sidebar-heading">工作台</p>
        <nav class="workspace-nav" aria-label="工作台导航">
          <button v-for="view in workspaceViews" :key="view.id" type="button" :aria-pressed="workspaceView === view.id" :aria-controls="'view-' + view.id" @click="workspaceView = view.id">
            <svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="view.icon" /></svg><strong>{{ view.label }}</strong>
          </button>
        </nav>
        <p class="sidebar-heading sidebar-system">系统状态</p>
        <ul class="system-list"><li v-for="item in systemItems" :key="item.name"><span :class="['health', item.state]">{{ item.name }}</span><small>{{ item.text }}</small></li></ul>
      </aside>

      <div class="console-main">
        <template v-if="workspaceView === 'flow'">
          <FlowRail :stages="stages" :selected="stage" @select="stage = $event" />
        </template>
        <p v-if="flowError && ['flow', 'modules'].includes(workspaceView)" role="status" class="scope-note">{{ flowError }}</p>
        <header class="page-header">
          <div>
            <h2 class="page-title">{{ pageTitle }}</h2>
            <p v-if="workspaceView !== 'modules'" class="page-desc">{{ pageDescription }}</p>
          </div>
          <div class="page-actions"><button type="button" @click="loadWorkspace">刷新</button><button type="button" @click="exportEvidence('json')">导出 JSON</button><button type="button" @click="exportEvidence('csv')">导出 CSV</button></div>
        </header>

        <div id="view-modules" v-show="workspaceView === 'modules'" class="workspace-view">
          <ModuleOverview :modules="modules" :traffic="flow?.traffic ?? []" :updated-at="flow?.generated_at ?? null" @open="openTarget" />
          <div v-if="flow" class="overview-lower"><RequestOutcomes :flow="flow" /><RecentEvents :events="flow.audit?.events ?? null" @open="openStage('audit')" /></div>
        </div>

        <div id="view-access" v-show="workspaceView === 'flow' && stage === 'access'" class="workspace-view">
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
          @token-issued="projectToken = $event"
        />
        </div>

        <div id="view-gateway" v-show="workspaceView === 'flow' && stage === 'gateway'" class="workspace-view">
        <GatewayConsole
          v-if="selectedProjectId"
          v-model:project-token="projectToken"
          :session-token="token"
          :project-id="selectedProjectId"
          :flow="flow"
          :can-inject-faults="canManageTasks ?? false"
          @settled="loadFlow"
          @open-call="openCall"
          @go-access="openStage('access')"
          @session-expired="expireSession"
        />
        <section v-if="flow?.gateway" class="panel denial-panel">
          <div class="section-title"><div><h2>拦截原因</h2></div><span>累计，括号内为近 {{ flow.recent_window_minutes }} 分钟</span></div>
          <ul v-if="flow.gateway.denials.length" class="denials"><li v-for="row in flow.gateway.denials" :key="row.key"><code>{{ row.key }}</code><strong>{{ row.total }}</strong><span>({{ row.recent }})</span></li></ul>
          <p v-else class="empty">还没有拦截记录。</p>
          <p class="field-help denial-note">无效令牌和格式错误在进入项目检查之前就被拒绝，不计入这里。</p>
        </section>
        </div>

        <div id="view-experiments" v-show="workspaceView === 'experiments'" class="workspace-view">
        <RuleEvaluation @session-expired="expireSession" :session-token="token" :can-run-development-search="identity?.system_role === 'SYSTEM_ADMIN'" />
        </div>

        <div id="view-online" v-show="workspaceView === 'flow' && stage === 'online'" class="workspace-view">
        <OnlineRuleWindows
          :session-token="token"
          :project-id="selectedProjectId"
          :system-role="identity?.system_role ?? 'NONE'"
          :project-role="selectedProjectRole"
          :refresh-key="onlineRefreshKey"
          @session-expired="expireSession"
        />
        </div>

        <p v-if="error" role="alert" class="error">{{ error }}</p>
        <p v-if="loading" role="status" class="loading">正在读取权威记录…</p>
        <p v-if="!selectedProjectId" class="empty panel">当前账号没有可访问的项目。</p>

        <div id="view-evidence" v-show="workspaceView === 'flow' && stage === 'evidence'" class="workspace-view">
        <template v-if="overview && selectedProject">
          <section class="metrics" aria-label="项目指标">
            <article><span>调用总数</span><strong>{{ overview.counts.calls }}</strong></article>
            <article :class="{ alert: overview.counts.execution_unknown > 0 }"><span>执行未知</span><strong>{{ overview.counts.execution_unknown }}</strong></article>
            <article><span>自动任务</span><strong>{{ overview.counts.automation_tasks }}</strong></article>
            <article :class="{ alert: overview.counts.manual_required > 0 }"><span>需人工介入</span><strong>{{ overview.counts.manual_required }}</strong></article>
            <article><span>拒绝事件</span><strong>{{ overview.counts.denied_events }}</strong></article>
            <article><span>通道状态</span><strong>{{ channelLabel(overview.channel.status) }}</strong></article>
          </section>

          <section class="context panel">
            <div><span class="label">项目</span><strong>{{ selectedProject.name }}</strong></div>
            <div><span class="label">权威数据</span><strong>{{ overview.data_scope.authority }}</strong></div>
            <div><span class="label">上游证据</span><strong>{{ overview.data_scope.upstream }}</strong></div>
            <div><span class="label">更新时间</span><strong>{{ new Date(overview.updated_at).toLocaleString('zh-CN') }}</strong></div>
          </section>

          <section class="grid">
            <article class="panel table-panel">
              <div class="section-title"><div><h2>调用记录</h2></div><span>最近 {{ calls.length }} 条</span></div>
              <div class="table-scroll"><table><thead><tr><th>Request ID</th><th>状态</th><th>模型</th><th>时间</th></tr></thead><tbody><tr v-for="call in calls" :key="call.id" tabindex="0" :class="{ selected: selectedCallId === call.request_id }" @click="showCall(call.request_id)" @keydown.enter="showCall(call.request_id)"><td><code :title="call.request_id">{{ call.request_id.slice(0, 13) }}</code></td><td><span :class="['badge', call.state.toLowerCase()]">{{ call.state }}</span></td><td>{{ call.model }}</td><td>{{ new Date(call.created_at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) }}</td></tr><tr v-if="!calls.length"><td colspan="4" class="empty">暂无调用证据</td></tr></tbody></table></div>
            </article>

            <aside class="panel detail">
              <h2>调用时间线</h2>
              <CallTimeline v-if="selectedCall" :detail="selectedCall" />
              <p v-else class="empty">选择一条调用记录，查看状态转换、任务尝试和审计事件。</p>
            </aside>
          </section>

        </template>
        </div>

        <div id="view-disposition" v-show="workspaceView === 'flow' && stage === 'disposition'" class="workspace-view">
          <section v-if="selectedProject" class="grid">
            <article class="panel table-panel"><div class="section-title"><div><h2>自动任务</h2></div><span>{{ tasks.length }} 条</span></div><div class="table-scroll"><table><thead><tr><th>类型</th><th>状态</th><th>尝试</th><th>结果</th><th>处置</th></tr></thead><tbody><tr v-for="task in tasks" :key="task.id"><td><code>{{ task.type }}</code></td><td><span :class="['badge', task.status.toLowerCase()]">{{ task.status }}</span></td><td>{{ task.attempt_count }}</td><td>{{ task.manual_disposition?.decision ?? task.last_error_code ?? '—' }}</td><td><button v-if="canManageTasks && task.status === 'MANUAL_REQUIRED'" type="button" @click="beginDisposition(task.id)">人工处置</button><span v-else>—</span></td></tr><tr v-if="!tasks.length"><td colspan="5" class="empty">{{ tasksAvailable ? '暂无自动任务' : '当前角色无权查看任务安全视图' }}</td></tr></tbody></table></div>
              <form v-if="dispositionTaskId" class="manual-form" @submit.prevent="submitDisposition">
                <label>处置决定<select v-model="dispositionDecision"><option value="CANCEL">取消自动任务</option><option value="CONFIRM_EXECUTED">确认已执行</option><option value="CONFIRM_NOT_EXECUTED">确认未执行</option></select></label>
                <label>处置理由<textarea v-model="dispositionReason" minlength="20" maxlength="500" required></textarea></label>
                <label>证据引用（确认执行结论时必填）<input v-model="dispositionEvidence" pattern="[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}"></label>
                <label>当前密码<input v-model="dispositionPassword" type="password" autocomplete="current-password" required></label>
                <label>动态验证码<input v-model="dispositionOtp" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required></label>
                <button type="submit" :disabled="loading">复验并提交</button>
              </form>
            </article>
            <ChannelControl :session-token="token" :project-id="selectedProjectId" :flow="flow" :can-manage="canManageTasks ?? false" @changed="loadFlow" @go-access="openStage('access')" @session-expired="expireSession" />
          </section>
        </div>

        <div id="view-audit" v-show="workspaceView === 'flow' && stage === 'audit'" class="workspace-view">
          <article class="panel table-panel">
            <div class="section-title"><div><h2>审计事件</h2></div><span v-if="flow?.audit">最近 {{ flow.audit.events.length }} 条，共 {{ flow.audit.total }} 条</span></div>
            <div v-if="flow?.audit?.events.length" class="table-scroll"><table><thead><tr><th>链序号</th><th>时间</th><th>动作</th><th>结果</th><th>原因码</th><th>事件哈希</th></tr></thead><tbody><tr v-for="event in flow.audit.events" :key="event.id"><td>{{ event.chain_sequence }}</td><td>{{ new Date(event.created_at).toLocaleString('zh-CN') }}</td><td><code>{{ event.action }}</code></td><td><span :class="['badge', event.outcome === 'DENIED' ? 'denied' : 'succeeded']">{{ event.outcome }}</span></td><td><code>{{ event.code ?? '—' }}</code></td><td><code :title="event.event_hash">{{ event.event_hash.slice(0, 16) }}</code></td></tr></tbody></table></div>
            <p v-else class="empty">{{ flow?.restricted_sections.includes('audit') ? '当前角色无权查看审计事件。' : '还没有审计事件。' }}</p>
          </article>
        </div>

        <div id="view-system" v-show="workspaceView === 'system'" class="workspace-view">
          <article class="panel nodes"><div class="section-title"><div><h2>运行节点</h2></div><span>{{ liveNodes.length }} 个实例</span></div><ul><li v-for="node in liveNodes" :key="node.instance_id"><div><strong>{{ node.instance_id }}</strong><span>{{ node.role }} · 最近心跳 {{ new Date(node.last_seen_at).toLocaleTimeString('zh-CN') }}</span></div><span :class="['badge', node.freshness.toLowerCase()]">{{ node.freshness }}</span></li><li v-if="!liveNodes.length" class="empty">暂无节点心跳</li></ul></article>
        </div>
      </div>
    </div>
  </main>
</template>
