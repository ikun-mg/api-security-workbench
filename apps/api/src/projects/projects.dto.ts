import {
  IsIn,
  IsInt,
  IsISO8601,
  IsString,
  IsUUID,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreateProjectDto {
  @Matches(/^[a-z0-9][a-z0-9-]{2,62}[a-z0-9]$/) slug!: string;
  @IsString() @MinLength(2) @MaxLength(160) name!: string;
  @IsUUID() owner_user_id!: string;
}

export class AddMemberDto {
  @IsUUID() user_id!: string;
  @IsIn(['PROJECT_MEMBER', 'AUDITOR']) role!: 'PROJECT_MEMBER' | 'AUDITOR';
}

export class TransferOwnerDto {
  @IsUUID() new_owner_user_id!: string;
}

export class UpdateProjectStatusDto {
  @IsIn(['ACTIVE', 'DISABLED']) status!: 'ACTIVE' | 'DISABLED';
}

export class CreateProjectTokenDto {
  @IsString() @MinLength(2) @MaxLength(128) name!: string;
  @IsISO8601({ strict: true }) expires_at!: string;
}

export class UpdateProjectTokenStatusDto {
  @IsIn(['ACTIVE', 'DISABLED']) status!: 'ACTIVE' | 'DISABLED';
}

export class UpsertUpstreamDto {
  @IsIn(['OPENAI_RESPONSES']) kind!: 'OPENAI_RESPONSES';
  @IsUrl({ protocols: ['https'], require_protocol: true, require_tld: true }) base_url!: string;
  @IsIn(['gpt-4.1-mini-2025-04-14']) allowed_model!: string;
  @IsString() @MinLength(20) @MaxLength(512) api_key!: string;
}

export class CreatePolicyDto {
  @IsIn(['/v1/responses']) allowed_endpoint!: '/v1/responses';
  @IsIn(['gpt-4.1-mini-2025-04-14']) allowed_model!: string;
  @IsInt() @Min(1) @Max(10000) max_requests_per_minute!: number;
  @IsInt() @Min(1) @Max(1000) max_concurrency!: number;
  @IsInt() @Min(1) @Max(1_000_000) max_input_chars!: number;
}
