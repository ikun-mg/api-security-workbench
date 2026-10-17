import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCandidates, candidateDefinitions, fixedV4ValidationCandidates, paretoFrontier, validationCandidates } from './optimize-soft-rules.mjs';

test('optimization candidates change only the two frozen soft growth ratios and remain one fixed-rule method', () => {
  const candidates = buildCandidates();
  assert.equal(candidates.length, 4);
  assert.deepEqual(candidates.map(row => row.id), candidateDefinitions.map(row => row.id));
  for (const candidate of candidates) {
    assert.deepEqual(candidate.config.engine_ids, ['rule']);
    assert.deepEqual(candidate.config.rule, buildCandidates()[0].config.rule);
    assert.ok(candidate.config.temporal.growth_count_ratio > 1);
    assert.ok(candidate.config.temporal.growth_tokens_ratio > 1);
  }
});

test('new-seed validation mode is frozen to exactly v3 and the preselected moderate candidate', () => {
  const candidates = validationCandidates();
  assert.deepEqual(candidates.map(row => row.id), ['v3_baseline', 'growth_moderate']);
  assert.deepEqual(candidates.map(row => [row.config.temporal.growth_count_ratio, row.config.temporal.growth_tokens_ratio]), [[1.4, 1.25], [1.3, 1.2]]);
});

test('fixed-v4 comparison has exact version identity and only the two approved soft-ratio changes', () => {
  const candidates = fixedV4ValidationCandidates();
  assert.deepEqual(candidates.map(row => [row.id, row.version]), [['fixed-v3', 'fixed-v3'], ['fixed-v4', 'fixed-v4']]);
  assert.deepEqual(candidates.map(row => [row.config.temporal.growth_count_ratio, row.config.temporal.growth_tokens_ratio]), [[1.4, 1.25], [1.3, 1.2]]);
  assert.deepEqual(candidates[0].config.rule, candidates[1].config.rule);
});

test('Pareto frontier preserves real trade-offs and removes only strictly dominated candidates', () => {
  const rows = [
    { id: 'balanced', metrics: { recall: .7, false_positive_rate: .04, precision: .8, event_recall: .75, median_detection_delay_windows: 3 } },
    { id: 'recall', metrics: { recall: .8, false_positive_rate: .06, precision: .76, event_recall: .82, median_detection_delay_windows: 2 } },
    { id: 'dominated', metrics: { recall: .65, false_positive_rate: .05, precision: .75, event_recall: .7, median_detection_delay_windows: 4 } },
  ];
  assert.deepEqual(paretoFrontier(rows), ['balanced', 'recall']);
});

test('Pareto frontier does not silently compare missing metrics', () => {
  const rows = [
    { id: 'complete', metrics: { recall: .7, false_positive_rate: .04, precision: .8, event_recall: .75, median_detection_delay_windows: 3 } },
    { id: 'unknown', metrics: { recall: .6, false_positive_rate: .08, precision: .7, event_recall: .6, median_detection_delay_windows: null } },
  ];
  assert.deepEqual(paretoFrontier(rows), ['complete', 'unknown']);
});
