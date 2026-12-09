import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { generateDataset as generateHistoricalDataset } from './fixtures/generate-legacy-v1.mjs';
import { generateDataset, scenarioIds } from './generate.mjs';
import { createEngine, createVersionEngine, defaultConfig, legacyConfig, v1Config, validateEvent } from './engines.mjs';
import { evaluate } from './score.mjs';
import { evaluateRun, publicProjection } from './run.mjs';

test('public Web projection exposes fixed-rule aggregates only and excludes private evaluation material', () => {
  const metric = { tp: 1, fp: 2, tn: 3, fn: 4, recall: 0.2, false_positive_rate: 0.4, precision: 0.3, p95_decision_ms: 0.1, event_recall: 0.2, median_detection_delay_windows: 1 };
  const scenarios = scenarioIds.map(id => ({ id, name: id, windows: 10, metrics: metric }));
  const policy = { version: 'fixed-v3', config_sha256: 'a'.repeat(64), thresholds: {}, temporal: {}, priority: [] };
  const internal = {
    schema_version: 2, run_id: 'demo', created_at: new Date().toISOString(), mode: 'development_demo', source: 'SYNTHETIC_OFFLINE_REPLAY',
    dataset_sha256: 'b'.repeat(64), freeze_sha256: 'c'.repeat(64), seed_commitment: 'private-commitment',
    algorithms: [{ id: 'rule', name: 'Fixed rule', implementation: 'reference', source_sha256: 'd'.repeat(64), metrics: metric, by_scenario: scenarios, policy }],
    version_comparison: { baseline: { version: 'fixed-v2', source_sha256: 'd'.repeat(64), config_sha256: 'e'.repeat(64), metrics: metric, by_scenario: scenarios }, candidate_version: 'fixed-v3', same_dataset_sha256: 'b'.repeat(64), predictions_committed_before_reveal: true },
    timeline: [{ event_id: 'private-id', scenario: 'normal', truth: false, signals: { request_count: 4 }, decisions: [] }],
    scenario_names: Object.fromEntries(scenarioIds.map(id => [id, id])), integrity: { input_hash_verified: true, labels_isolated: true, algorithm_frozen_before_generation: true }, limitations: ['demo only'],
  };
  const published = publicProjection(internal);
  assert.equal(published.schema_version, 3);
  assert.deepEqual(published.algorithms.map(row => row.id), ['rule']);
  assert.equal(published.algorithms[0].by_scenario.length, 5);
  assert.deepEqual(published.algorithms[0].by_scenario.map(row => row.id), scenarioIds);
  const keys = new Set();
  const visit = value => { if (!value || typeof value !== 'object') return; for (const [key, child] of Object.entries(value)) { keys.add(key); visit(child); } };
  visit(published);
  for (const forbidden of ['timeline', 'truth', 'scenario_names', 'signals', 'decisions', 'seed', 'seed_commitment', 'source_sha256', 'private-id']) assert.equal(keys.has(forbidden), false, `published projection contains ${forbidden}`);
  assert.equal(JSON.stringify(published).includes('private-commitment'), false);
});

test('public Web projection refuses non-rule and sealed reports', () => {
  const internal = { mode: 'sealed_test', algorithms: [{ id: 'rule' }], version_comparison: {} };
  assert.throws(() => publicProjection(internal), /Sealed reports cannot be published/);
});

test('generator is reproducible, varies seeds, and never sends labels or scenario IDs to engines', () => {
  const a = generateDataset('a', { repeats: 2 }), b = generateDataset('a', { repeats: 2 });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.events, generateDataset('b', { repeats: 2 }).events);
  for (const event of a.events) {
    validateEvent(event);
    assert.match(event.event_id, /^[a-f0-9]{24}$/);
    assert.match(event.stream_id, /^[a-f0-9]{24}$/);
  }
  assert.deepEqual([...new Set(a.labels.map(row => row.scenario))].sort(), [...scenarioIds].sort());
  const testIds = a.events.filter(e => e.phase === 'test').map(e => e.event_id).sort();
  assert.deepEqual(a.labels.map(e => e.event_id).sort(), testIds);
  for (const label of a.labels.filter(label => ['normal', 'legitimate_batch'].includes(label.scenario))) assert.equal(label.truth, false);
});

test('future windows and labels do not affect prior predictions', () => {
  const { events, labels } = generateDataset('causality', { repeats: 1 });
  const stream = events.filter(e => e.stream_id === events[0].stream_id);
  const prefixLength = 70;
  const altered = structuredClone(stream);
  for (let i = prefixLength; i < altered.length; i++) altered[i].signals.request_count = 9999;
  const run = input => { const engine = createEngine('rule', defaultConfig); return input.map(row => engine.observe(row)); };
  assert.deepEqual(run(stream).slice(0, prefixLength), run(altered).slice(0, prefixLength));
  const first = run(stream);
  for (const label of labels) label.truth = !label.truth;
  assert.deepEqual(first, run(stream));
});

test('actual worker has no file permission for a private label or seed file', async () => {
  const dir = await mkdtemp(resolve(tmpdir(), 'api-risk-permission-'));
  try {
    const privatePath = resolve(dir, 'labels.json');
    await writeFile(privatePath, '{"truth":true}');
    const denied = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${fileURLToPath(new URL('engines.mjs', import.meta.url))}`, '-e', 'require("node:fs").readFileSync(process.argv[1])', privatePath], { encoding: 'utf8' });
    assert.notEqual(denied.status, 0);
    assert.match(denied.stderr, /ERR_ACCESS_DENIED/);
    const worker = fileURLToPath(new URL('worker.mjs', import.meta.url));
    const engine = fileURLToPath(new URL('engines.mjs', import.meta.url));
    const legacy = fileURLToPath(new URL('versions/fixed-v1.mjs', import.meta.url));
    const previous = fileURLToPath(new URL('versions/fixed-v2.mjs', import.meta.url));
    const events = generateDataset('worker', { repeats: 1, trainWindows: 12, testWindows: 2 }).events;
    const child = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${worker}`, `--allow-fs-read=${engine}`, `--allow-fs-read=${legacy}`, `--allow-fs-read=${previous}`, worker], { input: JSON.stringify({ algorithm_id: 'rule', config: defaultConfig, events }), encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(JSON.parse(child.stdout).predictions.length, 10);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('evaluation refuses paths outside its run root before reading arbitrary files', async () => {
  await assert.rejects(evaluateRun(resolve(tmpdir())), /Run must|Invalid run path/);
});

test('worker rejects leaked labels rather than silently consuming them', () => {
  const worker = fileURLToPath(new URL('worker.mjs', import.meta.url));
  const engine = fileURLToPath(new URL('engines.mjs', import.meta.url));
  const legacy = fileURLToPath(new URL('versions/fixed-v1.mjs', import.meta.url));
  const previous = fileURLToPath(new URL('versions/fixed-v2.mjs', import.meta.url));
  const event = generateDataset('leak', { repeats: 1 }).events[0];
  event.truth = true;
  for (const [version, config] of [['fixed-v1', v1Config], ['fixed-v2', legacyConfig], ['fixed-v3', defaultConfig]]) {
    const child = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${worker}`, `--allow-fs-read=${engine}`, `--allow-fs-read=${legacy}`, `--allow-fs-read=${previous}`, worker], { input: JSON.stringify({ algorithm_id: 'rule', rule_version: version, config, events: [event] }), encoding: 'utf8' });
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /forbidden fields/);
  }
});

test('archived v2 exactly reproduces its published development confusion counts', () => {
  const { events, labels } = generateHistoricalDataset('classroom-development-v1');
  const engine = createVersionEngine('fixed-v2', 'rule', legacyConfig);
  const predictions = events.flatMap(event => {
    const result = engine.observe(event);
    return event.phase === 'test' ? [{ algorithm_id: 'rule', event_id: event.event_id, ...result, decision_ms: 0 }] : [];
  });
  const metrics = evaluate(events, labels, predictions)[0].metrics;
  assert.deepEqual([metrics.tp, metrics.fp, metrics.tn, metrics.fn], [385, 77, 1317, 141]);
});

test('capacity observations cannot be counted as detections by the unchanged scorer', () => {
  const events = Array.from({ length: 5 }, (_, offset) => ({
    event_id: `observation-${offset}`, stream_id: 'observed-only', phase: 'test', offset,
    signals: { request_count: 80, concurrency: 2, avg_tokens: 100, failure_ratio: .01, retry_ratio: .01, authorized: true, model_allowed: true, batch_authorized: false },
  }));
  const labels = events.map(event => ({ event_id: event.event_id, scenario: 'slow_growth', truth: true }));
  const engine = createEngine('rule');
  const predictions = events.map(event => ({ algorithm_id: 'rule', event_id: event.event_id, ...engine.observe(event), decision_ms: 0 }));
  assert.ok(predictions.some(row => row.reasons.includes('observation:sustained_pressure')));
  assert.ok(predictions.every(row => row.alert === false));
  const metrics = evaluate(events, labels, predictions)[0].metrics;
  assert.deepEqual([metrics.tp, metrics.fp, metrics.fn, metrics.detected_events], [0, 0, 5, 0]);
});

test('development streams include threshold crossings and benign joint demand and payload growth', () => {
  const { events, parameters } = generateDataset('distribution-regression', { repeats: 24 });
  const growthPeaks = [], normalChanges = [];
  for (const stream of parameters) {
    const rows = events.filter(e => e.stream_id === stream.stream_id && e.phase === 'test');
    if (stream.scenario === 'slow_growth') growthPeaks.push(Math.max(...rows.map(e => e.signals.request_count)));
    if (stream.scenario === 'normal') {
      const first = rows[0].signals, last = rows.at(-1).signals;
      if (last.request_count > first.request_count) normalChanges.push(last.avg_tokens / first.avg_tokens);
    }
  }
  assert.ok(growthPeaks.some(value => value > 100) && growthPeaks.some(value => value < 100));
  assert.ok(normalChanges.some(value => value > 1.5) && normalChanges.some(value => value < 1));
});
