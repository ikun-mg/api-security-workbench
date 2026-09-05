import { createHash } from 'node:crypto';
import type { GatewayState } from '../access/access.entities.js';

const ALLOWED: Record<GatewayState, GatewayState[]> = {
  RECEIVED: ['VALIDATION_REJECTED', 'READY_TO_SEND'],
  VALIDATION_REJECTED: ['CLOSED'],
  READY_TO_SEND: ['CONFIRMED_NOT_EXECUTED', 'SENDING'],
  SENDING: ['EXECUTION_CONFIRMED', 'CONFIRMED_NOT_EXECUTED', 'EXECUTION_UNKNOWN'],
  EXECUTION_CONFIRMED: ['CLOSED'],
  EXECUTION_UNKNOWN: ['EXECUTION_CONFIRMED', 'CONFIRMED_NOT_EXECUTED', 'MANUAL_REVIEW'],
  CONFIRMED_NOT_EXECUTED: ['CLOSED'],
  MANUAL_REVIEW: ['CLOSED'],
  CLOSED: [],
};

export function assertGatewayTransition(from: GatewayState, to: GatewayState): void {
  if (!ALLOWED[from].includes(to)) throw new Error(`Illegal gateway transition: ${from} -> ${to}`);
}

export function canonicalRequestDigest(input: {
  model: string;
  input: string;
  max_output_tokens: number;
  client_request_id?: string;
}): string {
  const canonical = JSON.stringify([
    input.model,
    input.input,
    input.max_output_tokens,
    input.client_request_id ?? null,
  ]);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
