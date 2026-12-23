import { channelLabel, type CountRow, type Flow, type Level, type StageId } from './flow';

export type Target = StageId | 'experiments' | 'system';
export type ModuleRow = { code: string; name: string; duty: string; level: Level; reason: string;
  facts: Array<{ label: string; value: string }>; links: Array<{ target: Target; label: string }>; unmonitored?: string };

const DEFINITIONS: Array<Pick<ModuleRow, 'code' | 'name' | 'duty' | 'links' | 'unmonitored'>> = [
  { code: 'P01', name: '项目与成员', duty: '角色隔离', links: [{ target: 'access', label: '管理' }] },
  { code: 'P02', name: '上游服务', duty: '受控上游与密钥保护', links: [{ target: 'access', label: '配置' }] },
  { code: 'P03', name: '凭据与策略', duty: '令牌、频率、并发和输入上限', links: [{ target: 'access', label: '管理' }] },
  { code: 'P04', name: '安全调用网关', duty: '校验、转发和重放控制', links: [{ target: 'gateway', label: '发送请求' }, { target: 'evidence', label: '调用记录' }] },
  { code: 'P05', name: '自动化与后台任务', duty: '检测、核对、暂停和恢复', links: [{ target: 'online', label: '在线检测' }, { target: 'disposition', label: '处置' }] },
  { code: 'P06', name: '证据工作台', duty: '审计、时间线和实验结果', links: [{ target: 'audit', label: '审计' }, { target: 'experiments', label: '实验数据' }] },
  { code: 'P07', name: '运维与交付', duty: '部署、健康和迁移', links: [{ target: 'system', label: '运行节点' }], unmonitored: '备份恢复与独立复现没有实时数据，以文档证据为准' },
  { code: 'P08', name: '接口级临时封禁', duty: '按项目和接口限时封禁', links: [{ target: 'access', label: '设置封禁' }] },
];
const sum = (rows: CountRow[], field: 'total' | 'recent' = 'total') => rows.reduce((value, row) => value + row[field], 0);
const of = (rows: CountRow[], key: string) => rows.find(row => row.key === key)?.total ?? 0;
type State = Pick<ModuleRow, 'level' | 'reason' | 'facts'>;

/** Every value comes from the live flow response. Missing or restricted data is idle, never healthy. */
export function buildModules(flow: Flow | null): ModuleRow[] {
  const states = flow ? describe(flow) : {};
  return DEFINITIONS.map(item => ({ ...item, ...(states[item.code] ?? { level: 'idle' as const, reason: '还没有读取到状态', facts: [] }) }));
}

function describe(flow: Flow): Record<string, State> {
  const { project, system, access, calls, channel, gateway, detection, disposition, audit } = flow;
  const fact = (label: string, value: string | number) => ({ label, value: String(value) });
  const restricted: State = { level: 'idle', reason: '当前角色无权查看', facts: [] };
  const online = (role: string) => system.nodes.filter(node => node.role === role && node.freshness === 'CURRENT').length;
  const paused = channel.status !== 'ACTIVE';
  const recentCalls = sum(calls, 'recent');
  const waiting = disposition ? of(disposition.tasks, 'MANUAL_REQUIRED') : 0;
  const harness = { READY: '就绪', UNAVAILABLE: '未响应', NOT_USED: '未使用' }[system.harness];
  const missingCredential = !access.active_tokens ? '没有有效令牌' : access.policy_version === null ? '没有调用策略' : '';
  const outage = !online('api') ? '没有在线网关' : !online('worker') ? '没有在线后台任务' : '';
  return {
    P01: { level: project.status === 'ACTIVE' ? 'ok' : 'blocked', reason: project.status === 'ACTIVE' ? '' : '项目已停用',
      facts: [fact('项目', project.status === 'ACTIVE' ? '启用' : '停用'), fact('成员', access.members)] },
    P02: { level: system.harness === 'UNAVAILABLE' ? 'blocked' : access.upstream_configured ? 'ok' : 'attention',
      reason: system.harness === 'UNAVAILABLE' ? '模拟上游未响应' : access.upstream_configured ? '' : '尚未配置上游',
      facts: [fact('类型', system.upstream_mode === 'harness' ? '模拟上游' : system.upstream_mode), fact('状态', harness), fact('已执行', of(calls, 'EXECUTION_CONFIRMED'))] },
    P03: { level: missingCredential ? 'attention' : 'ok', reason: missingCredential,
      facts: [fact('有效令牌', access.active_tokens), fact('策略', access.policy_version === null ? '无' : `v${access.policy_version}`),
        ...(gateway?.policy ? [fact('每分钟上限', gateway.policy.max_requests_per_minute)] : [])] },
    P04: { level: paused ? 'blocked' : online('api') ? 'ok' : 'blocked', reason: paused ? `通道${channelLabel(channel.status)}` : online('api') ? '' : '没有在线网关',
      facts: [fact('放行', sum(calls)), ...(gateway ? [fact('拦截', sum(gateway.denials))] : []), fact(`近 ${flow.recent_window_minutes} 分钟放行`, recentCalls)] },
    P05: disposition && detection ? { level: !online('worker') ? 'blocked' : paused || waiting ? 'attention' : 'ok',
      reason: !online('worker') ? '没有在线后台任务' : paused ? '通道等待人工恢复' : waiting ? `${waiting} 个任务等待人工` : '',
      facts: [fact('任务', sum(disposition.tasks)), fact('待人工', waiting), fact('规则命中', detection.mode === 'OBSERVE' ? detection.matched : '未开启')] } : restricted,
    P06: audit ? { level: 'ok', reason: '', facts: [fact('审计事件', audit.total), fact('链上序号', audit.events[0]?.chain_sequence ?? '无')] } : restricted,
    P07: { level: outage ? 'blocked' : 'ok', reason: outage,
      facts: [fact('网关', online('api')), fact('后台任务', online('worker')), fact('数据库迁移', system.migrations)] },
    P08: disposition ? { level: disposition.active_bans.length ? 'attention' : 'ok',
      reason: disposition.active_bans.length ? `${disposition.active_bans.map(ban => ban.operation).join('、')} 封禁中` : '',
      facts: [fact('生效封禁', disposition.active_bans.length)] } : restricted,
  };
}
