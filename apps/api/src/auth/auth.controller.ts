import { Body, Controller, Get, Headers, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';
import { BootstrapDto, ConfirmMfaDto, LoginDto, ReauthenticateDto } from './auth.dto.js';
import { UserAuthGuard } from './user-auth.guard.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('bootstrap')
  bootstrap(
    @Body() input: BootstrapDto,
    @Headers('x-bootstrap-token') bootstrapToken: string | undefined,
    @Req() request: Request,
  ) {
    return this.authService.bootstrap(input, bootstrapToken ?? '', request.requestId);
  }

  @Post('login')
  login(@Body() input: LoginDto, @Req() request: Request) {
    return this.authService.login(input, request.requestId);
  }

  @Get('me')
  @UseGuards(UserAuthGuard)
  me(@Req() request: Request) {
    return this.authService.me(request.auth!);
  }

  @Post('logout')
  @UseGuards(UserAuthGuard)
  logout(@Req() request: Request) {
    return this.authService.logout(request.auth!, request.requestId);
  }

  @Post('mfa/enroll')
  @UseGuards(UserAuthGuard)
  enrollMfa(@Req() request: Request) {
    return this.authService.enrollMfa(request.auth!);
  }

  @Post('mfa/confirm')
  @UseGuards(UserAuthGuard)
  confirmMfa(@Req() request: Request, @Body() input: ConfirmMfaDto) {
    return this.authService.confirmMfa(request.auth!, input.code, request.requestId);
  }

  @Post('reauth')
  @UseGuards(UserAuthGuard)
  reauthenticate(@Req() request: Request, @Body() input: ReauthenticateDto) {
    return this.authService.reauthenticate(request.auth!, input, request.requestId);
  }
}
