import { IsEmail, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class BootstrapDto {
  @IsEmail() @MaxLength(320) email!: string;
  @IsString() @MinLength(14) @MaxLength(128) password!: string;
}

export class LoginDto {
  @IsEmail() @MaxLength(320) email!: string;
  @IsString() @MinLength(1) @MaxLength(128) password!: string;
  @IsOptional() @Matches(/^\d{6}$/) otp?: string;
}

export class ReauthenticateDto {
  @IsString() @MinLength(1) @MaxLength(128) password!: string;
  @Matches(/^\d{6}$/) otp!: string;
}

export class ConfirmMfaDto {
  @Matches(/^\d{6}$/) code!: string;
}

export class CreateUserDto {
  @IsEmail() @MaxLength(320) email!: string;
  @IsString() @MinLength(14) @MaxLength(128) password!: string;
}

export class UpdateUserStatusDto {
  @IsIn(['ACTIVE', 'DISABLED']) status!: 'ACTIVE' | 'DISABLED';
}
