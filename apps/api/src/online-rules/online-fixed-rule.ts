export const FIXED_ONLINE_RULE_VERSION = 'fixed-online-v1' as const;
export const FIXED_ONLINE_RULE_POLICY = Object.freeze({
  minimumAdmitted: 10,
  confirmedFailureRatio: 0.2,
  sameKeyReplayRatio: 0.15,
});

export type FixedOnlineRuleStatus = 'INSUFFICIENT_EVIDENCE' | 'NO_MATCH' | 'OBSERVATION_MATCH';

export interface FixedOnlineRuleResult {
  version: typeof FIXED_ONLINE_RULE_VERSION;
  status: FixedOnlineRuleStatus;
  reasons: string[];
  admitted_count: number;
  replay_count: number;
  confirmed_failure_ratio: number | null;
  same_key_replay_ratio: number | null;
  minimum_admitted: number;
  confirmed_failure_threshold: number;
  same_key_replay_threshold: number;
}

export interface FixedOnlineRuleInput {
  admittedCount: number;
  replayCount: number;
  confirmedNotExecutedCount: number;
  unknownCount: number;
  duplicateAdmissions: boolean;
}

/** Fixed one-window combination rule; this function never mutates channel or task state. */
export function evaluateFixedOnlineRule(input: FixedOnlineRuleInput): FixedOnlineRuleResult {
  const admitted = Number.isSafeInteger(input.admittedCount) && input.admittedCount >= 0 ? input.admittedCount : 0;
  const replays = Number.isSafeInteger(input.replayCount) && input.replayCount >= 0 ? input.replayCount : 0;
  const notExecuted = Number.isSafeInteger(input.confirmedNotExecutedCount) &&
    input.confirmedNotExecutedCount >= 0 && input.confirmedNotExecutedCount <= admitted
    ? input.confirmedNotExecutedCount : null;
  const unknown = Number.isSafeInteger(input.unknownCount) && input.unknownCount >= 0 ? input.unknownCount : Number.MAX_SAFE_INTEGER;
  const failureRatio = admitted > 0 && notExecuted !== null ? notExecuted / admitted : null;
  const replayRatio = admitted + replays > 0 ? replays / (admitted + replays) : null;
  const reasons: string[] = [];

  if (admitted < FIXED_ONLINE_RULE_POLICY.minimumAdmitted) reasons.push('MINIMUM_SAMPLE_NOT_MET');
  if (unknown > 0) reasons.push('UNKNOWN_OUTCOME');
  if (input.duplicateAdmissions) reasons.push('DUPLICATE_ADMISSION');
  if (notExecuted === null) reasons.push('INVALID_OUTCOME_COUNTS');

  const eligible = reasons.length === 0 && failureRatio !== null && replayRatio !== null;
  if (!eligible) {
    return result('INSUFFICIENT_EVIDENCE', reasons, admitted, replays, failureRatio, replayRatio);
  }

  const failureMatched = failureRatio >= FIXED_ONLINE_RULE_POLICY.confirmedFailureRatio;
  const replayMatched = replayRatio >= FIXED_ONLINE_RULE_POLICY.sameKeyReplayRatio;
  if (failureMatched && replayMatched) {
    return result('OBSERVATION_MATCH', ['FAILURE_REPLAY_COMBINATION_MATCH'], admitted, replays, failureRatio, replayRatio);
  }
  if (!failureMatched) reasons.push('FAILURE_RATIO_BELOW_THRESHOLD');
  if (!replayMatched) reasons.push('SAME_KEY_REPLAY_RATIO_BELOW_THRESHOLD');
  return result('NO_MATCH', reasons, admitted, replays, failureRatio, replayRatio);
}

function result(status: FixedOnlineRuleStatus, reasons: string[], admitted: number, replays: number,
  failureRatio: number | null, replayRatio: number | null): FixedOnlineRuleResult {
  return {
    version: FIXED_ONLINE_RULE_VERSION,
    status,
    reasons,
    admitted_count: admitted,
    replay_count: replays,
    confirmed_failure_ratio: failureRatio,
    same_key_replay_ratio: replayRatio,
    minimum_admitted: FIXED_ONLINE_RULE_POLICY.minimumAdmitted,
    confirmed_failure_threshold: FIXED_ONLINE_RULE_POLICY.confirmedFailureRatio,
    same_key_replay_threshold: FIXED_ONLINE_RULE_POLICY.sameKeyReplayRatio,
  };
}

export const FIXED_ONLINE_RULE_REASONS = Object.freeze([
  'MINIMUM_SAMPLE_NOT_MET', 'UNKNOWN_OUTCOME', 'DUPLICATE_ADMISSION', 'INVALID_OUTCOME_COUNTS',
  'FAILURE_REPLAY_COMBINATION_MATCH', 'FAILURE_RATIO_BELOW_THRESHOLD', 'SAME_KEY_REPLAY_RATIO_BELOW_THRESHOLD',
] as const);
