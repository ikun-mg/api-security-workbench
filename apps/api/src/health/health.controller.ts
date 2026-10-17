import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { HealthService } from './health.service.js';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get('live')
  @ApiOperation({ summary: 'Process liveness' })
  live() {
    return this.healthService.live();
  }

  @Get('ready')
  @ApiOperation({ summary: 'Authority dependency readiness' })
  async ready() {
    const result = await this.healthService.ready();
    if (result.status !== 'ready') {
      throw new ServiceUnavailableException({
        code: 'AUTHORITY_UNAVAILABLE',
        message: 'Authority dependency is unavailable',
      });
    }
    return result;
  }
}
