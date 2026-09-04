import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';
import { CreateUserDto, UpdateUserStatusDto } from './auth.dto.js';
import { SystemAdminGuard } from './system-admin.guard.js';
import { UserAuthGuard } from './user-auth.guard.js';

@Controller('users')
@UseGuards(UserAuthGuard, SystemAdminGuard)
export class UsersController {
  constructor(private readonly authService: AuthService) {}

  @Post()
  create(@Req() request: Request, @Body() input: CreateUserDto) {
    return this.authService.createUser(request.auth!, input, request.requestId);
  }

  @Get()
  list(@Req() request: Request) {
    return this.authService.listUsers(request.auth!);
  }

  @Put(':userId/status')
  updateStatus(
    @Req() request: Request,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() input: UpdateUserStatusDto,
  ) {
    return this.authService.updateUserStatus(request.auth!, userId, input, request.requestId);
  }
}
