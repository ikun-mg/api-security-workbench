export type CountRow = { key: string; total: number; recent: number };
export type Operation = 'RESPONSES' | 'HARNESS_ECHO';
export type Flow = {
  project: { id: string; name: string; status: string };
  generated_at: string;
  recent_window_minutes: number;
  traffic: Array<{ minute: string; admitted: number; denied: number | null }>;
  system: { database: string; migrations: number; harness: 'READY' | 'UNAVAILABLE' | 'NOT_USED'; upstream_mode: string; answered_by: string;
    nodes: Array<{ instance_id: string; role: string; last_seen_at: string; freshness: string }> };
  access: { members: number; active_tokens: number; policy_version: number | null; upstream_configured: boolean };
  calls: CountRow[];
  channel: { status: string; last_reason: string | null; updated_at: string | null };
  gateway: { policy: { version: number; max_requests_per_minute: number; max_concurrency: number; max_input_chars: number } | null;
    denials: CountRow[]; replays: { total: number; recent: number } } | null;
  detection: { mode: 'OBSERVE' | 'DISABLED'; auto_pause: boolean; windows: number; matched: number; latest_window: string | null } | null;
  disposition: { tasks: CountRow[]; active_bans: Array<{ id: string; operation: Operation; expires_at: string }> } | null;
  audit: { total: number; events: AuditRow[] } | null;
  restricted_sections: string[];
};
export type AuditRow = { id: string; request_id: string; action: string; outcome: string; resource_type: string; code: string | null;
  chain_sequence: string; event_hash: string; created_at: string };

export type StageId = 'access' | 'gateway' | 'evidence' | 'online' | 'disposition' | 'audit';
export type Level = 'ok' | 'attention' | 'blocked' | 'idle';
export type Stage = { id: StageId; name: string; level: Level; headline: string; detail: string };

export const STAGE_NAMES: Record<StageId, string> = {
  access: '项目接入', gateway: '网关检查', evidence: '上游调用', online: '在线检测', disposition: '自动处置', audit: '审计追踪',
};
const total = (rows: CountRow[]) => rows.reduce((sum, row) => sum + row.total, 0);
const of = (rows: CountRow[], key: string) => rows.find(row => row.key === key)?.total ?? 0;

export function buildStages(flow: Flow | null): Stage[] {
  const stage = (id: StageId, level: Level, headline: string, detail: string): Stage => ({ id, name: STAGE_NAMES[id], level, headline, detail });
  if (!flow) return (Object.keys(STAGE_NAMES) as StageId[]).map(id => stage(id, 'idle', '—', '等待数据'));
  const hidden = (id: StageId) => stage(id, 'idle', '—', '当前角色无权查看');
  const { access, calls, channel, gateway, detection, disposition, audit } = flow;

  const missing = [!access.upstream_configured && '上游', access.policy_version === null && '策略', !access.active_tokens && '有效令牌'].filter(Boolean);
  const paused = channel.status !== 'ACTIVE';
  const unknown = of(calls, 'EXECUTION_UNKNOWN');
  const harnessDown = flow.system.harness === 'UNAVAILABLE';
  const waiting = disposition ? of(disposition.tasks, 'MANUAL_REQUIRED') : 0;
  const denied = gateway ? total(gateway.denials) : 0;
  const bans = disposition?.active_bans.length ?? 0;
  return [
    missing.length ? stage('access', 'attention', '未配齐', `缺少${missing.join('、')}`)
      : stage('access', 'ok', `策略 v${access.policy_version}`, `有效令牌 ${access.active_tokens} · 成员 ${access.members}`),
    !gateway ? hidden('gateway')
      : stage('gateway', paused ? 'blocked' : bans ? 'attention' : 'ok', `放行 ${total(calls)} · 拦截 ${denied}`,
        paused ? '通道已暂停，新请求不放行' : bans ? `${bans} 个接口封禁中` : `重放 ${gateway.replays.total} 次`),
    stage('evidence', harnessDown ? 'blocked' : unknown ? 'attention' : 'ok', `已执行 ${of(calls, 'EXECUTION_CONFIRMED')}`,
      harnessDown ? '模拟上游未响应' : `结果未知 ${unknown} · 未执行 ${of(calls, 'CONFIRMED_NOT_EXECUTED')}`),
    !detection ? hidden('online')
      : detection.mode === 'DISABLED' ? stage('online', 'idle', '未开启', '当前部署未启用在线观察')
        : stage('online', detection.matched ? 'attention' : 'ok', `命中 ${detection.matched}`, `已记录 ${detection.windows} 个分钟窗口`),
    !disposition ? hidden('disposition')
      : stage('disposition', paused ? 'blocked' : waiting ? 'attention' : 'ok', paused ? channelLabel(channel.status) : `待人工 ${waiting}`,
        `自动任务 ${total(disposition.tasks)} · 已完成 ${of(disposition.tasks, 'SUCCEEDED')}`),
    !audit ? hidden('audit')
      : stage('audit', 'ok', `${audit.total} 条`, audit.events[0] ? `链上最新序号 ${audit.events[0].chain_sequence}` : '暂无事件'),
  ];
}

export function channelLabel(status: string): string {
  return ({ ACTIVE: '正常放行', AUTO_PAUSED: '自动暂停', PROBING: '探测中', RECOVERING: '恢复检查中',
    MANUAL_HOLD: '人工冻结', DISABLED: '已停用' } as Record<string, string>)[status] ?? status;
}

/** Changes only when calls, tasks or channel state change, so detail tables reload only when needed. */
export function flowSignature(flow: Flow): string {
  return JSON.stringify([flow.calls.map(row => [row.key, row.total]), flow.channel.status,
    flow.disposition?.tasks.map(row => [row.key, row.total]), flow.audit?.total]);
}

export const GATES = ['令牌校验', '格式校验', '接口封禁', '重复请求', '通道状态', '项目策略', '频率与并发'] as const;
export type Gate = typeof GATES[number];
const GATE_BY_CODE: Record<string, Gate> = {
  TOKEN_REVOKED: '令牌校验', REQUEST_INVALID: '格式校验', API_TEMP_BANNED: '接口封禁', API_NOT_AVAILABLE: '通道状态',
  IDEMPOTENCY_CONFLICT: '重复请求', CHANNEL_PAUSED: '通道状态', POLICY_DENIED: '项目策略',
  RATE_LIMITED: '频率与并发', CONCURRENCY_LIMITED: '频率与并发',
};
export type SendResult = { http: number; code: string; replayed: boolean; requestId: string | null; status: string };

/** Maps the gateway's own response to its documented check order. Null means it reached the upstream; undefined means it cannot be told. */
export function stoppedAt(result: Pick<SendResult, 'http' | 'code' | 'replayed' | 'requestId'>): Gate | null | undefined {
  if (result.replayed) return '重复请求';
  if (result.http === 401) return '令牌校验';
  const known = GATE_BY_CODE[result.code];
  if (known) return known;
  if (result.http === 400 || result.http === 413) return '格式校验';
  return [200, 202, 502].includes(result.http) ? null : undefined;
}

export type ScenarioId = 'normal' | 'replay' | 'conflict' | 'too-long' | 'model' | 'bad-token' | 'timeout-known' | 'timeout-unknown' | 'rejected';
export type Scenario = { id: ScenarioId; name: string; hint: string; group: string; http: number; code?: string; replayed?: boolean; receipts: number;
  fault?: 'timeout_after_execution' | 'timeout_without_response_id' | 'reject_before_execution' };
export const SCENARIOS: Scenario[] = [
  { id: 'normal', group: '正常请求', name: '正常调用', hint: '新的请求编号，应放行', http: 200, receipts: 1 },
  { id: 'replay', group: '正常请求', name: '重复提交', hint: '原样重发上一次，应返回原结果', http: 200, replayed: true, receipts: 1 },
  { id: 'conflict', group: '违规请求', name: '同编号换内容', hint: '沿用编号但改动正文', http: 409, code: 'IDEMPOTENCY_CONFLICT', receipts: 1 },
  { id: 'too-long', group: '违规请求', name: '输入超长', hint: '比策略上限多 1 个字符', http: 403, code: 'POLICY_DENIED', receipts: 0 },
  { id: 'model', group: '违规请求', name: '未允许的模型', hint: '使用名单外的模型名', http: 400, code: 'REQUEST_REJECTED', receipts: 0 },
  { id: 'bad-token', group: '违规请求', name: '无效令牌', hint: '使用伪造的项目令牌', http: 401, code: 'REQUEST_REJECTED', receipts: 0 },
  { id: 'timeout-known', group: '模拟上游异常', name: '超时，可核对', hint: '有回执编号，后台应自动确认', http: 202, receipts: 1, fault: 'timeout_after_execution' },
  { id: 'timeout-unknown', group: '模拟上游异常', name: '超时，无回执', hint: '无法核对，应转人工', http: 202, receipts: 1, fault: 'timeout_without_response_id' },
  { id: 'rejected', group: '模拟上游异常', name: '上游拒绝', hint: '收到但明确未执行', http: 502, code: 'HTTP_503', receipts: 1, fault: 'reject_before_execution' },
];

export type Expectation = { http: number; code?: string; replayed?: boolean; receipts: number; because?: string };
/** Live bans and pauses legitimately change what a scenario should return, following the gateway's check order. */
export function expectationFor(scenario: Scenario, flow: Flow | null, operation: Operation): Expectation {
  const base: Expectation = { http: scenario.http, code: scenario.code, replayed: scenario.replayed, receipts: scenario.receipts };
  if (!flow || scenario.id === 'bad-token' || scenario.id === 'model') return base;
  const prior = scenario.id === 'replay' || scenario.id === 'conflict' ? 1 : 0;
  if (flow.disposition?.active_bans.some(ban => ban.operation === operation)) {
    return { http: 403, code: 'API_TEMP_BANNED', receipts: prior, because: '该接口正在封禁' };
  }
  if (!prior && flow.channel.status !== 'ACTIVE') return { http: 503, code: 'CHANNEL_PAUSED', receipts: 0, because: '通道已暂停' };
  return base;
}
export function matches(expected: Expectation, result: SendResult, receipts: number | null): boolean | null {
  if (result.http !== expected.http || (expected.code && result.code !== expected.code) || result.replayed !== (expected.replayed ?? false)) return false;
  return receipts === null ? null : receipts === expected.receipts;
}
