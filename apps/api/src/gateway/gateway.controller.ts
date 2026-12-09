import { Body, Controller, Get, Headers, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ProjectTokenGuard } from '../projects/project-token.guard.js';
import { GatewayResponseDto } from './gateway.dto.js';
import { GatewayService } from './gateway.service.js';

@Controller('gateway')
@UseGuards(ProjectTokenGuard)
export class GatewayController {
  constructor(private readonly gateway: GatewayService) {}

  @Post('responses')
  async create(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() input: GatewayResponseDto,
  ) {
    const result = await this.gateway.create(request.projectAuth!, request.requestId, idempotencyKey ?? '', input);
    response.status(result.httpStatus);
    return result.payload;
  }

  /** Test-only second gateway operation; never available in the real-upstream mode. */
  @Post('harness-echo')
  async echo(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() input: GatewayResponseDto,
  ) {
    const result = await this.gateway.create(request.projectAuth!, request.requestId, idempotencyKey ?? '', input, 'HARNESS_ECHO');
    response.status(result.httpStatus);
    return result.payload;
  }

  @Get('requests/:requestId')
  get(@Req() request: Request, @Param('requestId') requestId: string) {
    return this.gateway.get(request.projectAuth!, requestId);
  }
}
