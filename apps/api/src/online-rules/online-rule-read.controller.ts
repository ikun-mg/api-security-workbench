import { BadRequestException, Controller, Get, Header, Param, ParseUUIDPipe, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { UserAuthGuard } from '../auth/user-auth.guard.js';
import { OnlineRuleReadService } from './online-rule-read.service.js';

@Controller('projects/:projectId/online-rule-windows')
@UseGuards(UserAuthGuard)
export class OnlineRuleReadController {
  constructor(private readonly service: OnlineRuleReadService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Req() req: Request, @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query('limit') rawLimit?: string) {
    const limit = rawLimit === undefined ? 20 : typeof rawLimit === 'string' && /^(?:[1-9]|1[0-9]|20)$/.test(rawLimit)
      ? Number(rawLimit) : NaN;
    if (!Number.isInteger(limit)) throw new BadRequestException('limit must be between 1 and 20');
    return this.service.list(req.auth!, projectId, limit, req.requestId);
  }
}
