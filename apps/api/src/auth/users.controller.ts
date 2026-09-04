import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';
import { CreateUserDto } from './auth.dto.js';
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
}
