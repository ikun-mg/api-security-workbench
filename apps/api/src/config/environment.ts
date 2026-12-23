export type AppRole = 'api' | 'worker';

export interface Environment {
  nodeEnv: string;
  role: AppRole;
  port: number;
  host: string;
  instanceId: string;
  corsOrigins: string[];
  databaseEnabled: boolean;
  databaseUrl?: string;
  databaseSsl: boolean;
  tokenPepper: string;
  credentialMasterKey: string;
  bootstrapEnabled: boolean;
  bootstrapToken?: string;
  userSessionTtlMinutes: number;
  reauthWindowSeconds: number;
  loginFailureLimit: number;
  loginFailureWindowSeconds: number;
  loginBlockSeconds: number;
  upstreamMode: 'disabled' | 'harness' | 'openai';
  harnessBaseUrl?: string;
  /** Test Harness only: lets the workbench read receipts and arm one-shot faults. */
  harnessControlToken?: string;
  upstreamWf08Ref?: string;
  onlineRuleMode: 'disabled' | 'observe';
  onlineRuleActionMode: 'disabled' | 'controlled-harness-auto-pause';
  onlineRuleHarnessProjectId?: string;
  fixedRuleSearchEnabled: boolean;
  allowInsecureLocalDefaults: boolean;
}

function requiredSecret(
  env: Record<string, unknown>,
  key: string,
  minLength = 32,
): string {
  const value = String(env[key] ?? '');
  if (value.length < minLength) {
    throw new Error(`${key} must contain at least ${minLength} characters`);
  }
  return value;
}

export function validateEnvironment(
  env: Record<string, unknown>,
): Record<string, unknown> {
  const nodeEnv = String(env.NODE_ENV ?? 'development');
  const port = Number(env.PORT ?? 3000);
  const role = String(env.APP_ROLE ?? 'api');
  const databaseEnabled = String(env.DATABASE_ENABLED ?? 'true') !== 'false';
  const bootstrapEnabled = String(env.BOOTSTRAP_ENABLED ?? 'false') === 'true';
  const sessionTtl = Number(env.USER_SESSION_TTL_MINUTES ?? 480);
  const reauthWindow = Number(env.REAUTH_WINDOW_SECONDS ?? 300);
  const loginFailureLimit = Number(env.LOGIN_FAILURE_LIMIT ?? 5);
  const loginFailureWindowSeconds = Number(env.LOGIN_FAILURE_WINDOW_SECONDS ?? 300);
  const loginBlockSeconds = Number(env.LOGIN_BLOCK_SECONDS ?? 300);
  const upstreamMode = String(env.UPSTREAM_MODE ?? 'disabled');
  const onlineRuleMode = String(env.ONLINE_RULE_MODE ?? 'disabled');
  const onlineRuleActionMode = String(env.ONLINE_RULE_ACTION_MODE ?? 'disabled');
  const onlineRuleHarnessProjectId = String(env.ONLINE_RULE_HARNESS_PROJECT_ID ?? '');
  const fixedRuleSearchSetting = String(env.FIXED_RULE_SEARCH_ENABLED ?? 'false');
  if (!['true', 'false'].includes(fixedRuleSearchSetting)) {
    throw new Error('FIXED_RULE_SEARCH_ENABLED must be true or false');
  }
  const fixedRuleSearchEnabled = fixedRuleSearchSetting === 'true';
  const allowInsecureLocalDefaults = String(env.ALLOW_INSECURE_LOCAL_DEFAULTS ?? 'false') === 'true';

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  if (role !== 'api' && role !== 'worker') {
    throw new Error('APP_ROLE must be api or worker');
  }
  if (databaseEnabled && !String(env.DATABASE_URL ?? '').startsWith('postgres')) {
    throw new Error('DATABASE_URL must be a PostgreSQL URL');
  }
  if (!Number.isInteger(sessionTtl) || sessionTtl < 5 || sessionTtl > 1440) {
    throw new Error('USER_SESSION_TTL_MINUTES must be between 5 and 1440');
  }
  if (!Number.isInteger(reauthWindow) || reauthWindow < 60 || reauthWindow > 900) {
    throw new Error('REAUTH_WINDOW_SECONDS must be between 60 and 900');
  }
  if (!Number.isInteger(loginFailureLimit) || loginFailureLimit < 3 || loginFailureLimit > 20) {
    throw new Error('LOGIN_FAILURE_LIMIT must be between 3 and 20');
  }
  if (!Number.isInteger(loginFailureWindowSeconds) || loginFailureWindowSeconds < 30 || loginFailureWindowSeconds > 3600) {
    throw new Error('LOGIN_FAILURE_WINDOW_SECONDS must be between 30 and 3600');
  }
  if (!Number.isInteger(loginBlockSeconds) || loginBlockSeconds < 30 || loginBlockSeconds > 3600) {
    throw new Error('LOGIN_BLOCK_SECONDS must be between 30 and 3600');
  }
  if (!['disabled', 'harness', 'openai'].includes(upstreamMode)) {
    throw new Error('UPSTREAM_MODE must be disabled, harness or openai');
  }
  if (!['disabled', 'observe'].includes(onlineRuleMode)) {
    throw new Error('ONLINE_RULE_MODE must be disabled or observe');
  }
  if (fixedRuleSearchEnabled && (!databaseEnabled || role !== 'api' || upstreamMode !== 'harness')) {
    throw new Error('FIXED_RULE_SEARCH_ENABLED requires APP_ROLE=api, DATABASE_ENABLED=true and UPSTREAM_MODE=harness');
  }
  if (nodeEnv === 'production' && onlineRuleMode === 'observe') {
    throw new Error('ONLINE_RULE_MODE observe is a development candidate and cannot run in production');
  }
  if (!['disabled', 'controlled-harness-auto-pause'].includes(onlineRuleActionMode)) {
    throw new Error('ONLINE_RULE_ACTION_MODE is invalid');
  }
  if (onlineRuleActionMode === 'controlled-harness-auto-pause') {
    if (nodeEnv === 'production' || onlineRuleMode !== 'observe' || upstreamMode !== 'harness') {
      throw new Error('Harness automatic pause requires non-production observe mode and UPSTREAM_MODE=harness');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(onlineRuleHarnessProjectId)) {
      throw new Error('ONLINE_RULE_HARNESS_PROJECT_ID must be one explicit UUID');
    }
    const url = new URL(String(env.HARNESS_BASE_URL ?? ''));
    if (url.protocol !== 'http:' || !['harness', 'localhost', '127.0.0.1', '::1'].includes(url.hostname) || url.username || url.password) {
      throw new Error('Harness automatic pause requires a local controlled HTTP Harness host');
    }
  } else if (onlineRuleHarnessProjectId) {
    throw new Error('ONLINE_RULE_HARNESS_PROJECT_ID requires controlled Harness automatic pause mode');
  }
  if (upstreamMode === 'harness') {
    const harnessUrl = new URL(String(env.HARNESS_BASE_URL ?? ''));
    if (!['http:', 'https:'].includes(harnessUrl.protocol) || harnessUrl.username || harnessUrl.password) {
      throw new Error('HARNESS_BASE_URL must be an HTTP(S) URL without credentials');
    }
  }
  // This is an operational anti-misconfiguration latch, not proof of human approval.
  if (upstreamMode === 'openai' && !/^WF08-[A-Za-z0-9._:-]{3,96}$/.test(String(env.UPSTREAM_WF08_REF ?? ''))) {
    throw new Error('UPSTREAM_WF08_REF is required for openai mode');
  }
  if (nodeEnv === 'production' && upstreamMode === 'openai' && /LOCAL|FAKE|TEST|DEMO/i.test(String(env.UPSTREAM_WF08_REF))) {
    throw new Error('A local or test WF-08 reference cannot enable production openai mode');
  }

  const knownLocalDefaults = [
    'gateway-local-only',
    'local-compose-jwt-secret-at-least-32-chars',
    'local-compose-token-pepper-at-least-32',
    'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=',
  ];
  if (nodeEnv === 'production' && !allowInsecureLocalDefaults && knownLocalDefaults.some((value) => Object.values(env).some((entry) => String(entry).includes(value)))) {
    throw new Error('Known local defaults require ALLOW_INSECURE_LOCAL_DEFAULTS=true and must not be used for external deployment');
  }

  requiredSecret(env, 'JWT_SECRET');
  requiredSecret(env, 'TOKEN_PEPPER');
  const masterKey = requiredSecret(env, 'CREDENTIAL_MASTER_KEY', 44);
  const decodedKey = Buffer.from(masterKey, 'base64');
  if (decodedKey.length !== 32) {
    throw new Error('CREDENTIAL_MASTER_KEY must encode exactly 32 bytes');
  }
  if (bootstrapEnabled) requiredSecret(env, 'BOOTSTRAP_TOKEN');

  return {
    ...env,
    NODE_ENV: nodeEnv,
    APP_ROLE: role,
    PORT: String(port),
    DATABASE_ENABLED: String(databaseEnabled),
    BOOTSTRAP_ENABLED: String(bootstrapEnabled),
    USER_SESSION_TTL_MINUTES: String(sessionTtl),
    REAUTH_WINDOW_SECONDS: String(reauthWindow),
    LOGIN_FAILURE_LIMIT: String(loginFailureLimit),
    LOGIN_FAILURE_WINDOW_SECONDS: String(loginFailureWindowSeconds),
    LOGIN_BLOCK_SECONDS: String(loginBlockSeconds),
    UPSTREAM_MODE: upstreamMode,
    ONLINE_RULE_MODE: onlineRuleMode,
    ONLINE_RULE_ACTION_MODE: onlineRuleActionMode,
    ONLINE_RULE_HARNESS_PROJECT_ID: onlineRuleHarnessProjectId || undefined,
    FIXED_RULE_SEARCH_ENABLED: String(fixedRuleSearchEnabled),
    ALLOW_INSECURE_LOCAL_DEFAULTS: String(allowInsecureLocalDefaults),
  };
}

export function getEnvironment(): Environment {
  return {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    role: (process.env.APP_ROLE ?? 'api') as AppRole,
    port: Number(process.env.PORT ?? 3000),
    host: process.env.HOST ?? '127.0.0.1',
    instanceId: process.env.APP_INSTANCE_ID ?? 'local-api-1',
    corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    databaseEnabled: process.env.DATABASE_ENABLED !== 'false',
    databaseUrl: process.env.DATABASE_URL,
    databaseSsl: process.env.DATABASE_SSL === 'true',
    tokenPepper: process.env.TOKEN_PEPPER ?? '',
    credentialMasterKey: process.env.CREDENTIAL_MASTER_KEY ?? '',
    bootstrapEnabled: process.env.BOOTSTRAP_ENABLED === 'true',
    bootstrapToken: process.env.BOOTSTRAP_TOKEN,
    userSessionTtlMinutes: Number(process.env.USER_SESSION_TTL_MINUTES ?? 480),
    reauthWindowSeconds: Number(process.env.REAUTH_WINDOW_SECONDS ?? 300),
    loginFailureLimit: Number(process.env.LOGIN_FAILURE_LIMIT ?? 5),
    loginFailureWindowSeconds: Number(process.env.LOGIN_FAILURE_WINDOW_SECONDS ?? 300),
    loginBlockSeconds: Number(process.env.LOGIN_BLOCK_SECONDS ?? 300),
    upstreamMode: (process.env.UPSTREAM_MODE ?? 'disabled') as 'disabled' | 'harness' | 'openai',
    harnessBaseUrl: process.env.HARNESS_BASE_URL,
    harnessControlToken: process.env.HARNESS_CONTROL_TOKEN || undefined,
    upstreamWf08Ref: process.env.UPSTREAM_WF08_REF,
    onlineRuleMode: (process.env.ONLINE_RULE_MODE ?? 'disabled') as 'disabled' | 'observe',
    onlineRuleActionMode: (process.env.ONLINE_RULE_ACTION_MODE ?? 'disabled') as 'disabled' | 'controlled-harness-auto-pause',
    onlineRuleHarnessProjectId: process.env.ONLINE_RULE_HARNESS_PROJECT_ID,
    fixedRuleSearchEnabled: process.env.FIXED_RULE_SEARCH_ENABLED === 'true',
    allowInsecureLocalDefaults: process.env.ALLOW_INSECURE_LOCAL_DEFAULTS === 'true',
  };
}
