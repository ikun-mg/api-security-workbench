import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from 'typeorm';
import { ProjectEntity, ProjectTokenEntity } from '../access/access.entities.js';
import { ProjectTokenAuthService } from './project-token-auth.service.js';

describe('ProjectTokenAuthService authority failure', () => {
  const originalTokenPepper = process.env.TOKEN_PEPPER;

  beforeEach(() => { process.env.TOKEN_PEPPER = 'test-pepper-at-least-thirty-two-characters'; });
  afterEach(() => {
    if (originalTokenPepper === undefined) delete process.env.TOKEN_PEPPER;
    else process.env.TOKEN_PEPPER = originalTokenPepper;
  });

  it('keeps invalid tokens indistinguishable', async () => {
    const service = new ProjectTokenAuthService(
      { findOneBy: vi.fn().mockResolvedValue(null) } as unknown as Repository<ProjectTokenEntity>,
      {} as Repository<ProjectEntity>,
    );
    await expect(service.authenticate(`prj_${'a'.repeat(43)}`)).rejects.toMatchObject({ status: 401 });
  });

  it('maps database failure to fail-closed authority unavailable', async () => {
    const service = new ProjectTokenAuthService(
      { findOneBy: vi.fn().mockRejectedValue(new Error('database offline')) } as unknown as Repository<ProjectTokenEntity>,
      {} as Repository<ProjectEntity>,
    );
    await expect(service.authenticate(`prj_${'b'.repeat(43)}`)).rejects.toMatchObject({
      status: 503,
      response: { code: 'AUTHORITY_UNAVAILABLE' },
    });
  });
});
