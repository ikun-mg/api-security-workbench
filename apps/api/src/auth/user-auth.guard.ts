import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';

@Injectable()
export class UserAuthGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const authorization = request.header('authorization') ?? '';
    const match = authorization.match(/^Bearer (usr_[A-Za-z0-9_-]{43})$/);
    if (!match) throw new UnauthorizedException('Authentication required');
    request.auth = await this.authService.authenticate(match[1]);
    if (
      request.auth.user.systemRole === 'SYSTEM_ADMIN' &&
      !request.auth.user.mfaConfirmedAt &&
      !isMfaBootstrapRoute(request.path)
    ) {
      throw new ForbiddenException({
        code: 'MFA_ENROLLMENT_REQUIRED',
        message: 'Administrator MFA enrollment is required',
      });
    }
    return true;
  }
}

function isMfaBootstrapRoute(path: string): boolean {
  return ['/auth/me', '/auth/logout', '/auth/mfa/enroll', '/auth/mfa/confirm']
    .some((suffix) => path.endsWith(suffix));
}
