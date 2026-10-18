import { describe, expect, it } from 'vitest';
import { coverageGapsBetweenReturnedWindows } from './online-rule-coverage.js';

const row = (minute: number, policy = 'policy-a', version = 1, rule = 'online-observer-v0') => ({
  policy_version_id: policy, policy_version: version, rule_version: rule,
  window_start: new Date(Date.UTC(2026, 9, 18, 0, minute)),
});

describe('online observation coverage', () => {
  it('locates only minutes between adjacent returned anchors of the same policy and rule', () => {
    expect(coverageGapsBetweenReturnedWindows([row(7), row(4), row(3)])).toEqual([{
      policy_version: 1,
      from_inclusive: new Date('2026-10-18T00:05:00.000Z'),
      until_exclusive: new Date('2026-10-18T00:07:00.000Z'),
      missing_minutes: 2,
      reason: 'NO_WINDOW_RECORD_BETWEEN_OBSERVED_WINDOWS',
    }]);
  });

  it('cannot infer first, last, cross-policy, cross-rule or same-minute coverage', () => {
    expect(coverageGapsBetweenReturnedWindows([])).toEqual([]);
    expect(coverageGapsBetweenReturnedWindows([row(7)])).toEqual([]);
    expect(coverageGapsBetweenReturnedWindows([row(7, 'policy-b', 2), row(4)])).toEqual([]);
    expect(coverageGapsBetweenReturnedWindows([row(7, 'policy-a', 1, 'v2'), row(4)])).toEqual([]);
    expect(coverageGapsBetweenReturnedWindows([row(7), row(7)])).toEqual([]);
  });

  it('fails closed on malformed or unsorted authoritative timestamps', () => {
    expect(() => coverageGapsBetweenReturnedWindows([{ ...row(7), window_start: new Date('invalid') }])).toThrow('online_window_invalid_time');
    expect(() => coverageGapsBetweenReturnedWindows([{ ...row(7), window_start: new Date('2026-10-18T00:07:30Z') }])).toThrow('online_window_invalid_time');
    expect(() => coverageGapsBetweenReturnedWindows([row(4), row(7)])).toThrow('online_window_invalid_order');
  });
});
