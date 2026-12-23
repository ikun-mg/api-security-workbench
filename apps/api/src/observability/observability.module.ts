import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  AuditEventEntity, AutomationAttemptEntity, AutomationTaskEntity, CallTransitionEntity,
  ChannelStateEntity, GatewayRequestEntity, MembershipEntity, NodeHeartbeatEntity, ProjectEntity,
  ManualDispositionEntity,
} from '../access/access.entities.js';
import { AuthModule } from '../auth/auth.module.js';
import { FlowController } from './flow.controller.js';
import { FlowService } from './flow.service.js';
import { NodeHeartbeatService } from './node-heartbeat.service.js';
import { ObservabilityController } from './observability.controller.js';
import { ObservabilityService } from './observability.service.js';

@Module({
  imports: [AuthModule, TypeOrmModule.forFeature([
    ProjectEntity, MembershipEntity, GatewayRequestEntity, CallTransitionEntity,
    AutomationTaskEntity, AutomationAttemptEntity, ChannelStateEntity,
    AuditEventEntity, NodeHeartbeatEntity, ManualDispositionEntity,
  ])],
  controllers: [ObservabilityController, FlowController],
  providers: [ObservabilityService, FlowService, NodeHeartbeatService],
  exports: [ObservabilityService],
})
export class ObservabilityModule {}
