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
    expect(validateEnvironment(baseEnvironment()).ONLINE_RULE_MODE).toBe('disabled');
  });

  it('keeps the development search explicitly opt-in and limited to a database-backed Harness API', () => {
    expect(validateEnvironment(baseEnvironment()).FIXED_RULE_SEARCH_ENABLED).toBe('false');
    expect(validateEnvironment({ ...baseEnvironment(), UPSTREAM_MODE: 'harness', HARNESS_BASE_URL: 'http://harness:4100', FIXED_RULE_SEARCH_ENABLED: 'true' }).FIXED_RULE_SEARCH_ENABLED).toBe('true');
    expect(() => validateEnvironment({ ...baseEnvironment(), FIXED_RULE_SEARCH_ENABLED: 'true' })).toThrow('UPSTREAM_MODE=harness');
    expect(() => validateEnvironment({ ...baseEnvironment(), APP_ROLE: 'worker', UPSTREAM_MODE: 'harness', FIXED_RULE_SEARCH_ENABLED: 'true' })).toThrow('APP_ROLE=api');
    expect(() => validateEnvironment({ ...baseEnvironment(), DATABASE_ENABLED: 'false', UPSTREAM_MODE: 'harness', FIXED_RULE_SEARCH_ENABLED: 'true' })).toThrow('DATABASE_ENABLED=true');
    expect(() => validateEnvironment({ ...baseEnvironment(), FIXED_RULE_SEARCH_ENABLED: 'yes' })).toThrow('must be true or false');
  });

  it('keeps the online observer explicit and out of production', () => {
    expect(validateEnvironment({ ...baseEnvironment(), ONLINE_RULE_MODE: 'observe' }).ONLINE_RULE_MODE).toBe('observe');
    expect(() => validateEnvironment({ ...baseEnvironment(), ONLINE_RULE_MODE: 'enforce' })).toThrow('ONLINE_RULE_MODE');
    expect(() => validateEnvironment({ ...baseEnvironment(), NODE_ENV: 'production', ONLINE_RULE_MODE: 'observe' })).toThrow('cannot run in production');
  });

  it('keeps actions disabled by default and strictly scopes enabled pauses to one local Harness project', () => {
    expect(validateEnvironment(baseEnvironment()).ONLINE_RULE_ACTION_MODE).toBe('disabled');
    const scoped = { ...baseEnvironment(), UPSTREAM_MODE: 'harness', HARNESS_BASE_URL: 'http://harness:4100',
      ONLINE_RULE_MODE: 'observe', ONLINE_RULE_ACTION_MODE: 'controlled-harness-auto-pause',
      ONLINE_RULE_HARNESS_PROJECT_ID: '11111111-1111-4111-8111-111111111111' };
    expect(validateEnvironment(scoped).ONLINE_RULE_ACTION_MODE).toBe('controlled-harness-auto-pause');
    expect(() => validateEnvironment({ ...scoped, NODE_ENV: 'production' })).toThrow('cannot run in production');
    expect(() => validateEnvironment({ ...scoped, UPSTREAM_MODE: 'disabled' })).toThrow('UPSTREAM_MODE=harness');
    expect(() => validateEnvironment({ ...scoped, UPSTREAM_MODE: 'openai', UPSTREAM_WF08_REF: 'WF08-TEST-123' })).toThrow('UPSTREAM_MODE=harness');
    expect(() => validateEnvironment({ ...scoped, ONLINE_RULE_HARNESS_PROJECT_ID: '' })).toThrow('one explicit UUID');
    expect(() => validateEnvironment({ ...scoped, ONLINE_RULE_HARNESS_PROJECT_ID: 'all' })).toThrow('one explicit UUID');
    expect(() => validateEnvironment({ ...scoped, HARNESS_BASE_URL: 'http://example.com:4100' })).toThrow('local controlled HTTP Harness');
    expect(() => validateEnvironment({ ...scoped, HARNESS_BASE_URL: 'https://harness:4100' })).toThrow('local controlled HTTP Harness');
    expect(() => validateEnvironment({ ...baseEnvironment(), ONLINE_RULE_HARNESS_PROJECT_ID: scoped.ONLINE_RULE_HARNESS_PROJECT_ID })).toThrow('requires controlled Harness');
  });

  it('rejects openai mode without a WF-08 record reference and unknown modes', () => {
    expect(() => validateEnvironment({ ...baseEnvironment(), UPSTREAM_MODE: 'openai' })).toThrow(
      'UPSTREAM_WF08_REF is required',
    );
    expect(() => validateEnvironment({ ...baseEnvironment(), UPSTREAM_MODE: 'other' })).toThrow('UPSTREAM_MODE must be disabled, harness or openai');
    expect(validateEnvironment({ ...baseEnvironment(), UPSTREAM_MODE: 'openai', UPSTREAM_WF08_REF: 'WF08-LOCAL-FAKE' }).UPSTREAM_MODE).toBe('openai');
    expect(() => validateEnvironment({ ...baseEnvironment(), NODE_ENV: 'production', UPSTREAM_MODE: 'openai',
      UPSTREAM_WF08_REF: 'WF08-LOCAL-FAKE' })).toThrow('local or test WF-08 reference');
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
