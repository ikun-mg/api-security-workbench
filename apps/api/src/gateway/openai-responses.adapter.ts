/** Fixed-target Responses protocol. External use is gated by runtime configuration and WF-08. */
export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';
const MAX_RESPONSE_BYTES = 64 * 1024;
const RESPONSE_ID = /^resp_[A-Za-z0-9_-]{1,128}$/;
const FIXED_MODEL = 'gpt-4.1-mini-2025-04-14';

export interface OpenAITextRequest {
  model: string;
  input: string;
  maxOutputTokens: number;
}

export type OpenAITextOutcome =
  | { kind: 'confirmed'; responseId: string; outputText: string; usage: { input_tokens: number; output_tokens: number; total_tokens: number } }
  | { kind: 'unknown'; responseId: string | null; reason: 'TRANSPORT_OR_TIMEOUT' | 'HTTP_ERROR' | 'RESPONSE_INVALID_OR_INCOMPLETE' };

/**
 * A fixed-target adapter. Its caller must perform authoritative project/policy admission,
 * decrypt a project-scoped key, and persist SENDING before invoking it. It never retries.
 */
export async function createOpenAITextResponse(
  request: OpenAITextRequest,
  apiKey: string,
  fetchImpl: typeof fetch,
  timeoutMs = 5_000,
): Promise<OpenAITextOutcome> {
  if (request.model !== FIXED_MODEL || typeof request.input !== 'string' || !request.input.length ||
      request.input.length > 1_000_000 || !Number.isInteger(request.maxOutputTokens) ||
      request.maxOutputTokens < 1 || request.maxOutputTokens > 4_096) {
    throw new Error('invalid_openai_request');
  }
  validateAccess(apiKey, timeoutMs);

  const controller = new AbortController();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    deadline = setTimeout(() => {
      controller.abort();
      reject(new Error('upstream_timeout'));
    }, timeoutMs);
  });
  try {
    const response = await Promise.race([fetchImpl(OPENAI_RESPONSES_URL, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: request.model, input: request.input, max_output_tokens: request.maxOutputTokens,
        stream: false, store: true, tools: [],
      }),
    }), timeout]);
    // After the send boundary, an HTTP error is not proof that no work happened.
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      return { kind: 'unknown', responseId: null, reason: 'HTTP_ERROR' };
    }
    let raw: string;
    try {
      raw = await Promise.race([readLimited(response, MAX_RESPONSE_BYTES), timeout]);
    } catch (error) {
      if (error instanceof Error && error.message === 'upstream_timeout') throw error;
      return { kind: 'unknown', responseId: null, reason: 'RESPONSE_INVALID_OR_INCOMPLETE' };
    }
    const parsed = parseResponse(raw);
    if (!parsed) return { kind: 'unknown', responseId: null, reason: 'RESPONSE_INVALID_OR_INCOMPLETE' };
    if (!parsed.complete) {
      return { kind: 'unknown', responseId: parsed.responseId, reason: 'RESPONSE_INVALID_OR_INCOMPLETE' };
    }
    return { kind: 'confirmed', responseId: parsed.responseId, outputText: parsed.outputText, usage: parsed.usage };
  } catch {
    return { kind: 'unknown', responseId: null, reason: 'TRANSPORT_OR_TIMEOUT' };
  } finally {
    controller.abort();
    if (deadline) clearTimeout(deadline);
  }
}

/** Only reads an already-known response. It never creates or retries a business request. */
export async function retrieveOpenAITextResponse(
  responseId: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  timeoutMs = 1_500,
): Promise<OpenAITextOutcome> {
  if (!RESPONSE_ID.test(responseId)) throw new Error('invalid_openai_response_id');
  validateAccess(apiKey, timeoutMs);
  const controller = new AbortController();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    deadline = setTimeout(() => {
      controller.abort();
      reject(new Error('upstream_timeout'));
    }, timeoutMs);
  });
  try {
    const response = await Promise.race([fetchImpl(`${OPENAI_RESPONSES_URL}/${responseId}`, {
      method: 'GET', redirect: 'error', signal: controller.signal,
      headers: { authorization: `Bearer ${apiKey}` },
    }), timeout]);
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      return { kind: 'unknown', responseId, reason: 'HTTP_ERROR' };
    }
    let raw: string;
    try {
      raw = await Promise.race([readLimited(response, MAX_RESPONSE_BYTES), timeout]);
    } catch (error) {
      if (error instanceof Error && error.message === 'upstream_timeout') throw error;
      return { kind: 'unknown', responseId, reason: 'RESPONSE_INVALID_OR_INCOMPLETE' };
    }
    const parsed = parseResponse(raw);
    if (!parsed || parsed.responseId !== responseId || !parsed.complete) {
      return { kind: 'unknown', responseId, reason: 'RESPONSE_INVALID_OR_INCOMPLETE' };
    }
    return { kind: 'confirmed', responseId, outputText: parsed.outputText, usage: parsed.usage };
  } catch {
    return { kind: 'unknown', responseId, reason: 'TRANSPORT_OR_TIMEOUT' };
  } finally {
    controller.abort();
    if (deadline) clearTimeout(deadline);
  }
}

function validateAccess(apiKey: string, timeoutMs: number): void {
  if (!/^sk-[\x21-\x7e]{17,509}$/.test(apiKey) || /[\r\n]/.test(apiKey)) {
    throw new Error('invalid_openai_credential');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    throw new Error('invalid_openai_timeout');
  }
}

async function readLimited(response: Response, limit: number): Promise<string> {
  if (!response.body) throw new Error('missing_response_body');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('response_too_large');
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

type ParsedResponse =
  | { complete: false; responseId: string }
  | { complete: true; responseId: string; outputText: string; usage: { input_tokens: number; output_tokens: number; total_tokens: number } };

function parseResponse(raw: string): ParsedResponse | null {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!isRecord(value) || value.object !== 'response' || typeof value.id !== 'string' || !RESPONSE_ID.test(value.id)) return null;
  const responseId = value.id;
  if (value.status !== 'completed') return { complete: false, responseId };
  const usage = value.usage;
  if (!isRecord(usage) ||
      !['input_tokens', 'output_tokens', 'total_tokens'].every((key) => Number.isSafeInteger(usage[key]) && Number(usage[key]) >= 0)) {
    return { complete: false, responseId };
  }
  if (!Array.isArray(value.output)) return { complete: false, responseId };
  const texts: string[] = [];
  for (const item of value.output) {
    if (!isRecord(item)) return { complete: false, responseId };
    if (item.type === 'reasoning') continue;
    if (item.type !== 'message') return { complete: false, responseId };
    if (item.role !== 'assistant' || item.status !== 'completed' || !Array.isArray(item.content)) return { complete: false, responseId };
    for (const content of item.content) {
      if (!isRecord(content) || content.type !== 'output_text' || typeof content.text !== 'string') return { complete: false, responseId };
      texts.push(content.text);
    }
  }
  if (!texts.length) return { complete: false, responseId };
  return {
    complete: true, responseId, outputText: texts.join(''),
    usage: {
      input_tokens: usage.input_tokens as number,
      output_tokens: usage.output_tokens as number,
      total_tokens: usage.total_tokens as number,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
