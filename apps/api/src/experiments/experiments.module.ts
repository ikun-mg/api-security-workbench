import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { FixedRuleSearchController } from './fixed-rule-search.controller.js';
import { FixedRuleSearchService } from './fixed-rule-search.service.js';

@Module({ imports: [AuthModule], controllers: [FixedRuleSearchController], providers: [FixedRuleSearchService] })
export class ExperimentsModule {}
