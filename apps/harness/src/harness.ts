import { randomUUID } from 'node:crypto';

export type HarnessStage =
  | 'headers_received'
  | 'body_received'
  | 'execution_accepted'
  | 'execution_completed'
  | 'response_started'
  | 'response_completed';

export const HARNESS_SCENARIOS = ['timeout_after_execution', 'timeout_without_response_id', 'reject_before_execution'] as const;
export type HarnessScenario = typeof HARNESS_SCENARIOS[number];

export interface HarnessRecord {
  id: string;
  testRunId: string;
  clientRequestId?: string;
  endpoint: '/v1/responses' | '/v1/echo';
  stages: Array<{ stage: HarnessStage; at: string }>;
  createdAt: string;
}

export interface HarnessResponse {
  id: string;
  object: 'response';
  status: 'completed';
  output_text: string;
  usage: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
  };
}

export class HarnessStore {
  private readonly records = new Map<string, HarnessRecord>();
  private readonly responses = new Map<string, HarnessResponse>();
  private readonly scenarios = new Map<string, HarnessScenario>();
  private ready = true;

  isReady(): boolean { return this.ready; }

  setReady(ready: boolean): void { this.ready = ready; }

  create(testRunId: string, clientRequestId?: string, endpoint: '/v1/responses' | '/v1/echo' = '/v1/responses'): HarnessRecord {
    const id = `hresp_${randomUUID()}`;
    const createdAt = new Date().toISOString();
    const record: HarnessRecord = {
      id,
      testRunId,
      clientRequestId,
      endpoint,
      createdAt,
      stages: [],
    };
    this.records.set(id, record);
    return record;
  }

  stage(record: HarnessRecord, stage: HarnessStage): void {
    record.stages.push({ stage, at: new Date().toISOString() });
  }

  complete(record: HarnessRecord, input: string): HarnessResponse {
    const output = `HARNESS_OK: ${input}`;
    const inputTokens = Math.max(1, Math.ceil(input.length / 4));
    const outputTokens = Math.max(1, Math.ceil(output.length / 4));
    const response: HarnessResponse = {
      id: record.id,
      object: 'response',
      status: 'completed',
      output_text: output,
      usage: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
      },
    };
    this.responses.set(record.id, response);
    return response;
  }

  getRecord(id: string): HarnessRecord | undefined {
    return this.records.get(id);
  }

  getResponse(id: string): HarnessResponse | undefined {
    return this.responses.get(id);
  }

  findByTestRunId(testRunId: string): HarnessRecord[] {
    return [...this.records.values()].filter((record) => record.testRunId === testRunId);
  }

  findByClientRequestId(clientRequestId: string): HarnessRecord[] {
    return [...this.records.values()].filter((record) => record.clientRequestId === clientRequestId);
  }

  setScenario(clientRequestId: string, scenario: HarnessScenario): void {
    this.scenarios.set(clientRequestId, scenario);
  }

  takeScenario(clientRequestId?: string): HarnessScenario | undefined {
    if (!clientRequestId) return undefined;
    const scenario = this.scenarios.get(clientRequestId);
    this.scenarios.delete(clientRequestId);
    return scenario;
  }
}
