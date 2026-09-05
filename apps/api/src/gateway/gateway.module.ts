import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  CallTransitionEntity,
  AuditEventEntity,
  GatewayRequestEntity,
  IdempotencyRecordEntity,
  PolicyVersionEntity,
  UpstreamServiceEntity,
} from '../access/access.entities.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { GatewayController } from './gateway.controller.js';
import { GatewayService } from './gateway.service.js';

@Module({
  imports: [
    ProjectsModule,
    TypeOrmModule.forFeature([
      GatewayRequestEntity,
      IdempotencyRecordEntity,
      CallTransitionEntity,
      AuditEventEntity,
      PolicyVersionEntity,
      UpstreamServiceEntity,
    ]),
  ],
  controllers: [GatewayController],
  providers: [GatewayService],
})
export class GatewayModule {}
