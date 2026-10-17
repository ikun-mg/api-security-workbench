import { BadRequestException, Body, Controller, Header, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { UserAuthGuard } from '../auth/user-auth.guard.js';
import { SystemAdminGuard } from '../auth/system-admin.guard.js';
import { FixedRuleSearchService } from './fixed-rule-search.service.js';

@Controller('experiments/fixed-rule-search')
@UseGuards(UserAuthGuard, SystemAdminGuard)
export class FixedRuleSearchController {
  constructor(private readonly service: FixedRuleSearchService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  @HttpCode(HttpStatus.OK)
  run(@Req() request: Request, @Body() body: unknown) {
    if (body !== undefined && (typeof body !== 'object' || body === null || Array.isArray(body) || Object.keys(body).length > 0)) {
      throw new BadRequestException('This operation does not accept parameters');
    }
    return this.service.run().then(result => ({ request_id: request.requestId, ...result }));
  }
}
