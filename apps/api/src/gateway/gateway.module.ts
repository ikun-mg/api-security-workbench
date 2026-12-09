import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  CallTransitionEntity,
  AuditEventEntity,
  GatewayRequestEntity,
  IdempotencyRecordEntity,
  PolicyVersionEntity,
  UpstreamServiceEntity,
  UpstreamCredentialEntity,
} from '../access/access.entities.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { GatewayController } from './gateway.controller.js';
import { HarnessEchoController } from './harness-echo.controller.js';
import { GatewayService } from './gateway.service.js';
import { AutomationModule } from '../automation/automation.module.js';

@Module({
  imports: [
    ProjectsModule,
    AutomationModule,
    TypeOrmModule.forFeature([
      GatewayRequestEntity,
      IdempotencyRecordEntity,
      CallTransitionEntity,
      AuditEventEntity,
      PolicyVersionEntity,
      UpstreamServiceEntity,
      UpstreamCredentialEntity,
    ]),
  ],
  controllers: process.env.UPSTREAM_MODE === 'harness' ? [GatewayController, HarnessEchoController] : [GatewayController],
  providers: [GatewayService],
})
export class GatewayModule {}
