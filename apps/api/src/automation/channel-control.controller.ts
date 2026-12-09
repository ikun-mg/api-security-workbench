import { Body, Controller, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { UserAuthGuard } from '../auth/user-auth.guard.js';
import { ChannelControlService } from './channel-control.service.js';
import { ResumeChannelDto } from './channel-control.dto.js';

@Controller('projects/:projectId/channel')
@UseGuards(UserAuthGuard)
export class ChannelControlController {
  constructor(private readonly service: ChannelControlService) {}

  @Post('resume')
  resume(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() input: ResumeChannelDto) {
    return this.service.resume(request.auth!, projectId, input, request.requestId);
  }

  @Post('resume-openai-hold')
  resumeOpenAiHold(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() input: ResumeChannelDto) {
    return this.service.resume(request.auth!, projectId, input, request.requestId, 'openai-hold');
  }
}
