import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ProjectTokenGuard } from './project-token.guard.js';

@Controller('project-token')
@UseGuards(ProjectTokenGuard)
export class ProjectTokenController {
  @Get('status')
  status(@Req() request: Request) {
    const context = request.projectAuth!;
    return {
      token_id: context.token.id,
      project_id: context.project.id,
      project_status: context.project.status,
      expires_at: context.token.expiresAt,
    };
  }
}
