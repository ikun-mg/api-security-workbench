import { describe, expect, it, vi } from 'vitest';
import { RequestIdMiddleware } from './request-id.middleware.js';

describe('RequestIdMiddleware', () => {
  it('accepts a safe client correlation id', () => {
    const request = {
      header: () => 'client-123',
    } as never;
    const headers = new Map<string, string>();
    const response = {
      setHeader: (name: string, value: string) => headers.set(name, value),
    } as never;
    const next = vi.fn();

    new RequestIdMiddleware().use(request, response, next);

    expect((request as { requestId: string }).requestId).toBe('client-123');
    expect(headers.get('x-request-id')).toBe('client-123');
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('replaces unsafe correlation input', () => {
    const request = {
      header: () => '<script>alert(1)</script>',
    } as never;
    const response = { setHeader: vi.fn() } as never;

    new RequestIdMiddleware().use(request, response, vi.fn());

    expect((request as { requestId: string }).requestId).toMatch(
      /^[0-9a-f-]{36}$/,
    );
  });
});
