import type { EChartsCoreOption } from 'echarts/core';

export type ChartMetrics = { tp: number; fp: number; tn: number; fn: number; recall: number | null; false_positive_rate: number | null; event_recall: number | null };
export type ChartScenario = { id: string; name: string; windows: number; metrics: ChartMetrics };
const ink = '#53647b';
const gridLine = '#e9eef5';
const shortNames: Record<string, string> = { normal: '正常调用', rule_violation: '明确违规', slow_growth: '缓慢增长', retry_outage: '重试 / 故障', legitimate_batch: '合法批量' };
export const outcomeSeries = [
  { key: 'tn', name: '正确放行 TN', color: '#cbd7e9' },
  { key: 'tp', name: '正确检出 TP', color: '#346be8' },
  { key: 'fp', name: '误报 FP', color: '#dc8b28' },
  { key: 'fn', name: '漏报 FN', color: '#d45c78' },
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
      { name: 'fixed-v2', type: 'bar', barMaxWidth: 24, itemStyle: { color: '#b5c6e2', borderRadius: [4, 4, 0, 0] }, data: values(baseline) },
      { name: 'fixed-v3', type: 'bar', barMaxWidth: 24, itemStyle: { color: '#346be8', borderRadius: [4, 4, 0, 0] }, data: values(current) },
    ],
  };
}
