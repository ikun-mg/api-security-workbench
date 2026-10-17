import { describe, expect, it, vi } from 'vitest';
import { createOpenAITextResponse, retrieveOpenAITextResponse, OPENAI_RESPONSES_URL } from './openai-responses.adapter.js';

const request = { model: 'gpt-4.1-mini-2025-04-14', input: 'course test', maxOutputTokens: 48 };
const key = ['sk', 'local-fixture-never-valid-or-sent'].join('-');
const response = {
  id: 'resp_abc123', object: 'response', status: 'completed',
  output: [
    { type: 'reasoning', id: 'rs_1' },
    { type: 'message', role: 'assistant', status: 'completed', content: [
      { type: 'output_text', text: 'hello' }, { type: 'output_text', text: ' world' },
    ] },
  ],
  usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
};

function localFetch(result: Response): typeof fetch {
  return vi.fn(async () => result) as typeof fetch;
}

describe('isolated OpenAI Responses adapter candidate', () => {
  it('sends only the fixed text contract to the official endpoint', async () => {
    const fake = localFetch(Response.json(response));
    const outcome = await createOpenAITextResponse(request, key, fake);
    expect(outcome).toEqual({ kind: 'confirmed', responseId: 'resp_abc123', outputText: 'hello world', usage: response.usage });
    expect(fake).toHaveBeenCalledTimes(1);
    const [url, options] = vi.mocked(fake).mock.calls[0]!;
    expect(url).toBe(OPENAI_RESPONSES_URL);
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' } });
    expect(JSON.parse(String(options?.body))).toEqual({
      model: request.model, input: request.input, max_output_tokens: 48, stream: false, store: true, tools: [],
    });
  });

  it('rejects unmodeled input and malformed credential before any send', async () => {
    const fake = localFetch(Response.json(response));
    await expect(createOpenAITextResponse({ ...request, model: 'floating-model' }, key, fake)).rejects.toThrow('invalid_openai_request');
    await expect(createOpenAITextResponse(request, `${key}\r\nInjected: true`, fake)).rejects.toThrow('invalid_openai_credential');
    await expect(createOpenAITextResponse(request, key, fake, 0)).rejects.toThrow('invalid_openai_timeout');
    expect(fake).not.toHaveBeenCalled();
  });

  it.each([302, 400, 401, 429, 500, 503])('keeps HTTP %s conservatively unknown without leaking the body', async (status) => {
    const fake = localFetch(new Response('sensitive provider message', { status }));
    expect(await createOpenAITextResponse(request, key, fake)).toEqual({ kind: 'unknown', responseId: null, reason: 'HTTP_ERROR' });
  });

  it('does not wait for an uncooperative error-body cancellation', async () => {
    const body = new ReadableStream<Uint8Array>({ cancel: () => new Promise<void>(() => undefined) });
    const fake = localFetch(new Response(body, { status: 503 }));
    expect(await createOpenAITextResponse(request, key, fake, 20)).toEqual({ kind: 'unknown', responseId: null, reason: 'HTTP_ERROR' });
  });

  it('does not retry a timed-out send', async () => {
    const fake = vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    expect(await createOpenAITextResponse(request, key, fake, 10)).toEqual({ kind: 'unknown', responseId: null, reason: 'TRANSPORT_OR_TIMEOUT' });
    expect(fake).toHaveBeenCalledTimes(1);
  });

  it('preserves a trusted response ID for an incomplete response, without confirming output', async () => {
    const fake = localFetch(Response.json({ ...response, status: 'in_progress', output: [] }));
    expect(await createOpenAITextResponse(request, key, fake)).toEqual({ kind: 'unknown', responseId: 'resp_abc123', reason: 'RESPONSE_INVALID_OR_INCOMPLETE' });
  });

  it.each([
    { ...response, id: '../../admin' },
    { ...response, object: 'error' },
    { ...response, output: [{ type: 'web_search_call', status: 'completed' }, response.output[1]] },
    { ...response, output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'refusal', refusal: 'no' }] }] },
    { ...response, usage: { input_tokens: -1, output_tokens: 2, total_tokens: 5 } },
  ])('does not confirm malformed, non-text or implausible output', async (body) => {
    const fake = localFetch(Response.json(body));
    const outcome = await createOpenAITextResponse(request, key, fake);
    expect(outcome.kind).toBe('unknown');
  });

  it('stops reading a body beyond the configured bound', async () => {
    const fake = localFetch(new Response('x'.repeat(65 * 1024)));
    expect(await createOpenAITextResponse(request, key, fake)).toEqual({ kind: 'unknown', responseId: null, reason: 'RESPONSE_INVALID_OR_INCOMPLETE' });
  });

  it('retrieves only the known ID with GET and no request body', async () => {
    const fake = localFetch(Response.json(response));
    const outcome = await retrieveOpenAITextResponse('resp_abc123', key, fake);
    expect(outcome.kind).toBe('confirmed');
    expect(fake).toHaveBeenCalledTimes(1);
    const [url, options] = vi.mocked(fake).mock.calls[0]!;
    expect(url).toBe(`${OPENAI_RESPONSES_URL}/resp_abc123`);
    expect(options).toMatchObject({ method: 'GET', redirect: 'error', headers: { authorization: `Bearer ${key}` } });
    expect(options?.body).toBeUndefined();
  });

  it('rejects an injected or malformed response ID before network', async () => {
    const fake = localFetch(Response.json(response));
    await expect(retrieveOpenAITextResponse('../admin', key, fake)).rejects.toThrow('invalid_openai_response_id');
    expect(fake).not.toHaveBeenCalled();
  });

  it('never confirms a mismatched ID, HTTP 404 or incomplete retrieval', async () => {
    const mismatch = localFetch(Response.json({ ...response, id: 'resp_other' }));
    const missing = localFetch(new Response('not found', { status: 404 }));
    const incomplete = localFetch(Response.json({ ...response, status: 'in_progress', output: [] }));
    for (const fake of [mismatch, missing, incomplete]) {
      expect((await retrieveOpenAITextResponse('resp_abc123', key, fake)).kind).toBe('unknown');
      expect(fake).toHaveBeenCalledTimes(1);
    }
  });
});
