<script setup lang="ts">
import { computed, ref, watch } from 'vue';

type Project = { id: string; name: string; status: string };
type User = { id: string; email: string; status: string };
type Member = { id: string; user_id: string; role: string };
type Upstream = { kind: string; base_url: string; allowed_model: string; credential_configured: boolean; status: string };
type ProjectToken = { id: string; name: string; status: string; display_prefix: string; display_suffix: string; expires_at: string; revoked_at: string | null };
type Policy = { id: string; version: number; allowed_model: string; max_requests_per_minute: number; max_concurrency: number; max_input_chars: number };
type IssuedToken = { token: string; name: string };
type ApiBan = { id: string; operation: 'RESPONSES' | 'HARNESS_ECHO'; reason: string; expires_at: string; active: boolean; revoked_at: string | null };

const props = defineProps<{
  sessionToken: string;
  projectId: string;
  project: Project | null;
  systemRole: string;
  projectRole: string | null;
  mfaEnabled: boolean;
}>();
const emit = defineEmits<{
  'projects-changed': [projectId?: string];
  'identity-changed': [];
  'session-expired': [];
  'enroll-mfa': [];
  'token-issued': [token: string];
}>();

const isAdmin = computed(() => props.systemRole === 'SYSTEM_ADMIN');
const canManage = computed(() => isAdmin.value || props.projectRole === 'PROJECT_OWNER');
const canReadSecurity = computed(() => canManage.value || props.projectRole === 'AUDITOR');
const users = ref<User[]>([]);
const members = ref<Member[]>([]);
const upstream = ref<Upstream | null>(null);
const projectTokens = ref<ProjectToken[]>([]);
const policies = ref<Policy[]>([]);
const apiBans = ref<ApiBan[]>([]);
const banOperation = ref<ApiBan['operation']>('RESPONSES');
const banExpiry = ref('');
const banReason = ref('');
const busy = ref(false);
const loading = ref(false);
const error = ref('');
const notice = ref('');
const oneTimeToken = ref<IssuedToken | null>(null);
const reauthPassword = ref('');
const reauthOtp = ref('');
const reauthUntil = ref(0);
const projectSlug = ref('');
const projectName = ref('');
const projectOwnerId = ref('');
const memberUserId = ref('');
const memberRole = ref<'PROJECT_MEMBER' | 'AUDITOR'>('PROJECT_MEMBER');
const newOwnerId = ref('');
const apiKey = ref('');
const tokenName = ref('');
const tokenExpiry = ref('');
const rateLimit = ref(60);
const concurrencyLimit = ref(4);
const inputLimit = ref(4000);
let loadGeneration = 0;

class ApiError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(status === 401 ? '会话已失效，请重新登录' : `请求失败（${status}${code ? ` / ${code}` : ''}）`);
  }
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('accept', 'application/json');
  headers.set('authorization', `Bearer ${props.sessionToken}`);
  if (init.body) headers.set('content-type', 'application/json');
  const response = await fetch(`/api/v1${path}`, { ...init, headers });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const rawCode = body && typeof body === 'object' && 'code' in body ? (body as { code: unknown }).code : '';
    const code = typeof rawCode === 'string' && /^[A-Z_]{2,64}$/.test(rawCode) ? rawCode : '';
    if (response.status === 401) emit('session-expired');
    throw new ApiError(response.status, code);
  }
  return response.json() as Promise<T>;
}

function clearProjectData(): void {
  members.value = [];
  upstream.value = null;
  projectTokens.value = [];
  policies.value = [];
  apiBans.value = [];
  banExpiry.value = '';
  banReason.value = '';
  oneTimeToken.value = null;
  apiKey.value = '';
  memberUserId.value = '';
  newOwnerId.value = '';
  tokenName.value = '';
  tokenExpiry.value = '';
  reauthPassword.value = '';
  reauthOtp.value = '';
  error.value = '';
  notice.value = '';
}

async function load(): Promise<void> {
  const generation = ++loadGeneration;
  const projectId = props.projectId;
  loading.value = true;
  try {
    const adminUsers = isAdmin.value ? await api<User[]>('/users') : [];
    if (generation !== loadGeneration) return;
    users.value = adminUsers;
    if (!projectId) return;
    const base = `/projects/${projectId}`;
    const [memberRows, upstreamRow, tokenRows, policyRows, banRows] = await Promise.all([
      api<Member[]>(`${base}/members`),
      canReadSecurity.value ? api<Upstream>(`${base}/upstream`).catch((caught: unknown) => {
        if (caught instanceof ApiError && caught.status === 404) return null;
        throw caught;
      }) : Promise.resolve(null),
      canReadSecurity.value ? api<ProjectToken[]>(`${base}/tokens`) : Promise.resolve([]),
      canReadSecurity.value ? api<Policy[]>(`${base}/policies`) : Promise.resolve([]),
      isAdmin.value ? api<ApiBan[]>(`${base}/api-bans`) : Promise.resolve([]),
    ]);
    if (generation !== loadGeneration) return;
    members.value = memberRows;
    upstream.value = upstreamRow;
    projectTokens.value = tokenRows;
    policies.value = policyRows;
    apiBans.value = banRows;
  } catch (caught) {
    if (generation === loadGeneration) error.value = caught instanceof Error ? caught.message : '管理数据读取失败';
  } finally {
    if (generation === loadGeneration) loading.value = false;
  }
}

watch(() => [props.projectId, props.sessionToken, props.systemRole, props.projectRole], () => {
  ++loadGeneration;
  clearProjectData();
  users.value = [];
  if (props.sessionToken) void load();
}, { immediate: true });
watch(() => props.sessionToken, () => { reauthUntil.value = 0; });

async function reauthenticate(): Promise<void> {
  if (Date.now() + 1_500 < reauthUntil.value) return;
  if (!props.mfaEnabled) throw new Error('请先启用 MFA，才能进行需要近期复验的操作');
  if (!reauthPassword.value || !/^\d{6}$/.test(reauthOtp.value)) throw new Error('请先填写当前密码和六位动态验证码');
  const result = await api<{ reauthenticated_until: string }>('/auth/reauth', {
    method: 'POST', body: JSON.stringify({ password: reauthPassword.value, otp: reauthOtp.value }),
  });
  const until = Date.parse(result.reauthenticated_until);
  if (!Number.isFinite(until) || until <= Date.now()) throw new Error('复验结果无效，请重新登录');
  reauthUntil.value = until;
}

async function perform(action: () => Promise<void>, options: { reauth?: boolean; refresh?: boolean; message: string }): Promise<void> {
  if (busy.value) return;
  const startingProject = props.projectId;
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    if (options.reauth) await reauthenticate();
    if (startingProject !== props.projectId) throw new Error('当前项目已切换，请重新确认操作');
    await action();
    if (startingProject !== props.projectId) {
      oneTimeToken.value = null;
      apiKey.value = '';
      return;
    }
    notice.value = options.message;
    if (options.refresh !== false) await load();
  } catch (caught) {
    if (startingProject === props.projectId) error.value = caught instanceof Error ? caught.message : '操作失败';
  } finally {
    reauthPassword.value = '';
    reauthOtp.value = '';
    busy.value = false;
  }
}

function confirmAction(message: string): boolean { return window.confirm(message); }
const base = computed(() => `/projects/${props.projectId}`);

async function createProject(): Promise<void> {
  if (!isAdmin.value || !projectOwnerId.value) return;
  await perform(async () => {
    const created = await api<Project>('/projects', { method: 'POST', body: JSON.stringify({
      slug: projectSlug.value, name: projectName.value, owner_user_id: projectOwnerId.value,
    }) });
    projectSlug.value = ''; projectName.value = '';
    emit('projects-changed', created.id);
  }, { reauth: true, refresh: false, message: '项目已创建' });
}

async function changeProjectStatus(): Promise<void> {
  if (!isAdmin.value || !props.project) return;
  const next = props.project.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
  if (!confirmAction(`${next === 'DISABLED' ? '停用' : '启用'}项目 ${props.project.name}？停用将阻止新的项目令牌调用。`)) return;
  await perform(async () => {
    await api(`${base.value}/status`, { method: 'PUT', body: JSON.stringify({ status: next }) });
    emit('projects-changed');
  }, { reauth: true, message: `项目已${next === 'ACTIVE' ? '启用' : '停用'}` });
}

async function addMember(): Promise<void> {
  if (!canManage.value) return;
  await perform(async () => {
    await api(`${base.value}/members`, { method: 'POST', body: JSON.stringify({ user_id: memberUserId.value, role: memberRole.value }) });
    memberUserId.value = '';
    emit('identity-changed');
  }, { reauth: true, message: '成员关系已保存' });
}

async function removeMember(member: Member): Promise<void> {
  if (!canManage.value || member.role === 'PROJECT_OWNER' || !confirmAction(`移除成员 ${member.user_id}？该用户会失去此项目权限。`)) return;
  await perform(async () => {
    await api(`${base.value}/members/${member.user_id}`, { method: 'DELETE' });
    emit('identity-changed');
  }, { reauth: true, message: '成员已移除' });
}

async function transferOwner(): Promise<void> {
  if (!canManage.value || !confirmAction(`将项目负责人转移给 ${newOwnerId.value}？原负责人将降为普通成员。`)) return;
  await perform(async () => {
    await api(`${base.value}/owner-transfer`, { method: 'POST', body: JSON.stringify({ new_owner_user_id: newOwnerId.value }) });
    newOwnerId.value = '';
    emit('identity-changed');
  }, { reauth: true, message: '负责人已转移' });
}

async function saveUpstream(): Promise<void> {
  if (!isAdmin.value || !confirmAction('确认保存上游配置并轮换凭据？旧凭据将不再用于新核对。真实密钥须先取得 WF-08 授权。')) return;
  await perform(async () => {
    await api(`${base.value}/upstream`, { method: 'PUT', body: JSON.stringify({
      kind: 'OPENAI_RESPONSES', base_url: 'https://api.openai.com/v1',
      allowed_model: 'gpt-4.1-mini-2025-04-14', api_key: apiKey.value,
    }) });
  }, { reauth: true, message: '上游配置已保存；密钥不会回显' });
  apiKey.value = '';
}

async function probeHarness(): Promise<void> {
  if (!canManage.value) return;
  await perform(async () => { await api(`${base.value}/upstream/probes`, { method: 'POST' }); },
    { reauth: true, message: '已记录受控 Harness 探测；这不是供应商连通性证明' });
}

async function issueToken(): Promise<void> {
  if (!canManage.value) return;
  await perform(async () => {
    const startedFor = props.projectId;
    const issued = await api<IssuedToken>(`${base.value}/tokens`, { method: 'POST', body: JSON.stringify({
      name: tokenName.value, expires_at: new Date(tokenExpiry.value).toISOString(),
    }) });
    tokenName.value = '';
    oneTimeToken.value = issued;
    if (startedFor === props.projectId) emit('token-issued', issued.token);
  }, { reauth: true, message: '令牌已签发，仅在下方展示这一次' });
}

async function rotateToken(row: ProjectToken): Promise<void> {
  if (!canManage.value || !confirmAction(`轮换 ${row.name}？旧令牌会立即撤销。`)) return;
  await perform(async () => {
    const startedFor = props.projectId;
    const issued = await api<IssuedToken>(`${base.value}/tokens/${row.id}/rotate`, { method: 'POST', body: JSON.stringify({
      name: `${row.name}-rotated`, expires_at: new Date(tokenExpiry.value).toISOString(),
    }) });
    oneTimeToken.value = issued;
    if (startedFor === props.projectId) emit('token-issued', issued.token);
  }, { reauth: true, message: '令牌已轮换，新令牌仅展示这一次' });
}

async function changeTokenStatus(row: ProjectToken): Promise<void> {
  if (!canManage.value) return;
  const next = row.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
  if (!confirmAction(`${next === 'DISABLED' ? '停用' : '启用'}令牌 ${row.name}？`)) return;
  await perform(async () => {
    await api(`${base.value}/tokens/${row.id}/status`, { method: 'PUT', body: JSON.stringify({ status: next }) });
  }, { reauth: true, message: `令牌已${next === 'ACTIVE' ? '启用' : '停用'}` });
}

async function revokeToken(row: ProjectToken): Promise<void> {
  if (!canManage.value || !confirmAction(`永久撤销令牌 ${row.name}？撤销后不能重新启用。`)) return;
  await perform(async () => { await api(`${base.value}/tokens/${row.id}/revoke`, { method: 'POST' }); },
    { message: '令牌已撤销，不可恢复' });
}

async function createPolicy(): Promise<void> {
  if (!canManage.value) return;
  await perform(async () => {
    await api(`${base.value}/policies`, { method: 'POST', body: JSON.stringify({
      allowed_endpoint: '/v1/responses', allowed_model: 'gpt-4.1-mini-2025-04-14',
      max_requests_per_minute: rateLimit.value, max_concurrency: concurrencyLimit.value,
      max_input_chars: inputLimit.value,
    }) });
  }, { reauth: true, message: '新策略版本已创建，历史版本保留' });
}

async function createApiBan(): Promise<void> {
  if (!isAdmin.value || !banExpiry.value || !banReason.value) return;
  const expiresAt = new Date(banExpiry.value);
  if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now() + 1_000 || expiresAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    error.value = '到期时间须在未来 1 秒至 24 小时内'; return;
  }
  if (!confirmAction(`临时封禁 ${props.project?.name ?? props.projectId} 的 ${banOperation.value} 调用，直到 ${expiresAt.toLocaleString('zh-CN')}？`)) return;
  await perform(async () => {
    await api(`${base.value}/api-bans`, { method: 'POST', body: JSON.stringify({
      operation: banOperation.value, expires_at: expiresAt.toISOString(), reason: banReason.value,
    }) });
    banReason.value = ''; banExpiry.value = '';
  }, { reauth: true, message: '接口封禁已写入权威数据库；到期后自动失效，历史记录保留' });
}

async function revokeApiBan(row: ApiBan): Promise<void> {
  if (!isAdmin.value || !row.active || !confirmAction(`提前解除 ${props.project?.name ?? props.projectId} 的 ${row.operation} 封禁？`)) return;
  await perform(async () => { await api(`${base.value}/api-bans/${row.id}/revoke`, { method: 'POST' }); },
    { reauth: true, message: '封禁已提前解除；其他项目控制仍独立生效' });
}
</script>

<template>
  <section class="panel manage-panel" aria-label="项目管理">
    <div class="section-title"><div><h2>项目管理</h2></div><span>所有操作由后端再次授权</span></div>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <p v-if="notice" role="status" class="scope-note">{{ notice }}</p>
    <p v-if="loading" role="status" class="loading">正在读取管理记录…</p>
    <div v-if="canManage && !mfaEnabled" class="manage-block manage-inline"><span>当前账号尚未启用 MFA；需要近期复验的管理操作暂不可用。</span><button type="button" @click="emit('enroll-mfa')">启用 MFA</button></div>

    <div v-if="isAdmin" class="manage-block">
      <h3>创建项目</h3>
      <form class="manage-form create-project-form" @submit.prevent="createProject">
        <label>项目标识<input v-model.trim="projectSlug" pattern="[a-z0-9][a-z0-9-]{2,62}[a-z0-9]" maxlength="64" required></label>
        <label>项目名称<input v-model.trim="projectName" minlength="2" maxlength="160" required></label>
        <label>项目负责人<select v-model="projectOwnerId" required><option value="">选择现有用户</option><option v-for="user in users.filter(item => item.status === 'ACTIVE')" :key="user.id" :value="user.id">{{ user.email }}</option></select></label>
        <button type="submit" :disabled="busy">创建项目</button>
      </form>
    </div>

    <template v-if="projectId">
      <div v-if="isAdmin && project" class="manage-block manage-inline"><span>当前项目：{{ project.name }} · {{ project.status }}</span><button type="button" :disabled="busy" @click="changeProjectStatus">{{ project.status === 'ACTIVE' ? '停用项目' : '启用项目' }}</button></div>
      <div class="manage-block">
        <h3>成员</h3>
        <p v-if="!members.length" class="empty">暂无成员，或管理数据尚未载入。</p>
        <ul class="manage-list"><li v-for="member in members" :key="member.id"><span><code>{{ member.user_id }}</code> · {{ member.role }}</span><button v-if="canManage && member.role !== 'PROJECT_OWNER'" type="button" class="quiet" :disabled="busy" @click="removeMember(member)">移除</button></li></ul>
        <form v-if="canManage" class="manage-form member-form" @submit.prevent="addMember">
          <label>用户 ID<input v-model.trim="memberUserId" required></label>
          <label>角色<select v-model="memberRole"><option value="PROJECT_MEMBER">项目成员</option><option value="AUDITOR">审计查看者</option></select></label>
          <button type="submit" :disabled="busy">添加或更新成员</button>
        </form>
        <form v-if="canManage" class="manage-form owner-form" @submit.prevent="transferOwner">
          <label>新负责人用户 ID<input v-model.trim="newOwnerId" required></label>
          <button type="submit" class="quiet" :disabled="busy">转移负责人</button>
        </form>
      </div>

      <div v-if="canReadSecurity" class="manage-block">
        <h3>上游配置</h3>
        <p>{{ upstream ? `${upstream.kind} · ${upstream.base_url} · ${upstream.allowed_model}` : '未配置受控上游' }}</p>
        <p>凭据状态：{{ upstream?.credential_configured ? '已配置（不可回显）' : '未配置' }}。本地 Harness 探测不是供应商连通性证明。</p>
        <form v-if="isAdmin" class="manage-form upstream-form" @submit.prevent="saveUpstream">
          <label>新上游密钥（提交后清除）<input v-model="apiKey" type="password" autocomplete="off" minlength="20" maxlength="512" required></label>
          <button type="submit" :disabled="busy">保存固定上游并轮换凭据</button>
        </form>
        <button v-if="canManage && upstream" type="button" class="quiet" :disabled="busy" @click="probeHarness">仅测试 Harness 探测</button>
      </div>

      <div v-if="canReadSecurity" class="manage-block">
        <h3>项目令牌</h3>
        <p>仅签发或轮换时显示明文一次；列表只显示前后缀。浏览器刷新、切换项目或关闭展示后无法取回明文。</p>
        <div v-if="oneTimeToken" class="one-time-secret" role="status"><span>{{ oneTimeToken.name }} · 一次性令牌</span><code>{{ oneTimeToken.token }}</code><button type="button" class="quiet" @click="oneTimeToken = null">我已保存，关闭展示</button></div>
        <ul class="manage-list"><li v-for="row in projectTokens" :key="row.id"><span>{{ row.name }} · <code>{{ row.display_prefix }}…{{ row.display_suffix }}</code> · {{ row.revoked_at ? '已撤销' : row.status }} · 到期 {{ new Date(row.expires_at).toLocaleDateString('zh-CN') }}</span><div v-if="canManage && !row.revoked_at" class="actions"><button type="button" class="quiet" :disabled="busy || !tokenExpiry" @click="rotateToken(row)">轮换</button><button type="button" class="quiet" :disabled="busy" @click="changeTokenStatus(row)">{{ row.status === 'ACTIVE' ? '停用' : '启用' }}</button><button type="button" class="quiet" :disabled="busy" @click="revokeToken(row)">撤销</button></div></li></ul>
        <form v-if="canManage" class="manage-form token-form" @submit.prevent="issueToken">
          <label>令牌名称<input v-model.trim="tokenName" minlength="2" maxlength="128" required></label>
          <label>到期时间（轮换时同样使用）<input v-model="tokenExpiry" type="datetime-local" required></label>
          <button type="submit" :disabled="busy">签发令牌</button>
        </form>
      </div>

      <div v-if="canReadSecurity" class="manage-block">
        <h3>策略版本</h3>
        <ul class="manage-list"><li v-for="row in policies" :key="row.id"><span>v{{ row.version }} · {{ row.allowed_model }} · 每分钟 {{ row.max_requests_per_minute }} 次 · 并发 {{ row.max_concurrency }} · 输入 {{ row.max_input_chars }} 字</span></li></ul>
        <form v-if="canManage" class="manage-form policy-form" @submit.prevent="createPolicy">
          <label>每分钟请求上限<input v-model.number="rateLimit" type="number" min="1" max="10000" required></label>
          <label>并发上限<input v-model.number="concurrencyLimit" type="number" min="1" max="1000" required></label>
          <label>单次输入字符上限<input v-model.number="inputLimit" type="number" min="1" max="1000000" required></label>
          <button type="submit" :disabled="busy">创建新策略版本</button>
        </form>
      </div>

      <div v-if="isAdmin" class="manage-block" aria-label="接口级临时封禁">
        <h3>接口级临时封禁</h3>
        <p>仅影响当前项目所选接口的新调用；到期自动失效。Harness Echo 仅供本地双接口验证，真实上游模式不可调用。</p>
        <ul class="manage-list"><li v-for="row in apiBans" :key="row.id"><span>{{ row.operation }} · {{ row.active ? '生效中' : row.revoked_at ? '已提前解除' : '已到期' }} · 到期 {{ new Date(row.expires_at).toLocaleString('zh-CN') }} · {{ row.reason }}</span><button v-if="row.active" type="button" class="quiet" :disabled="busy" @click="revokeApiBan(row)">提前解除</button></li></ul>
        <p v-if="!apiBans.length" class="empty">暂无接口封禁记录。</p>
        <form class="manage-form api-ban-form" @submit.prevent="createApiBan">
          <label>接口<select v-model="banOperation"><option value="RESPONSES">Responses 调用</option><option value="HARNESS_ECHO">Harness Echo（仅本地）</option></select></label>
          <label>封禁到期时间<input v-model="banExpiry" type="datetime-local" required></label>
          <label>原因<input v-model.trim="banReason" minlength="20" maxlength="500" required placeholder="说明项目和接口的具体风险"></label>
          <button type="submit" :disabled="busy">确认临时封禁</button>
        </form>
      </div>

    </template>
    <div v-if="isAdmin || (projectId && canManage)" class="manage-block reauth-block">
      <h3>高风险操作复验</h3><p>先填写当前密码和动态验证码，再提交上方需要复验的操作。成功后在服务端允许的短时窗口内复用；页面不保存密码或验证码。登录刚使用的动态码不能立即重复复验，请等待下一组验证码。</p>
      <div class="manage-form"><label>当前密码<input v-model="reauthPassword" type="password" autocomplete="current-password"></label><label>动态验证码<input v-model="reauthOtp" inputmode="numeric" pattern="[0-9]{6}" maxlength="6"></label></div>
    </div>
  </section>
</template>
