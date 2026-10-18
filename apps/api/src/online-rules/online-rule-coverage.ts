const MINUTE_MS = 60_000;

interface CoverageWindow {
  policy_version_id: string;
  policy_version: number;
  rule_version: string;
  window_start: Date;
}

/** The result describes absent rows between returned anchors, never zero traffic or a rule verdict. */
export function coverageGapsBetweenReturnedWindows(windows: CoverageWindow[]) {
  for (const window of windows) {
    const timestamp = window.window_start?.getTime();
    if (!Number.isSafeInteger(timestamp) || timestamp % MINUTE_MS !== 0) {
      throw new Error('online_window_invalid_time');
    }
  }
  const gaps = [];
  for (let index = 0; index + 1 < windows.length; index += 1) {
    const newer = windows[index]!;
    const older = windows[index + 1]!;
    if (newer.policy_version_id !== older.policy_version_id || newer.rule_version !== older.rule_version) continue;
    const span = newer.window_start.getTime() - older.window_start.getTime();
    if (!Number.isSafeInteger(span) || span < 0 || span % MINUTE_MS !== 0) throw new Error('online_window_invalid_order');
    if (span <= MINUTE_MS) continue;
    gaps.push({
      policy_version: newer.policy_version,
      from_inclusive: new Date(older.window_start.getTime() + MINUTE_MS),
      until_exclusive: newer.window_start,
      missing_minutes: span / MINUTE_MS - 1,
      reason: 'NO_WINDOW_RECORD_BETWEEN_OBSERVED_WINDOWS' as const,
    });
  }
  return gaps;
}
