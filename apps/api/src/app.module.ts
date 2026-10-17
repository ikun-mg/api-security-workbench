import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from './config/environment.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { AuthModule } from './auth/auth.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { GatewayModule } from './gateway/gateway.module.js';
import { AutomationModule } from './automation/automation.module.js';
import { ObservabilityModule } from './observability/observability.module.js';
import { OnlineRulesModule } from './online-rules/online-rules.module.js';
import { ExperimentsModule } from './experiments/experiments.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
    }),
    DatabaseModule,
    HealthModule,
    AuthModule,
    ProjectsModule,
    GatewayModule,
    AutomationModule,
    ObservabilityModule,
    OnlineRulesModule,
    ExperimentsModule,
  ],
})
export class AppModule {}
