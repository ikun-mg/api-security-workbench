import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class ResumeChannelDto {
  @IsString() @MinLength(20) @MaxLength(500) reason!: string;
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._:/-]{2,159}$/) evidence_reference!: string;
}
