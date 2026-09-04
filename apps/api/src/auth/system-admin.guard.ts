import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';

@Injectable()
export class SystemAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (request.auth?.user.systemRole !== 'SYSTEM_ADMIN') {
      throw new ForbiddenException('Operation is not permitted');
    }
    return true;
  }
}
