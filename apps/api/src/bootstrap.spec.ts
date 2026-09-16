import { Body, Controller, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AddressInfo } from 'node:net';
import { request as httpRequest } from 'node:http';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureApplication } from './bootstrap.js';

@Controller('probe')
class IngressProbeController {
  @Post()
  probe(@Body() body: { padding?: string }): { parsedLength: number } {
    return { parsedLength: body.padding?.length ?? 0 };
  }
}

describe('configured HTTP request-body boundary', () => {
  let app: NestExpressApplication;
  let port: number;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [IngressProbeController] }).compile();
    app = module.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureApplication(app);
    await app.init();
    const server = app.getHttpServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    port = (server.address() as AddressInfo).port;
  }, 30_000);

  afterAll(async () => app.close(), 30_000);

  it('accepts and parses a JSON body larger than the framework implicit default', async () => {
    const result = await post(Buffer.from(JSON.stringify({ padding: 'A'.repeat(128 * 1024) })), {
      'x-client-request-id': 'round11-parseable',
    });
    expect(result.status).toBe(201);
    expect(result.body).toEqual({ parsedLength: 128 * 1024 });
    expect(result.headers['x-request-id']).toBe('round11-parseable');
  });

  it('returns an opaque correlated error for malformed JSON', async () => {
    const result = await post(Buffer.from('{"padding":'), {
      'x-client-request-id': 'round11-malformed',
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual(expect.objectContaining({
      request_id: 'round11-malformed', status: 400, code: 'MALFORMED_JSON',
    }));
    expect(JSON.stringify(result.body)).not.toMatch(/SyntaxError|Unexpected token|stack/i);
  });

  it.each([
    ['plain', Buffer.from(JSON.stringify({ padding: 'B'.repeat(1_100_000) })), {}],
    ['gzip-inflated', gzipSync(Buffer.from(JSON.stringify({ padding: 'C'.repeat(1_100_000) }))), { 'content-encoding': 'gzip' }],
  ])('rejects an oversized %s body using stable JSON semantics', async (name, body, extraHeaders) => {
    expect(name).toBeTruthy();
    const requestId = `round11-${name}`;
    const result = await post(body as Buffer, { ...extraHeaders, 'x-client-request-id': requestId });
    expect(result.status).toBe(413);
    expect(result.body).toEqual(expect.objectContaining({
      request_id: requestId, status: 413, code: 'REQUEST_BODY_TOO_LARGE',
    }));
    expect(result.headers['x-request-id']).toBe(requestId);
    expect(JSON.stringify(result.body)).not.toMatch(/PayloadTooLargeError|body-parser|stack/i);
  });

  function post(body: Buffer, extraHeaders: Record<string, string> = {}): Promise<{
    status: number; body: unknown; headers: Record<string, string | string[] | undefined>;
  }> {
    return new Promise((resolve, reject) => {
      const request = httpRequest({
        hostname: '127.0.0.1', port, path: '/api/v1/probe', method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(body.length), ...extraHeaders },
      }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: response.statusCode ?? 0, body: JSON.parse(text), headers: response.headers });
        });
      });
      request.on('error', reject);
      request.end(body);
    });
  }
});
