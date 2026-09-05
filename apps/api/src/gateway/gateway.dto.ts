import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export class GatewayResponseDto {
  @IsIn(['gpt-4.1-mini-2025-04-14']) model!: string;
  @IsString() @MinLength(1) @MaxLength(1_000_000) input!: string;
  @IsInt() @Min(1) @Max(4096) max_output_tokens!: number;
  @IsOptional() @Matches(/^[A-Za-z0-9._:-]{1,128}$/) client_request_id?: string;
}
