import type { EChartsCoreOption } from 'echarts/core';
import type { Flow } from './flow';

export type OutcomeLink = { source: string; target: string; value: number; color: string };
const ROOT = '全部请求', ADMITTED = '放行', REPLAYED = '重放，返回原结果', DENIED = '拦截';
const STATES: Record<string, [string, string]> = { EXECUTION_CONFIRMED: ['上游已执行', '#2563eb'], CONFIRMED_NOT_EXECUTED: ['确认未执行', '#7c8da6'],
  EXECUTION_UNKNOWN: ['结果未知', '#e0a100'], MANUAL_REVIEW: ['转人工', '#e0a100'] };
const REASONS: Record<string, string> = { POLICY_DENIED: '违反策略', IDEMPOTENCY_CONFLICT: '同编号换内容', API_TEMP_BANNED: '接口封禁', CHANNEL_PAUSED: '通道暂停',
  RATE_LIMITED: '超出频率', CONCURRENCY_LIMITED: '超出并发' };

/** Splits this project's recorded requests by where they ended. The parts always add up to the total. */
export function outcomeLinks(flow: Flow): OutcomeLink[] {
  const rows = (items: Array<{ key: string; total: number }>) => items.filter(row => row.total > 0);
  const calls = rows(flow.calls), denials = rows(flow.gateway?.denials ?? []);
  const sum = (items: Array<{ total: number }>) => items.reduce((value, row) => value + row.total, 0);
  return [
    { source: ROOT, target: ADMITTED, value: sum(calls), color: '#2563eb' },
    { source: ROOT, target: REPLAYED, value: flow.gateway?.replays.total ?? 0, color: '#14a08a' },
    { source: ROOT, target: DENIED, value: sum(denials), color: '#eb6834' },
    ...calls.map(row => ({ source: ADMITTED, target: STATES[row.key]?.[0] ?? '处理中', value: row.total, color: STATES[row.key]?.[1] ?? '#7c8da6' })),
    ...denials.map(row => ({ source: DENIED, target: REASONS[row.key] ?? row.key, value: row.total, color: '#eb6834' })),
  ].filter(link => link.value > 0);
}

export function outcomeOption(links: OutcomeLink[]): EChartsCoreOption {
  const color = new Map(links.map(link => [link.target, link.color]));
  const total = new Map<string, number>();
  for (const link of links) {
    total.set(link.target, (total.get(link.target) ?? 0) + link.value);
    if (link.source === ROOT) total.set(ROOT, (total.get(ROOT) ?? 0) + link.value);
  }
  return {
    aria: { enabled: true }, tooltip: { trigger: 'item', renderMode: 'richText', confine: true },
    series: [{ id: 'request-outcomes', type: 'sankey', left: 4, right: 128, top: 12, bottom: 12, nodeWidth: 12, nodeGap: 16, draggable: false, nodeAlign: 'left',
      data: [...total.keys()].map(name => ({ name, itemStyle: { color: color.get(name) ?? '#0e2342' }, label: { formatter: `${name}  ${total.get(name)}` } })),
      links: links.map(link => ({ source: link.source, target: link.target, value: link.value, lineStyle: { color: link.color, opacity: .32 } })),
      label: { color: '#10213a', fontSize: 13, fontWeight: 600, fontFamily: '"Inter", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif', position: 'right' }, emphasis: { focus: 'adjacency' } }],
  };
}
