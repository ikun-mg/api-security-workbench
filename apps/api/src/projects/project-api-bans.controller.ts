import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { UserAuthGuard } from '../auth/user-auth.guard.js';
import { CreateProjectApiBanDto } from './project-api-bans.dto.js';
import { ProjectApiBansService } from './project-api-bans.service.js';

@Controller('projects/:projectId/api-bans')
@UseGuards(UserAuthGuard)
export class ProjectApiBansController {
  constructor(private readonly bans: ProjectApiBansService) {}

  @Post()
  create(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() input: CreateProjectApiBanDto) {
    return this.bans.create(request.auth!, projectId, input, request.requestId);
  }

  @Get()
  list(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.bans.list(request.auth!, projectId);
  }

  @Post(':banId/revoke')
  revoke(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('banId', ParseUUIDPipe) banId: string) {
    return this.bans.revoke(request.auth!, projectId, banId, request.requestId);
  }
}
