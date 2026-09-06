import { BadRequestException, Controller, DefaultValuePipe, Get, Param, ParseIntPipe, ParseUUIDPipe, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { UserAuthGuard } from '../auth/user-auth.guard.js';
import { ObservabilityService } from './observability.service.js';

@Controller('projects/:projectId')
@UseGuards(UserAuthGuard)
export class ObservabilityController {
  constructor(private readonly service: ObservabilityService) {}

  @Get('observability/overview')
  overview(@Req() req: Request, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.service.overview(req.auth!, projectId, req.requestId);
  }

  @Get('calls')
  calls(@Req() req: Request, @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number) {
    return this.service.calls(req.auth!, projectId, bounded(limit), req.requestId);
  }

  @Get('calls/:requestId')
  call(@Req() req: Request, @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string) {
    return this.service.callDetail(req.auth!, projectId, requestId, req.requestId);
  }

  @Get('automation-tasks')
  tasks(@Req() req: Request, @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number) {
    return this.service.tasks(req.auth!, projectId, bounded(limit), req.requestId);
  }

  @Get('nodes')
  nodes(@Req() req: Request, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.service.nodes(req.auth!, projectId, req.requestId);
  }

  @Get('evidence/export')
  async export(@Req() req: Request, @Res({ passthrough: true }) response: Response,
    @Param('projectId', ParseUUIDPipe) projectId: string, @Query('format') format = 'json') {
    const result = await this.service.export(req.auth!, projectId, format, req.requestId);
    response.setHeader('content-type', result.contentType);
    response.setHeader('content-disposition', `attachment; filename="evidence-${projectId}.${result.extension}"`);
    response.setHeader('x-content-sha256', result.digest);
    response.setHeader('cache-control', 'no-store');
    return result.body;
  }
}

function bounded(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 100) throw new BadRequestException('limit must be between 1 and 100');
  return value;
}
