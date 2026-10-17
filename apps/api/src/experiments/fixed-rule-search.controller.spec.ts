import { describe, expect, it, vi } from 'vitest';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { AuthService } from '../auth/auth.service.js';
import { SystemAdminGuard } from '../auth/system-admin.guard.js';
import { UserAuthGuard } from '../auth/user-auth.guard.js';
import { FixedRuleSearchController } from './fixed-rule-search.controller.js';

function context(request: Record<string, unknown>) {
  return { switchToHttp: () => ({ getRequest: () => request }) } as never;
}

describe('FixedRuleSearchController boundary', () => {
  it('requires both authenticated-session and system-admin guards', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, FixedRuleSearchController)).toEqual([UserAuthGuard, SystemAdminGuard]);
  });

  it('returns the actual aggregate with the ingress request id and rejects parameters', async () => {
    const aggregate = { run_id: 'real-run' };
    const service = { run: vi.fn().mockResolvedValue(aggregate) };
    const controller = new FixedRuleSearchController(service as never);
    const result = await controller.run({ requestId: 'req-real-1' } as never, undefined);
    expect(result).toEqual({ request_id: 'req-real-1', ...aggregate });
    expect(service.run).toHaveBeenCalledOnce();
    expect(() => controller.run({ requestId: 'req-real-2' } as never, { candidate: 'custom' })).toThrow('This operation does not accept parameters');
    expect(() => controller.run({ requestId: 'req-real-3' } as never, [])).toThrow('This operation does not accept parameters');
    expect(service.run).toHaveBeenCalledOnce();
  });

  it('enforces session, administrator role and confirmed MFA in the actual route guards', async () => {
    const auth = { authenticate: vi.fn() };
    const userGuard = new UserAuthGuard(auth as unknown as AuthService);
    const adminGuard = new SystemAdminGuard();
    const noSession = { header: () => '', path: '/api/v1/experiments/fixed-rule-search' };
    await expect(userGuard.canActivate(context(noSession))).rejects.toBeInstanceOf(UnauthorizedException);

    auth.authenticate.mockResolvedValueOnce({ user: { systemRole: 'SYSTEM_ADMIN', mfaConfirmedAt: null } });
    const unconfirmed = { header: () => `Bearer usr_${'x'.repeat(43)}`, path: '/api/v1/experiments/fixed-rule-search' };
    await expect(userGuard.canActivate(context(unconfirmed))).rejects.toMatchObject({ response: { code: 'MFA_ENROLLMENT_REQUIRED' } });

    const nonAdmin = { user: { systemRole: 'NONE', mfaConfirmedAt: new Date() } };
    expect(() => adminGuard.canActivate(context({ auth: nonAdmin }))).toThrow(ForbiddenException);
    expect(adminGuard.canActivate(context({ auth: { user: { systemRole: 'SYSTEM_ADMIN', mfaConfirmedAt: new Date() } } }))).toBe(true);
  });
});
