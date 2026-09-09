import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  AutomationActionEntity, AutomationAttemptEntity, AutomationTaskEntity,
  AuditEventEntity, CallTransitionEntity, ChannelStateEntity, GatewayRequestEntity,
  ManualDispositionEntity, MembershipEntity, ProjectEntity,
} from '../access/access.entities.js';
import { AuthModule } from '../auth/auth.module.js';
import { AutomationService } from './automation.service.js';
import { ManualDispositionController } from './manual-disposition.controller.js';
import { ManualDispositionService } from './manual-disposition.service.js';

@Module({
  imports: [AuthModule, TypeOrmModule.forFeature([
    AutomationTaskEntity, AutomationAttemptEntity, AutomationActionEntity,
    ChannelStateEntity, GatewayRequestEntity, CallTransitionEntity, ManualDispositionEntity,
    ProjectEntity, MembershipEntity, AuditEventEntity,
  ])],
  controllers: [ManualDispositionController],
  providers: [AutomationService, ManualDispositionService],
  exports: [AutomationService],
})
export class AutomationModule {}
