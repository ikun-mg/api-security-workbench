import type { EChartsCoreOption } from 'echarts/core';

export type ChartMetrics = { tp: number; fp: number; tn: number; fn: number; recall: number | null; false_positive_rate: number | null; event_recall: number | null };
export type ChartScenario = { id: string; name: string; windows: number; metrics: ChartMetrics };
const ink = '#58615c';
const gridLine = '#e7e6df';
const shortNames: Record<string, string> = { normal: '正常调用', rule_violation: '明确违规', slow_growth: '缓慢增长', retry_outage: '重试 / 故障', legitimate_batch: '合法批量' };
export const outcomeSeries = [
  { key: 'tn', name: '正确正常 TN', color: '#9caaa1' },
  { key: 'tp', name: '正确检出 TP', color: '#167568' },
  { key: 'fp', name: '误报 FP', color: '#c78027' },
  { key: 'fn', name: '漏报 FN', color: '#bf5b47' },
] as const;

export function scenarioOption(rows: ChartScenario[]): EChartsCoreOption {
  return {
    aria: { enabled: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, renderMode: 'richText', confine: true },
    legend: { bottom: 0, left: 'center', textStyle: { color: ink, fontSize: 11 }, itemWidth: 10, itemHeight: 10, selectedMode: false },
    grid: { left: 90, right: 20, top: 12, bottom: 65 },
    xAxis: { type: 'value', name: '窗口数', nameLocation: 'middle', nameGap: 27, minInterval: 1, nameTextStyle: { color: ink }, axisLabel: { color: ink }, splitLine: { lineStyle: { color: gridLine } } },
    yAxis: { type: 'category', inverse: true, data: rows.map(row => shortNames[row.id] ?? row.name), axisTick: { show: false }, axisLine: { show: false }, axisLabel: { color: ink } },
    series: outcomeSeries.map(series => ({ name: series.name, type: 'bar', stack: 'windows', barMaxWidth: 22,
      itemStyle: { color: series.color }, emphasis: { focus: 'series' }, data: rows.map(row => row.metrics[series.key]) })),
  };
}

export function versionOption(baseline: ChartMetrics, current: ChartMetrics): EChartsCoreOption {
  const values = (metrics: ChartMetrics) => [metrics.recall, metrics.false_positive_rate, metrics.event_recall].map(value => value === null ? null : value * 100);
  return {
    aria: { enabled: true },
    tooltip: { trigger: 'axis', renderMode: 'richText', confine: true, valueFormatter: (value: unknown) => value === null || value === undefined ? '不适用' : `${Number(value).toFixed(1)}%` },
    legend: { bottom: 0, textStyle: { color: ink }, itemWidth: 10, itemHeight: 10 },
    grid: { left: 44, right: 16, top: 16, bottom: 65 },
    xAxis: { type: 'category', data: ['窗口检出率', '正常误报率', '事件检出率'], axisTick: { show: false }, axisLine: { show: false }, axisLabel: { color: ink, fontSize: 11 } },
    yAxis: { type: 'value', min: 0, max: 100, axisLabel: { formatter: '{value}%', color: ink }, splitLine: { lineStyle: { color: gridLine } } },
    series: [
      { name: 'fixed-v2', type: 'bar', barMaxWidth: 24, itemStyle: { color: '#b4bbb1', borderRadius: [2, 2, 0, 0] }, data: values(baseline) },
      { name: 'fixed-v3', type: 'bar', barMaxWidth: 24, itemStyle: { color: '#167568', borderRadius: [2, 2, 0, 0] }, data: values(current) },
    ],
  };
}

export type Outcome = 'tn' | 'tp' | 'fp' | 'fn';
export function flowOption(metrics: ChartMetrics, focus: Outcome | null = null): EChartsCoreOption {
  const routes: Record<Outcome, [string, string]> = {
    tn: ['实际正常', '判为正常'], tp: ['实际异常', '判为异常'], fp: ['实际正常', '判为异常'], fn: ['实际异常', '判为正常'],
  };
  const links = outcomeSeries.filter(s => metrics[s.key] > 0).map(s => ({
    source: routes[s.key][0], target: routes[s.key][1], value: metrics[s.key], outcome: s.key,
    lineStyle: { color: s.color, opacity: focus && focus !== s.key ? 0.12 : 0.65 },
  }));
  const names = new Set(links.flatMap(link => [link.source, link.target]));
  return {
    aria: { enabled: true }, tooltip: { trigger: 'item', renderMode: 'richText', confine: true },
    series: [{ id: 'decision-flow', type: 'sankey', left: 64, right: 64, top: 24, bottom: 24, nodeWidth: 7, nodeGap: 48,
      draggable: false, layoutIterations: 0, nodeAlign: 'justify',
      data: ['实际正常', '实际异常', '判为正常', '判为异常'].filter(name => names.has(name)).map(name => ({ name, itemStyle: { color: '#384a43' } })),
      links, label: { color: ink, fontSize: 12, position: 'left' },
      levels: [{ depth: 0, label: { position: 'left' } }, { depth: 1, label: { position: 'right' } }],
      lineStyle: { curveness: 0.5 }, emphasis: { focus: 'adjacency' },
    }],
  };
}
