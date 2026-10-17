import { Module } from '@nestjs/common';
import { OnlineRuleWorker } from './online-rule-worker.js';
import { ObservabilityModule } from '../observability/observability.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { OnlineRuleReadController } from './online-rule-read.controller.js';
import { OnlineRuleReadService } from './online-rule-read.service.js';

@Module({
  imports: [AuthModule, ObservabilityModule],
  controllers: [OnlineRuleReadController],
  providers: [OnlineRuleWorker, OnlineRuleReadService],
  exports: [OnlineRuleWorker],
})
export class OnlineRulesModule {}
