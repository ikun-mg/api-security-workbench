import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthenticationThrottleEntity, MembershipEntity, UserEntity, UserSessionEntity } from '../access/access.entities.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { SystemAdminGuard } from './system-admin.guard.js';
import { UserAuthGuard } from './user-auth.guard.js';
import { UsersController } from './users.controller.js';

@Module({
  imports: [TypeOrmModule.forFeature([UserEntity, UserSessionEntity, MembershipEntity, AuthenticationThrottleEntity])],
  controllers: [AuthController, UsersController],
  providers: [AuthService, UserAuthGuard, SystemAdminGuard],
  exports: [AuthService, UserAuthGuard, SystemAdminGuard],
})
export class AuthModule {}
