import { describe, expect, it } from 'vitest';
import { HarnessStore } from './harness.js';

describe('HarnessStore', () => {
  it('keeps an independent stage record for a deterministic response', () => {
    const store = new HarnessStore();
    const record = store.create('run-001', 'client-001');
    store.stage(record, 'headers_received');
    store.stage(record, 'execution_accepted');
    const response = store.complete(record, 'hello');
    store.stage(record, 'execution_completed');

    expect(response.status).toBe('completed');
    expect(response.output_text).toBe('HARNESS_OK: hello');
    expect(store.getRecord(record.id)?.stages.map((entry) => entry.stage)).toEqual([
      'headers_received',
      'execution_accepted',
      'execution_completed',
    ]);
    expect(store.getResponse(record.id)).toEqual(response);
  });

  it('queries independent records by test run without exposing other runs', () => {
    const store = new HarnessStore();
    const first = store.create('run-a');
    store.create('run-b');
    expect(store.findByTestRunId('run-a').map((record) => record.id)).toEqual([first.id]);
    expect(store.findByClientRequestId('missing')).toEqual([]);
    expect(store.findByTestRunId('missing')).toEqual([]);
  });

  it('consumes a deterministic fault scenario exactly once', () => {
    const store = new HarnessStore();
    store.setScenario('fault-1', 'timeout_after_execution');
    expect(store.takeScenario('fault-1')).toBe('timeout_after_execution');
    expect(store.takeScenario('fault-1')).toBeUndefined();
    store.setScenario('fault-2', 'timeout_without_response_id');
    expect(store.takeScenario('fault-2')).toBe('timeout_without_response_id');
    expect(store.takeScenario('fault-2')).toBeUndefined();
    store.setScenario('fault-3', 'reject_before_execution');
    expect(store.takeScenario('fault-3')).toBe('reject_before_execution');
    expect(store.takeScenario('fault-3')).toBeUndefined();
  });

  it('exposes a controllable capability readiness state independently of liveness', () => {
    const store = new HarnessStore();
    expect(store.isReady()).toBe(true);
    store.setReady(false);
    expect(store.isReady()).toBe(false);
    store.setReady(true);
    expect(store.isReady()).toBe(true);
  });
});
