import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { getEnvironment } from '../config/environment.js';
import { ACCESS_ENTITIES } from '../access/access.entities.js';

const environment = getEnvironment();

@Module({
  imports: environment.databaseEnabled
    ? [
        TypeOrmModule.forRoot({
          type: 'postgres',
          url: environment.databaseUrl,
          ssl: environment.databaseSsl ? { rejectUnauthorized: true } : false,
          autoLoadEntities: true,
          entities: ACCESS_ENTITIES,
          synchronize: false,
          logging: false,
          extra: { connectionTimeoutMillis: 2_000, query_timeout: 2_000, statement_timeout: 2_000, keepAlive: true },
        }),
      ]
    : [],
  exports: environment.databaseEnabled ? [TypeOrmModule] : [],
})
export class DatabaseModule {}
