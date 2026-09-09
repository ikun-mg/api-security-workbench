import { IsIn, IsOptional, Matches, MaxLength, MinLength } from 'class-validator';
import type { ManualDispositionDecision } from '../access/access.entities.js';

export class ManualDispositionDto {
  @IsIn(['CONFIRM_EXECUTED', 'CONFIRM_NOT_EXECUTED', 'CANCEL'])
  decision!: ManualDispositionDecision;

  @MinLength(20) @MaxLength(500)
  reason!: string;

  @IsOptional() @Matches(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/)
  evidence_reference?: string;
}
