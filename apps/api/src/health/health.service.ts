import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { getEnvironment } from '../config/environment.js';

@Injectable()
export class HealthService {
  constructor(
    @Optional() @InjectDataSource() private readonly dataSource?: DataSource,
  ) {}

  live() {
    const environment = getEnvironment();
    return {
      status: 'ok',
      role: environment.role,
      instance_id: environment.instanceId,
      timestamp: new Date().toISOString(),
    };
  }

  async ready() {
    const environment = getEnvironment();
    if (!environment.databaseEnabled) {
      return {
        status: 'degraded',
        database: 'disabled',
        timestamp: new Date().toISOString(),
      };
    }
    if (!this.dataSource?.isInitialized) {
      return {
        status: 'unavailable',
        database: 'disconnected',
        timestamp: new Date().toISOString(),
      };
    }
    try {
      await this.dataSource.query('SELECT 1');
    } catch {
      return {
        status: 'unavailable',
        database: 'query_failed',
        timestamp: new Date().toISOString(),
      };
    }
    return {
      status: 'ready',
      database: 'connected',
      timestamp: new Date().toISOString(),
    };
  }
}
