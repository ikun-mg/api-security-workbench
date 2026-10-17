import { describe, expect, it } from 'vitest';
import { validateAndProject } from './fixed-rule-search.service.js';

const ids = ['v3_baseline', 'growth_moderate', 'growth_recall_oriented', 'growth_conservative'];
const scenarios = ['normal', 'rule_violation', 'slow_growth', 'retry_outage', 'legitimate_batch'];
const metrics = { tp: 1, fp: 2, tn: 3, fn: 4, recall: 0.2, false_positive_rate: 0.4, precision: 0.33, p95_decision_ms: 0.02, event_recall: 0.5, median_detection_delay_windows: 2 };
const runId = 'soft-optimization-dev-2026-10-17T12-30-00-000Z-a1b2c3d4';
function report() {
  return {
    schema_version: 1, scope: 'FIXED_RULE_DEVELOPMENT_ONLY', run_id: runId, evaluated_at: '2026-10-17T12:30:00.000Z', mode: 'search',
    dataset_count: 5, streams_per_dataset: 40, input_hashes_verified: true, predictions_committed_before_reveal: true, one_method: 'rule',
    pareto_frontier: [...ids], candidates: ids.map((id, index) => ({ id, version: 'fixed-v3', config: { growth_count_ratio: [1.4, 1.3, 1.2, 1.6][index], growth_tokens_ratio: [1.25, 1.2, 1.1, 1.35][index] }, metrics, by_scenario: scenarios.map(scenario => ({ scenario, name: scenario, metrics })) })),
    limitations: ['揭盲合成开发数据'], freeze_sha256: 'a'.repeat(64),
  };
}

describe('fixed-rule development search aggregate boundary', () => {
  it('projects only the declared four-candidate aggregate schema', () => {
    const output = validateAndProject(report(), runId);
    expect(output.candidates).toHaveLength(4);
    expect(output.candidates[0].by_scenario).toHaveLength(5);
    expect(JSON.stringify(output)).not.toMatch(/seed|labels|private|truth|sample|timeline|dataset_index/i);
  });

  it.each([
    ['extra seed field', (value: Record<string, any>) => { value.seed = 'secret'; }],
    ['private per-sample rows', (value: Record<string, any>) => { value.candidates[0].timeline = [{ truth: true }]; }],
    ['wrong mode', (value: Record<string, any>) => { value.mode = 'validate-v4'; }],
    ['candidate order/count', (value: Record<string, any>) => { value.candidates.pop(); }],
    ['scenario identity', (value: Record<string, any>) => { value.candidates[0].by_scenario[0].scenario = 'private'; }],
  ])('rejects %s', (_name, mutate) => {
    const invalid = report() as unknown as Record<string, any>;
    mutate(invalid);
    expect(() => validateAndProject(invalid, runId)).toThrow();
  });

  it('rejects a path-controlled run id before it can select a report path', () => {
    expect(() => validateAndProject(report(), '../private')).toThrow();
  });
});
