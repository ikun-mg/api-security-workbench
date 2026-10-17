import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { createVersionEngine } from './engines.mjs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const { algorithm_id, config, events, rule_version = 'fixed-v3' } = JSON.parse(raw);
const engine = createVersionEngine(rule_version, algorithm_id, config);
const predictions = [];
for (const event of events) {
  const start = performance.now();
  const result = engine.observe(event);
  const elapsed = performance.now() - start;
  if (event.phase === 'test') predictions.push({ algorithm_id, event_id: event.event_id, ...result, decision_ms: elapsed });
}
process.stdout.write(JSON.stringify({ rule_version, input_sha256: createHash('sha256').update(JSON.stringify(events)).digest('hex'), predictions }));
