import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { ProjectTokenAuthService } from './project-token-auth.service.js';

@Injectable()
export class ProjectTokenGuard implements CanActivate {
  constructor(private readonly tokenAuth: ProjectTokenAuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const authorization = request.header('authorization') ?? '';
    const match = authorization.match(/^Bearer (prj_[A-Za-z0-9_-]{43})$/);
    if (!match) throw new UnauthorizedException('Project token required');
    request.projectAuth = await this.tokenAuth.authenticate(match[1]);
    return true;
  }
}
