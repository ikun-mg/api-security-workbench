import { describe, expect, it } from 'vitest';
import { assertGatewayTransition, canonicalRequestDigest } from './gateway.state.js';

describe('gateway state and request identity', () => {
  it('accepts specified transitions and rejects unsafe shortcuts', () => {
    expect(() => assertGatewayTransition('RECEIVED', 'READY_TO_SEND')).not.toThrow();
    expect(() => assertGatewayTransition('SENDING', 'EXECUTION_UNKNOWN')).not.toThrow();
    expect(() => assertGatewayTransition('EXECUTION_UNKNOWN', 'SENDING')).toThrow('Illegal gateway transition');
    expect(() => assertGatewayTransition('RECEIVED', 'EXECUTION_CONFIRMED')).toThrow('Illegal gateway transition');
  });

  it('binds idempotency to every modeled request field', () => {
    const base = { model: 'gpt-4.1-mini-2025-04-14', input: 'hello', max_output_tokens: 32 };
    expect(canonicalRequestDigest(base)).toHaveLength(64);
    expect(canonicalRequestDigest(base)).toBe(canonicalRequestDigest({ ...base }));
    expect(canonicalRequestDigest(base)).not.toBe(canonicalRequestDigest({ ...base, input: 'changed' }));
    expect(canonicalRequestDigest(base)).not.toBe(canonicalRequestDigest({ ...base, max_output_tokens: 33 }));
  });
});
