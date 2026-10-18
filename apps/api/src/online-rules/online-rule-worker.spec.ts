import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { OnlineRuleWorker } from './online-rule-worker.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function fixture() {
  vi.stubEnv('ONLINE_RULE_MODE', 'observe');
  const worker = new OnlineRuleWorker({} as DataSource);
  const internals = worker as unknown as { tick(): Promise<void>; recheckOne(): Promise<boolean> };
  const runOne = vi.spyOn(worker, 'runOne').mockResolvedValue(false);
  const gap = vi.spyOn(worker, 'recordOneGap').mockResolvedValue(false);
  const recheck = vi.spyOn(internals, 'recheckOne').mockResolvedValue(false);
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  return { internals, runOne, gap, recheck, stderr };
}

describe('online observer maintenance failure boundary', () => {
  it('keeps the ordinary gap then source recheck order', async () => {
    const f = fixture();
    await f.internals.tick();
    expect(f.runOne).toHaveBeenCalledTimes(1);
    expect(f.gap).toHaveBeenCalledTimes(1);
    expect(f.recheck).toHaveBeenCalledTimes(1);
    expect(f.runOne.mock.invocationCallOrder[0]).toBeLessThan(f.gap.mock.invocationCallOrder[0]);
    expect(f.gap.mock.invocationCallOrder[0]).toBeLessThan(f.recheck.mock.invocationCallOrder[0]);
    expect(f.stderr).not.toHaveBeenCalled();
  });

  it('logs a gap failure without leaking its message and still rechecks in the same tick', async () => {
    const f = fixture();
    f.gap.mockRejectedValueOnce(new Error('sensitive fixture message must not be logged'));
    f.recheck.mockResolvedValueOnce(true).mockResolvedValue(false);
    await f.internals.tick();
    expect(f.recheck).toHaveBeenCalledTimes(2);
    const logged = f.stderr.mock.calls.map(call => String(call[0])).join('');
    expect(logged).toContain('online_observation_gap_scan_failed');
    expect(logged).not.toContain('sensitive fixture message');
    await f.internals.tick();
    expect(f.gap).toHaveBeenCalledTimes(1); // 30-second throttle remains after a failed attempt.
    expect(f.recheck).toHaveBeenCalledTimes(3);
  });

  it('does not enter independent maintenance after the primary projection fails', async () => {
    const f = fixture();
    f.runOne.mockRejectedValueOnce(new Error('projection unavailable'));
    await f.internals.tick();
    expect(f.gap).not.toHaveBeenCalled();
    expect(f.recheck).not.toHaveBeenCalled();
    expect(f.stderr.mock.calls.map(call => String(call[0])).join('')).toContain('online_observer_failed');
  });
});
