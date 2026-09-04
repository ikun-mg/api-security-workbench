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
});
