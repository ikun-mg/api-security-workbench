// Local Compose-only ingress boundary and parser-error regression.
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';

assert.equal(process.env.ROUND11_LOCAL_REGRESSION, '1');

const targets = [
  { name: 'api-primary', base: 'http://api:3000', edge: false },
  { name: 'api-secondary', base: 'http://api-secondary:3000', edge: false },
  { name: 'web-proxy', base: 'http://web:8080', edge: true },
];

async function post(target, body, headers = {}) {
  const response = await fetch(`${target.base}/api/v1/auth/login`, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...headers },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    assert.fail(`${target.name} returned a non-JSON error body: ${text.slice(0, 200)}`);
  }
  return { status: response.status, payload, headers: response.headers, text };
}

function assertSafeError(result, status, code) {
  assert.equal(result.status, status);
  assert.equal(result.payload.status, status);
  assert.equal(result.payload.code, code);
  assert.equal(typeof result.payload.request_id, 'string');
  assert.ok(result.payload.request_id.length > 0);
  assert.doesNotMatch(result.text, /SyntaxError|PayloadTooLargeError|body-parser|stack|padding-marker/i);
}

const observations = [];
for (const target of targets) {
  const parseable = await post(target, JSON.stringify({
    email: 'round11-nobody@example.invalid',
    password: 'Round11-not-a-secret!',
    padding: `padding-marker-${'A'.repeat(128 * 1024)}`,
  }), { 'x-client-request-id': `round11-${target.name}-parseable` });
  assertSafeError(parseable, 400, 'REQUEST_REJECTED');
  assert.equal(parseable.headers.get('x-request-id'), `round11-${target.name}-parseable`);

  const malformed = await post(target, '{"email":', {
    'x-client-request-id': `round11-${target.name}-malformed`,
  });
  assertSafeError(malformed, 400, 'MALFORMED_JSON');
  assert.equal(malformed.payload.request_id, `round11-${target.name}-malformed`);
  assert.equal(malformed.headers.get('x-request-id'), malformed.payload.request_id);

  const oversized = await post(target, JSON.stringify({
    padding: `padding-marker-${'B'.repeat(1_100_000)}`,
  }), { 'x-client-request-id': `round11-${target.name}-oversized` });
  assertSafeError(oversized, 413, 'REQUEST_BODY_TOO_LARGE');
  if (target.edge) {
    assert.match(oversized.payload.request_id, /^[a-f0-9]{32}$/);
  } else {
    assert.equal(oversized.payload.request_id, `round11-${target.name}-oversized`);
    assert.equal(oversized.headers.get('x-request-id'), oversized.payload.request_id);
  }

  const gzipBomb = gzipSync(Buffer.from(JSON.stringify({
    padding: `padding-marker-${'C'.repeat(1_100_000)}`,
  })));
  assert.ok(gzipBomb.length < 20_000);
  const compressed = await post(target, gzipBomb, {
    'content-encoding': 'gzip',
    'x-client-request-id': `round11-${target.name}-gzip`,
  });
  assertSafeError(compressed, 413, 'REQUEST_BODY_TOO_LARGE');
  assert.equal(compressed.payload.request_id, `round11-${target.name}-gzip`);
  assert.equal(compressed.headers.get('x-request-id'), compressed.payload.request_id);

  observations.push({
    target: target.name,
    parseable_128k: parseable.status,
    malformed_json: malformed.payload.code,
    oversized_plain: oversized.payload.code,
    oversized_inflated_gzip: compressed.payload.code,
  });
}

console.log(JSON.stringify({
  explicit_one_mib_boundary: true,
  parser_errors_are_safe_json: true,
  compressed_inflation_is_bounded: true,
  request_ids_survive_api_parser_failures: true,
  observations,
  passed: true,
}));
