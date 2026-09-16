import { HttpStatus } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ApiExceptionFilter } from './api-exception.filter.js';

describe('ApiExceptionFilter transport failures', () => {
  it.each([
    [{ status: 413, type: 'entity.too.large', message: 'internal detail' }, 413, 'REQUEST_BODY_TOO_LARGE'],
    [{ status: 400, type: 'entity.parse.failed', message: 'Unexpected token with input' }, 400, 'MALFORMED_JSON'],
  ])('maps a trusted parser failure without exposing parser details', (exception, status, code) => {
    const result = invoke(exception);
    expect(result.status).toHaveBeenCalledWith(status);
    expect(result.json).toHaveBeenCalledWith(expect.objectContaining({ request_id: 'req-safe', status, code }));
    expect(JSON.stringify(result.json.mock.calls[0][0])).not.toContain(exception.message);
  });

  it('does not trust arbitrary status-like properties and hides internal messages', () => {
    const result = invoke({ status: 418, message: 'database password leaked here' });
    expect(result.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(result.json).toHaveBeenCalledWith(expect.objectContaining({
      request_id: 'req-safe', status: 500, code: 'INTERNAL_ERROR', error: 'Internal server error',
    }));
  });
});

function invoke(exception: unknown) {
  const json = vi.fn();
  const response = { status: vi.fn(() => ({ json })) };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ requestId: 'req-safe' }),
      getResponse: () => response,
    }),
  };
  new ApiExceptionFilter().catch(exception, host as never);
  return { status: response.status, json };
}
