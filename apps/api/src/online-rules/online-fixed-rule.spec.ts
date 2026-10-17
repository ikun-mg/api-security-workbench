import { describe, expect, it } from 'vitest';
import { evaluateFixedOnlineRule } from './online-fixed-rule.js';

function input(overrides: Partial<Parameters<typeof evaluateFixedOnlineRule>[0]> = {}) {
  return { admittedCount: 10, replayCount: 2, confirmedNotExecutedCount: 2, unknownCount: 0,
    duplicateAdmissions: false, ...overrides };
}

describe('fixed-online-v1', () => {
  it('matches only when both fixed failure and same-key replay ratios meet inclusive thresholds', () => {
    expect(evaluateFixedOnlineRule(input())).toMatchObject({ version: 'fixed-online-v1', status: 'OBSERVATION_MATCH',
      confirmed_failure_ratio: 0.2, same_key_replay_ratio: 2 / 12,
      reasons: ['FAILURE_REPLAY_COMBINATION_MATCH'] });
    expect(evaluateFixedOnlineRule(input({ admittedCount: 17, replayCount: 3,
      confirmedNotExecutedCount: 4 })).status).toBe('OBSERVATION_MATCH');
  });

  it('does not call an above-threshold single signal a combination match', () => {
    expect(evaluateFixedOnlineRule(input({ confirmedNotExecutedCount: 2, replayCount: 1 }))).toMatchObject({
      status: 'NO_MATCH', reasons: ['SAME_KEY_REPLAY_RATIO_BELOW_THRESHOLD'],
    });
    expect(evaluateFixedOnlineRule(input({ confirmedNotExecutedCount: 1, replayCount: 2 }))).toMatchObject({
      status: 'NO_MATCH', reasons: ['FAILURE_RATIO_BELOW_THRESHOLD'],
    });
  });

  it('keeps hard rule/resource denials out of the admitted and confirmed-failure denominators', () => {
    const admitted = evaluateFixedOnlineRule(input({ admittedCount: 10, confirmedNotExecutedCount: 0, replayCount: 0 }));
    expect(admitted).toMatchObject({ status: 'NO_MATCH', admitted_count: 10, confirmed_failure_ratio: 0,
      same_key_replay_ratio: 0 });
  });

  it('requires minimum sample and refuses unknown, invalid, or duplicate source outcomes', () => {
    expect(evaluateFixedOnlineRule(input({ admittedCount: 9 })).reasons).toContain('MINIMUM_SAMPLE_NOT_MET');
    expect(evaluateFixedOnlineRule(input({ unknownCount: 1 }))).toMatchObject({ status: 'INSUFFICIENT_EVIDENCE',
      reasons: ['UNKNOWN_OUTCOME'] });
    expect(evaluateFixedOnlineRule(input({ duplicateAdmissions: true })).reasons).toContain('DUPLICATE_ADMISSION');
    expect(evaluateFixedOnlineRule(input({ confirmedNotExecutedCount: 11 })).reasons).toContain('INVALID_OUTCOME_COUNTS');
  });

  it('preserves the actual tradeoff when legitimate batch observations share the fixed failure/replay pattern', () => {
    const normalBatch = evaluateFixedOnlineRule(input({ confirmedNotExecutedCount: 0, replayCount: 0 }));
    const overlappingBatch = evaluateFixedOnlineRule(input());
    expect(normalBatch.status).toBe('NO_MATCH');
    expect(overlappingBatch.status).toBe('OBSERVATION_MATCH');
  });
});
