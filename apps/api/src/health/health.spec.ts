import { afterEach, describe, expect, it, vi } from 'vitest';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

describe('HealthController', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('reports the process as live without claiming database readiness', async () => {
    const controller = new HealthController(new HealthService());

    expect(controller.live()).toMatchObject({
      status: 'ok',
      role: 'api',
    });
    await expect(controller.ready()).rejects.toMatchObject({ status: 503 });
  });

  it('maps an initialized database query failure to readiness 503', async () => {
    vi.stubEnv('DATABASE_ENABLED', 'true');
    const dataSource = { isInitialized: true, query: async () => { throw new Error('database unavailable'); } };
    const controller = new HealthController(new HealthService(dataSource as never));
    await expect(controller.ready()).rejects.toMatchObject({
      status: 503,
      response: expect.objectContaining({
        code: 'AUTHORITY_UNAVAILABLE',
        message: 'Authority dependency is unavailable',
      }),
    });
  });
});
