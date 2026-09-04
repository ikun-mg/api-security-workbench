import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { UserAuthGuard } from '../auth/user-auth.guard.js';
import {
  AddMemberDto,
  CreatePolicyDto,
  CreateProjectDto,
  CreateProjectTokenDto,
  TransferOwnerDto,
  UpdateProjectStatusDto,
  UpdateProjectTokenStatusDto,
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

  @Get()
  list(@Req() request: Request) {
    return this.projectsService.listProjects(request.auth!, request.requestId);
  }

  @Get(':projectId')
  get(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.projectsService.getProject(request.auth!, projectId, request.requestId);
  }

  @Put(':projectId/status')
  updateStatus(
    @Req() request: Request,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() input: UpdateProjectStatusDto,
  ) {
    return this.projectsService.updateProjectStatus(request.auth!, projectId, input, request.requestId);
  }

  @Get(':projectId/members')
  listMembers(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.projectsService.listMembers(request.auth!, projectId);
  }

  @Post(':projectId/members')
  addMember(
    @Req() request: Request,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() input: AddMemberDto,
  ) {
    return this.projectsService.addMember(request.auth!, projectId, input, request.requestId);
  }

  @Delete(':projectId/members/:userId')
  removeMember(
    @Req() request: Request,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.projectsService.removeMember(request.auth!, projectId, userId, request.requestId);
  }

  @Post(':projectId/owner-transfer')
  transferOwner(
    @Req() request: Request,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() input: TransferOwnerDto,
  ) {
    return this.projectsService.transferOwner(request.auth!, projectId, input, request.requestId);
  }

  @Get(':projectId/audit-events')
  listAuditEvents(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.projectsService.listAuditEvents(request.auth!, projectId, request.requestId);
  }

  @Post(':projectId/tokens')
  issueToken(
    @Req() request: Request,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() input: CreateProjectTokenDto,
  ) {
    return this.projectsService.issueProjectToken(request.auth!, projectId, input, request.requestId);
  }

  @Get(':projectId/tokens')
  listTokens(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.projectsService.listProjectTokens(request.auth!, projectId);
  }

  @Put(':projectId/tokens/:tokenId/status')
  updateTokenStatus(
    @Req() request: Request,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('tokenId', ParseUUIDPipe) tokenId: string,
    @Body() input: UpdateProjectTokenStatusDto,
  ) {
    return this.projectsService.updateProjectTokenStatus(request.auth!, projectId, tokenId, input, request.requestId);
  }

  @Post(':projectId/tokens/:tokenId/rotate')
  rotateToken(
    @Req() request: Request,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('tokenId', ParseUUIDPipe) tokenId: string,
    @Body() input: CreateProjectTokenDto,
  ) {
    return this.projectsService.rotateProjectToken(request.auth!, projectId, tokenId, input, request.requestId);
  }

  @Post(':projectId/tokens/:tokenId/revoke')
  revokeToken(
    @Req() request: Request,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('tokenId', ParseUUIDPipe) tokenId: string,
  ) {
    return this.projectsService.revokeProjectToken(request.auth!, projectId, tokenId, request.requestId);
  }

  @Put(':projectId/upstream')
  upsertUpstream(
    @Req() request: Request,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() input: UpsertUpstreamDto,
  ) {
    return this.projectsService.upsertUpstream(request.auth!, projectId, input, request.requestId);
  }

  @Get(':projectId/upstream')
  getUpstream(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.projectsService.getUpstream(request.auth!, projectId);
  }

  @Post(':projectId/upstream/probes')
  probeUpstream(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.projectsService.probeUpstream(request.auth!, projectId, request.requestId);
  }

  @Get(':projectId/upstream/probes')
  listUpstreamProbes(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.projectsService.listUpstreamProbes(request.auth!, projectId);
  }

  @Post(':projectId/policies')
  createPolicy(
    @Req() request: Request,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() input: CreatePolicyDto,
  ) {
    return this.projectsService.createPolicy(request.auth!, projectId, input, request.requestId);
  }

  @Get(':projectId/policies')
  listPolicies(@Req() request: Request, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.projectsService.listPolicies(request.auth!, projectId);
  }
}
