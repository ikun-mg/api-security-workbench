import { IsIn, IsISO8601, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class CreateProjectApiBanDto {
  @IsIn(['RESPONSES', 'HARNESS_ECHO']) operation!: 'RESPONSES' | 'HARNESS_ECHO';
  @IsISO8601({ strict: true }) @Matches(/(?:Z|[+-]\d{2}:\d{2})$/) expires_at!: string;
  @IsString() @MinLength(20) @MaxLength(500) reason!: string;
}
