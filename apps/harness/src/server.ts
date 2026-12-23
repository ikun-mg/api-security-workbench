import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { HARNESS_SCENARIOS, HarnessStore, type HarnessScenario } from './harness.js';

const host = process.env.HARNESS_HOST ?? '127.0.0.1';
const port = Number(process.env.HARNESS_PORT ?? 4100);
const store = new HarnessStore();

function send(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    length += buffer.length;
    if (length > 64 * 1024) throw new Error('request_too_large');
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return JSON.parse(text) as Record<string, unknown>;
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? '/', `http://${request.headers.host}`);
    if (request.method === 'GET' && url.pathname === '/health/live') {
      return send(response, 200, { status: 'ok', service: 'test-harness' });
    }
    if (request.method === 'GET' && url.pathname === '/health/ready') {
      return store.isReady()
        ? send(response, 200, { status: 'ready', capability: 'responses' })
        : send(response, 503, { status: 'unavailable', capability: 'responses' });
    }

    if (request.method === 'POST' && (url.pathname === '/v1/responses' || url.pathname === '/v1/echo')) {
      const testRunId = request.headers['x-test-run-id'];
      if (typeof testRunId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(testRunId)) {
        return send(response, 400, { error: 'valid x-test-run-id required' });
      }
      const clientRequestId = typeof request.headers['x-client-request-id'] === 'string'
        ? request.headers['x-client-request-id'] : undefined;
      const record = store.create(testRunId, clientRequestId, url.pathname);
      store.stage(record, 'headers_received');
      const body = await readJson(request);
      store.stage(record, 'body_received');
      if (typeof body.input !== 'string' || body.input.length < 1) {
        return send(response, 400, { error: 'input must be non-empty text' });
      }
      const scenario = store.takeScenario(clientRequestId);
      if (scenario === 'reject_before_execution') {
        // Received but explicitly not executed: no result is stored and no response ID is issued.
        return send(response, 503, { error: 'simulated_rejection' });
      }
      store.stage(record, 'execution_accepted');
      const result = store.complete(record, body.input);
      store.stage(record, 'execution_completed');
      if (scenario === 'timeout_after_execution') {
        response.writeHead(200, {
          'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
          'x-content-type-options': 'nosniff', 'x-harness-response-id': result.id,
        });
        response.flushHeaders();
        await new Promise((resolve) => setTimeout(resolve, 6_000));
        store.stage(record, 'response_started');
        response.end(JSON.stringify(result));
        store.stage(record, 'response_completed');
        return;
      }
      if (scenario === 'timeout_without_response_id') {
        await new Promise((resolve) => setTimeout(resolve, 6_000));
      }
      store.stage(record, 'response_started');
      send(response, 200, result, { 'x-harness-response-id': result.id });
      store.stage(record, 'response_completed');
      return;
    }

    const responseMatch = url.pathname.match(/^\/v1\/responses\/(hresp_[0-9a-f-]+)$/);
    if (request.method === 'GET' && responseMatch) {
      const result = store.getResponse(responseMatch[1]);
      return result
        ? send(response, 200, result)
        : send(response, 404, { error: 'response_not_found' });
    }

    const recordMatch = url.pathname.match(/^\/_control\/records\/(hresp_[0-9a-f-]+)$/);
    if (request.method === 'GET' && recordMatch) {
      const expected = process.env.HARNESS_CONTROL_TOKEN;
      if (!expected || request.headers.authorization !== `Bearer ${expected}`) {
        return send(response, 401, { error: 'control_auth_required' });
      }
      const record = store.getRecord(recordMatch[1]);
      return record
        ? send(response, 200, record)
        : send(response, 404, { error: 'record_not_found' });
    }

    const runMatch = url.pathname.match(/^\/_control\/runs\/([A-Za-z0-9._:-]{1,128})$/);
    if (request.method === 'GET' && runMatch) {
      const expected = process.env.HARNESS_CONTROL_TOKEN;
      if (!expected || request.headers.authorization !== `Bearer ${expected}`) {
        return send(response, 401, { error: 'control_auth_required' });
      }
      return send(response, 200, store.findByTestRunId(runMatch[1]));
    }

    const scenarioMatch = url.pathname.match(/^\/_control\/scenarios\/([A-Za-z0-9._:-]{1,128})$/);
    if (request.method === 'PUT' && scenarioMatch) {
      const expected = process.env.HARNESS_CONTROL_TOKEN;
      if (!expected || request.headers.authorization !== `Bearer ${expected}`) {
        return send(response, 401, { error: 'control_auth_required' });
      }
      const body = await readJson(request);
      if (!HARNESS_SCENARIOS.includes(body.scenario as HarnessScenario)) {
        return send(response, 400, { error: 'unsupported_scenario' });
      }
      store.setScenario(scenarioMatch[1], body.scenario as HarnessScenario);
      return send(response, 200, { configured: true, client_request_id: scenarioMatch[1] });
    }

    if (request.method === 'PUT' && url.pathname === '/_control/readiness') {
      const expected = process.env.HARNESS_CONTROL_TOKEN;
      if (!expected || request.headers.authorization !== `Bearer ${expected}`) {
        return send(response, 401, { error: 'control_auth_required' });
      }
      const body = await readJson(request);
      if (typeof body.available !== 'boolean') return send(response, 400, { error: 'boolean available required' });
      store.setReady(body.available);
      return send(response, 200, { configured: true, available: body.available });
    }

    const clientMatch = url.pathname.match(/^\/_control\/clients\/([A-Za-z0-9._:-]{1,128})$/);
    if (request.method === 'GET' && clientMatch) {
      const expected = process.env.HARNESS_CONTROL_TOKEN;
      if (!expected || request.headers.authorization !== `Bearer ${expected}`) {
        return send(response, 401, { error: 'control_auth_required' });
      }
      return send(response, 200, store.findByClientRequestId(clientMatch[1]));
    }

    return send(response, 404, { error: 'not_found' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid_request';
    return send(response, message === 'request_too_large' ? 413 : 400, {
      error: message,
    });
  }
});

server.listen(port, host, () => {
  process.stdout.write(
    `${JSON.stringify({ level: 'info', event: 'harness_started', host, port })}\n`,
  );
});
