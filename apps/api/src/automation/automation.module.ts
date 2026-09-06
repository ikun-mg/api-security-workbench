import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  AutomationActionEntity, AutomationAttemptEntity, AutomationTaskEntity,
  CallTransitionEntity, ChannelStateEntity, GatewayRequestEntity,
} from '../access/access.entities.js';
import { AutomationService } from './automation.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([
    AutomationTaskEntity, AutomationAttemptEntity, AutomationActionEntity,
    ChannelStateEntity, GatewayRequestEntity, CallTransitionEntity,
  ])],
  providers: [AutomationService],
  exports: [AutomationService],
})
export class AutomationModule {}
