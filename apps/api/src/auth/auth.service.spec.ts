import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource, Repository } from 'typeorm';
import {
  MembershipEntity,
  UserEntity,
  UserSessionEntity,
} from '../access/access.entities.js';
import type { AuthContext } from './auth.context.js';
import { AuthService } from './auth.service.js';

describe('AuthService MFA enrollment', () => {
  const originalMasterKey = process.env.CREDENTIAL_MASTER_KEY;
  const originalReauthWindow = process.env.REAUTH_WINDOW_SECONDS;
  let updateUser: ReturnType<typeof vi.fn>;
  let service: AuthService;

  beforeEach(() => {
    process.env.CREDENTIAL_MASTER_KEY = Buffer.alloc(32, 11).toString('base64');
    process.env.REAUTH_WINDOW_SECONDS = '300';
    updateUser = vi.fn(async () => ({ affected: 1 }));
    service = new AuthService(
      { update: updateUser } as unknown as Repository<UserEntity>,
      {} as Repository<UserSessionEntity>,
      {} as Repository<MembershipEntity>,
      {} as DataSource,
    );
  });

  afterEach(() => {
    if (originalMasterKey === undefined) delete process.env.CREDENTIAL_MASTER_KEY;
    else process.env.CREDENTIAL_MASTER_KEY = originalMasterKey;
    if (originalReauthWindow === undefined) delete process.env.REAUTH_WINDOW_SECONDS;
    else process.env.REAUTH_WINDOW_SECONDS = originalReauthWindow;
  });

  it('allows first-time enrollment without prior MFA reauthentication', async () => {
    const context = makeContext(null, null);

    const result = await service.enrollMfa(context);

    expect(result.secret).toBeTruthy();
    expect(result.otpauth_uri).toContain('otpauth://totp/');
    expect(context.user.mfaCiphertext).not.toContain(result.secret);
    expect(updateUser).toHaveBeenCalledOnce();
  });

  it('rejects replacement of confirmed MFA without changing the active secret', async () => {
    const context = makeContext(new Date(), null);
    context.user.mfaCiphertext = 'existing-ciphertext';

    await expect(service.enrollMfa(context)).rejects.toThrow('MFA is already enabled');
    expect(context.user.mfaCiphertext).toBe('existing-ciphertext');
    expect(context.user.mfaConfirmedAt).not.toBeNull();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('does not open a single-factor window even after recent reauthentication', async () => {
    const context = makeContext(new Date(), new Date());
    context.user.mfaCiphertext = 'existing-ciphertext';

    await expect(service.enrollMfa(context)).rejects.toThrow('MFA is already enabled');
    expect(context.user.mfaCiphertext).toBe('existing-ciphertext');
    expect(context.user.mfaConfirmedAt).not.toBeNull();
    expect(updateUser).not.toHaveBeenCalled();
  });
});

function makeContext(mfaConfirmedAt: Date | null, reauthenticatedAt: Date | null): AuthContext {
  return {
    user: {
      id: '00000000-0000-4000-8000-000000000001',
      email: 'mfa-test@example.test',
      mfaCiphertext: null,
      mfaNonce: null,
      mfaAuthTag: null,
      mfaConfirmedAt,
      mfaLastStep: null,
    } as UserEntity,
    session: {
      id: '00000000-0000-4000-8000-000000000002',
      reauthenticatedAt,
    } as UserSessionEntity,
  };
}
