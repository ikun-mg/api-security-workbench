import { IsIn } from 'class-validator';

const SCENARIOS = ['timeout_after_execution', 'timeout_without_response_id', 'reject_before_execution'] as const;

export class ArmHarnessScenarioDto {
  @IsIn(SCENARIOS) scenario!: typeof SCENARIOS[number];
}
