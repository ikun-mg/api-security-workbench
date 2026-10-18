import { describe, expect, it } from 'vitest';
import { flowOption, scenarioOption, versionOption, type ChartMetrics } from './chart-options';
const metrics: ChartMetrics = { tp: 84, fp: 89, tn: 214, fn: 86, recall: 84 / 170, false_positive_rate: 89 / 303, event_recall: 7 / 8 };
describe('aggregate chart mapping', () => {
  it('routes all four outcomes from truth to prediction with conserved counts', () => {
    const series = (flowOption(metrics).series as any[])[0];
    expect(series.links.map((l: any) => [l.source, l.target, l.value, l.outcome])).toEqual([
      ['实际正常', '判为正常', 214, 'tn'], ['实际异常', '判为异常', 84, 'tp'],
      ['实际正常', '判为异常', 89, 'fp'], ['实际异常', '判为正常', 86, 'fn'],
    ]);
    expect(series.links.reduce((sum: number, l: any) => sum + l.value, 0)).toBe(473);
  });
  it('focus dims other flows without removing any counts; zero outcomes create no phantom flow', () => {
    const series = (flowOption(metrics, 'fn').series as any[])[0];
    expect(series.links.map((l: any) => l.value)).toEqual([214, 84, 89, 86]);
    expect(series.links.map((l: any) => l.lineStyle.opacity)).toEqual([0.12, 0.12, 0.12, 0.65]);
    const empty = (flowOption({ ...metrics, tn: 0, tp: 0, fp: 0, fn: 0 }).series as any[])[0];
    expect(empty.links).toEqual([]); expect(empty.data).toEqual([]);
    expect(flowOption(metrics).tooltip).toMatchObject({ renderMode: 'richText', confine: true });
  });
  it('preserves every count without hiding FP/FN or inventing per-window series', () => {
    const input = [{ id: 'slow_growth', name: '缓慢增长', windows: 473, metrics }];
    const copy = JSON.stringify(input);
    const option = scenarioOption(input);
    const series = option.series as Array<{ name: string; data: number[] }>;
    expect(series.map(s => s.data[0])).toEqual([214, 84, 89, 86]);
    expect(series.reduce((sum, s) => sum + s.data[0], 0)).toBe(473);
    expect(JSON.stringify(input)).toBe(copy);
    expect(JSON.stringify(option)).not.toContain('timeline');
  });
  it('does not turn missing denominators into zero or clip percentages to improve scores', () => {
    const option = versionOption({ ...metrics, recall: null, false_positive_rate: 0, event_recall: null }, metrics);
    const series = option.series as Array<{ data: Array<number | null> }>;
    expect(series[0].data).toEqual([null, 0, null]);
    expect(series[1].data).toEqual([84 / 170 * 100, 89 / 303 * 100, 87.5]);
  });
  it('uses non-HTML confined tooltips and a common percentage scale', () => {
    expect(scenarioOption([]).tooltip).toMatchObject({ renderMode: 'richText', confine: true });
    expect(versionOption(metrics, metrics)).toMatchObject({ tooltip: { renderMode: 'richText', confine: true }, yAxis: { min: 0, max: 100 } });
  });
});
