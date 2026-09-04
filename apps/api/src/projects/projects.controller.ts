import { Body, Controller, Get, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { UserAuthGuard } from '../auth/user-auth.guard.js';
import {
  AddMemberDto,
  CreatePolicyDto,
  CreateProjectDto,
  CreateProjectTokenDto,
  UpsertUpstreamDto,
} from './projects.dto.js';
import { ProjectsService } from './projects.service.js';

@Controller('projects')
@UseGuards(UserAuthGuard)
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Post()
  create(@Req() request: Request, @Body() input: CreateProjectDto) {
    return this.projectsService.createProject(request.auth!, input, request.requestId);
  }

  @Get(':projectId')
  get(@Req() request: Request, @Param('projectId') projectId: string) {
    return this.projectsService.getProject(request.auth!, projectId, request.requestId);
  }

  @Post(':projectId/members')
  addMember(
    @Req() request: Request,
    @Param('projectId') projectId: string,
    @Body() input: AddMemberDto,
  ) {
    return this.projectsService.addMember(request.auth!, projectId, input, request.requestId);
  }

  @Post(':projectId/tokens')
  issueToken(
    @Req() request: Request,
    @Param('projectId') projectId: string,
    @Body() input: CreateProjectTokenDto,
  ) {
    return this.projectsService.issueProjectToken(request.auth!, projectId, input, request.requestId);
  }

  @Post(':projectId/tokens/:tokenId/revoke')
  revokeToken(
    @Req() request: Request,
    @Param('projectId') projectId: string,
    @Param('tokenId') tokenId: string,
  ) {
    return this.projectsService.revokeProjectToken(request.auth!, projectId, tokenId, request.requestId);
  }

  @Put(':projectId/upstream')
  upsertUpstream(
    @Req() request: Request,
    @Param('projectId') projectId: string,
    @Body() input: UpsertUpstreamDto,
  ) {
    return this.projectsService.upsertUpstream(request.auth!, projectId, input, request.requestId);
  }

  @Post(':projectId/policies')
  createPolicy(
    @Req() request: Request,
    @Param('projectId') projectId: string,
    @Body() input: CreatePolicyDto,
  ) {
    return this.projectsService.createPolicy(request.auth!, projectId, input, request.requestId);
  }
}
