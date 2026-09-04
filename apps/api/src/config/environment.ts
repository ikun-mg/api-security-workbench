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

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  if (role !== 'api' && role !== 'worker') {
    throw new Error('APP_ROLE must be api or worker');
  }
  if (databaseEnabled && !String(env.DATABASE_URL ?? '').startsWith('postgres')) {
    throw new Error('DATABASE_URL must be a PostgreSQL URL');
  }

  requiredSecret(env, 'JWT_SECRET');
  requiredSecret(env, 'TOKEN_PEPPER');
  const masterKey = requiredSecret(env, 'CREDENTIAL_MASTER_KEY', 44);
  const decodedKey = Buffer.from(masterKey, 'base64');
  if (decodedKey.length !== 32) {
    throw new Error('CREDENTIAL_MASTER_KEY must encode exactly 32 bytes');
  }

  return {
    ...env,
    NODE_ENV: nodeEnv,
    APP_ROLE: role,
    PORT: String(port),
    DATABASE_ENABLED: String(databaseEnabled),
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
  };
}
