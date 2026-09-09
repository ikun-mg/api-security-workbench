import { Body, Controller, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { UserAuthGuard } from '../auth/user-auth.guard.js';
import { ManualDispositionDto } from './manual-disposition.dto.js';
import { ManualDispositionService } from './manual-disposition.service.js';

@Controller('projects/:projectId/automation-tasks')
@UseGuards(UserAuthGuard)
export class ManualDispositionController {
  constructor(private readonly service: ManualDispositionService) {}

  @Post(':taskId/disposition')
  dispose(
    @Req() request: Request,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() input: ManualDispositionDto,
  ) {
    return this.service.dispose(request.auth!, projectId, taskId, input, request.requestId);
  }
}
