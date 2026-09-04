import { describe, expect, it } from 'vitest';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

describe('HealthController', () => {
  it('reports the process as live without claiming database readiness', async () => {
    const controller = new HealthController(new HealthService());

    expect(controller.live()).toMatchObject({
      status: 'ok',
      role: 'api',
    });
    await expect(controller.ready()).rejects.toMatchObject({ status: 503 });
  });
});
