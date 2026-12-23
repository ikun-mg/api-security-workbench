import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { UserAuthGuard } from '../auth/user-auth.guard.js';
import { ArmHarnessScenarioDto } from './flow.dto.js';
import { FlowService } from './flow.service.js';

@Controller('projects/:projectId')
@UseGuards(UserAuthGuard)
export class FlowController {
  constructor(private readonly flow: FlowService) {}

  @Get('observability/flow')
  @Header('Cache-Control', 'no-store')
  overview(@Req() req: Request, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.flow.overview(req.auth!, projectId, req.requestId);
  }

  @Get('observability/upstream-receipts')
  @Header('Cache-Control', 'no-store')
  receipts(@Req() req: Request, @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query('client_request_id') clientRequestId?: string) {
    return this.flow.receipts(req.auth!, projectId, clientRequestId, req.requestId);
  }

  @Post('harness-scenarios')
  arm(@Req() req: Request, @Param('projectId', ParseUUIDPipe) projectId: string, @Body() input: ArmHarnessScenarioDto) {
    return this.flow.armScenario(req.auth!, projectId, input.scenario, req.requestId);
  }
}
