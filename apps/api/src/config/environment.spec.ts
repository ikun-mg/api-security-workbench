import { describe, expect, it } from 'vitest';
import { validateEnvironment } from './environment.js';

function baseEnvironment(): Record<string, unknown> {
  return {
    DATABASE_URL: 'postgresql://gateway:local-only@127.0.0.1:5432/gateway',
    JWT_SECRET: 'x'.repeat(32),
    TOKEN_PEPPER: 'y'.repeat(32),
    CREDENTIAL_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
  };
}

describe('environment validation', () => {
  it('keeps upstream access disabled by default', () => {
    expect(validateEnvironment(baseEnvironment()).UPSTREAM_MODE).toBe('disabled');
  });

  it('rejects unsupported real upstream modes', () => {
    expect(() => validateEnvironment({ ...baseEnvironment(), UPSTREAM_MODE: 'openai' })).toThrow(
      'UPSTREAM_MODE must be disabled or harness',
    );
  });

  it('rejects credentials embedded in the harness URL', () => {
    expect(() =>
      validateEnvironment({
        ...baseEnvironment(),
        UPSTREAM_MODE: 'harness',
        HARNESS_BASE_URL: 'http://user:password@harness:4100',
      }),
    ).toThrow('HARNESS_BASE_URL must be an HTTP(S) URL without credentials');
  });

  it('rejects known local defaults in production unless local use is explicit', () => {
    const environment = { ...baseEnvironment(), NODE_ENV: 'production', JWT_SECRET: 'local-compose-jwt-secret-at-least-32-chars' };
    expect(() => validateEnvironment(environment)).toThrow('Known local defaults require');
    expect(validateEnvironment({ ...environment, ALLOW_INSECURE_LOCAL_DEFAULTS: 'true' }).ALLOW_INSECURE_LOCAL_DEFAULTS).toBe('true');
  });

  it('rejects unsafe authentication throttle bounds', () => {
    expect(() => validateEnvironment({ ...baseEnvironment(), LOGIN_FAILURE_LIMIT: 2 })).toThrow('LOGIN_FAILURE_LIMIT');
    expect(() => validateEnvironment({ ...baseEnvironment(), LOGIN_FAILURE_WINDOW_SECONDS: 10 })).toThrow('LOGIN_FAILURE_WINDOW_SECONDS');
    expect(() => validateEnvironment({ ...baseEnvironment(), LOGIN_BLOCK_SECONDS: 10 })).toThrow('LOGIN_BLOCK_SECONDS');
  });
});
