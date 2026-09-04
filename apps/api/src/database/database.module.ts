import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { getEnvironment } from '../config/environment.js';

const environment = getEnvironment();

@Module({
  imports: environment.databaseEnabled
    ? [
        TypeOrmModule.forRoot({
          type: 'postgres',
          url: environment.databaseUrl,
          ssl: environment.databaseSsl ? { rejectUnauthorized: true } : false,
          autoLoadEntities: true,
          synchronize: false,
          logging: false,
        }),
      ]
    : [],
  exports: environment.databaseEnabled ? [TypeOrmModule] : [],
})
export class DatabaseModule {}
