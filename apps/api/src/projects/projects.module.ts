import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  AuditEventEntity,
  MembershipEntity,
  PolicyVersionEntity,
  ProjectApiBanEntity,
  ProjectEntity,
  ProjectTokenEntity,
  UpstreamCredentialEntity,
  UpstreamProbeEntity,
  UpstreamServiceEntity,
  UserEntity,
} from '../access/access.entities.js';
import { AuthModule } from '../auth/auth.module.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';
import { ProjectTokenAuthService } from './project-token-auth.service.js';
import { ProjectTokenController } from './project-token.controller.js';
import { ProjectTokenGuard } from './project-token.guard.js';
import { ProjectApiBansController } from './project-api-bans.controller.js';
import { ProjectApiBansService } from './project-api-bans.service.js';

@Module({
  imports: [
    AuthModule,
    TypeOrmModule.forFeature([
      UserEntity,
      ProjectEntity,
      MembershipEntity,
      ProjectTokenEntity,
      UpstreamServiceEntity,
      UpstreamCredentialEntity,
      UpstreamProbeEntity,
      PolicyVersionEntity,
      ProjectApiBanEntity,
      AuditEventEntity,
    ]),
  ],
  controllers: [ProjectsController, ProjectTokenController, ProjectApiBansController],
  providers: [ProjectsService, ProjectTokenAuthService, ProjectTokenGuard, ProjectApiBansService],
  exports: [ProjectsService, ProjectTokenAuthService, ProjectTokenGuard],
})
export class ProjectsModule {}
