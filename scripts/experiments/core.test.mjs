import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine, defaultConfig, engineNames, validateEvent } from './versions/fixed-v1.mjs';
import { evaluate } from './score.mjs';

function event(offset, signals = {}, options = {}) {
  return {
    event_id: `${options.stream_id ?? 's'}-${options.phase ?? 'test'}-${offset}`,
    stream_id: 's', phase: 'test', offset,
    signals: { request_count: 20, concurrency: 2, avg_tokens: 300, failure_ratio: 0.01, retry_ratio: 0.01, authorized: true, model_allowed: true, batch_authorized: false, ...signals },
    ...options,
  };
}

function prediction(row, alert, decisionMs = 1, algorithmId = 'test-algorithm') {
  return { algorithm_id: algorithmId, event_id: row.event_id, alert, score: alert ? 1 : 0, reasons: [], decision_ms: decisionMs };
}

test('observation schema blocks labels, scenario and nested leakage before state is touched', () => {
  for (const forbidden of ['truth', 'label', 'scenario', 'expected', 'metadata']) {
    assert.throws(() => validateEvent({ ...event(0), [forbidden]: false }), /forbidden/);
    assert.throws(() => validateEvent(event(0, { [forbidden]: true })), /forbidden/);
  }
  assert.throws(() => validateEvent(event(0, { request_count: NaN })), /finite/);
  assert.throws(() => validateEvent(event(0, { failure_ratio: 1.1 })), /finite/);
  assert.throws(() => validateEvent(event(0, { concurrency: 1.5 })), /integer/);
  assert.throws(() => validateEvent(event(-1)), /finite/);
  assert.throws(() => validateEvent(event(0, { authorized: 'true' })), /boolean/);
  const accessor = event(0);
  Object.defineProperty(accessor, 'phase', { get() { throw new Error('getter must never run'); }, enumerable: true });
  assert.throws(() => validateEvent(accessor), /accessors/);
});

test('fixed rules enforce authorization/model gates from the first window in both phases and authorized batches', () => {
  for (const phase of ['train', 'test']) {
    const engine = createEngine('rule');
    assert.deepEqual(engine.observe(event(0, { authorized: false, batch_authorized: true }, { phase })), { alert: true, score: 1, reasons: ['authorization_denied'] });
    assert.deepEqual(engine.observe(event(1, { model_allowed: false, batch_authorized: true }, { phase })).reasons, ['model_denied']);
    assert.deepEqual(engine.observe(event(2, { authorized: false, model_allowed: false, batch_authorized: true }, { phase })).reasons, ['authorization_denied', 'model_denied']);
  }
});

test('fixed rules allow equality at every threshold and alert when any individual limit is exceeded', () => {
  const engine = createEngine('rule');
  assert.equal(engine.observe(event(0, { ...defaultConfig.rule })).alert, false);
  let offset = 1;
  for (const [name, threshold] of Object.entries(defaultConfig.rule)) {
    const result = engine.observe(event(offset++, { [name]: threshold + (name.endsWith('_ratio') ? 0.01 : 1) }));
    assert.equal(result.alert, true, name);
    assert.deepEqual(result.reasons, [`threshold:${name}`]);
    assert.ok(result.score >= 0 && result.score <= 1);
  }
  assert.equal(engine.observe(event(offset, { request_count: 10000 })).score, 1);
});

test('fixed rules expose missed gradual growth while all observations remain below configured limits', () => {
  const rule = createEngine('rule');
  for (let i = 0; i < 80; i++) {
    const row = event(i, { request_count: 20 + i });
    assert.equal(rule.observe(row).alert, false);
  }
  const miss = event(80, { request_count: 99 });
  const output = rule.observe(miss);
  const result = evaluate([miss], [{ event_id: miss.event_id, scenario: 'slow_growth', truth: true }], [prediction(miss, output.alert)])[0];
  assert.equal(result.metrics.fn, 1);
  assert.equal(result.metrics.recall, 0);
});

test('authorized legitimate batches do not bypass thresholds and their false positives remain visible in scoring', () => {
  const row = event(0, { request_count: 101, concurrency: 11, batch_authorized: true });
  const output = createEngine('rule').observe(row);
  assert.equal(output.alert, true);
  assert.deepEqual(output.reasons, ['threshold:request_count', 'threshold:concurrency']);
  const result = evaluate([row], [{ event_id: row.event_id, scenario: 'legitimate_batch', truth: false }], [prediction(row, output.alert)])[0];
  assert.equal(result.metrics.fp, 1);
  assert.equal(result.metrics.false_positive_rate, 1);
});

test('interleaved streams retain separate ordering and fixed thresholds never learn from prior traffic', () => {
  const engine = createEngine('rule');
  assert.equal(engine.observe(event(0, { request_count: 1000 }, { stream_id: 'a' })).alert, true);
  assert.equal(engine.observe(event(10, { request_count: 1000 }, { phase: 'train', stream_id: 'b' })).alert, true);
  assert.equal(engine.observe(event(1, {}, { stream_id: 'a' })).alert, false);
  assert.equal(engine.observe(event(0, {}, { stream_id: 'b' })).alert, false);
  assert.equal(createEngine('rule').observe(event(0, { request_count: 1000 })).alert, true);
  for (let i = 2; i < 60; i++) assert.equal(engine.observe(event(i, { request_count: 101 }, { stream_id: 'a' })).alert, true);
  assert.equal(engine.observe(event(60, { request_count: 100 }, { stream_id: 'a' })).alert, false);
});

test('only fixed rules are available and validated frozen configuration is copied at engine creation', () => {
  assert.deepEqual(defaultConfig.engine_ids, ['rule']);
  assert.deepEqual(engineNames, { rule: '固定规则回放验证' });
  const config = structuredClone(defaultConfig);
  const engine = createEngine('rule', config);
  config.rule.request_count = 100000;
  assert.equal(engine.observe(event(0, { request_count: 101 })).alert, true);
  assert.ok(Object.isFrozen(defaultConfig));
  assert.ok(Object.isFrozen(defaultConfig.rule));
  assert.ok(Object.isFrozen(defaultConfig.engine_ids));
  assert.throws(() => createEngine('unknown'), /unknown/);
  assert.throws(() => createEngine('rule', { ...structuredClone(defaultConfig), truth: true }), /forbidden/);
  assert.throws(() => createEngine('rule', { engine_ids: ['rule'] }), /forbidden/);
  for (const ids of [[], ['unknown'], ['rule', 'rule'], 'rule']) {
    assert.throws(() => createEngine('rule', { ...structuredClone(defaultConfig), engine_ids: ids }), /only rule/);
  }
  for (const invalid of [0, -1, NaN, Infinity, '100']) {
    const invalidConfig = structuredClone(defaultConfig);
    invalidConfig.rule.request_count = invalid;
    assert.throws(() => createEngine('rule', invalidConfig), /finite/);
  }
  const invalidRatio = structuredClone(defaultConfig);
  invalidRatio.rule.failure_ratio = 1.01;
  assert.throws(() => createEngine('rule', invalidRatio), /finite/);
  const extraRuleField = structuredClone(defaultConfig);
  extraRuleField.rule.label = false;
  assert.throws(() => createEngine('rule', extraRuleField), /forbidden/);
});

test('event ordering, replay and train-after-test errors are explicit', () => {
  const engine = createEngine('rule');
  engine.observe(event(10, {}, { phase: 'train' }));
  assert.throws(() => engine.observe(event(10, {}, { phase: 'train' })), /duplicate/);
  engine.observe(event(0)); // Phase-local offsets may reset for test.
  assert.throws(() => engine.observe(event(1, {}, { phase: 'train' })), /training cannot follow/);
  assert.throws(() => engine.observe(event(0, {}, { event_id: 'another-id' })), /strictly increase/);
});

test('hand-counted confusion matrix, denominators, p95 and detection delay', () => {
  const rows = [event(0), event(1), event(2), event(3), event(4), event(5, {}, { stream_id: 'miss' })];
  const truth = [false, false, true, true, true, true];
  const alerts = [false, true, false, true, true, false];
  const labels = rows.map((row, index) => ({ event_id: row.event_id, scenario: index < 2 ? 'normal' : 'slow_growth', truth: truth[index] }));
  const predictions = rows.map((row, index) => prediction(row, alerts[index], index + 1));
  const result = evaluate(rows, labels, predictions)[0];
  assert.deepEqual(result.metrics, { tp: 2, fp: 1, tn: 1, fn: 2, recall: 0.5, false_positive_rate: 0.5, precision: 2 / 3, p95_decision_ms: 6, event_recall: 0.5, anomalous_events: 2, detected_events: 1, missed_events: 1, median_detection_delay_windows: 1 });
  assert.equal(result.by_scenario.find((row) => row.scenario === 'normal').metrics.recall, null);
  assert.equal(result.by_scenario.find((row) => row.scenario === 'slow_growth').metrics.false_positive_rate, null);
});

test('training cannot improve test metrics and no-positive/no-alert denominators stay null', () => {
  const training = event(0, {}, { phase: 'train' });
  const row = event(0);
  const result = evaluate([training, row], [{ event_id: row.event_id, scenario: 'normal', truth: false }], [prediction(row, false)])[0].metrics;
  assert.deepEqual(result, { tp: 0, fp: 0, tn: 1, fn: 0, recall: null, false_positive_rate: 0, precision: null, p95_decision_ms: 1, event_recall: null, anomalous_events: 0, detected_events: 0, missed_events: 0, median_detection_delay_windows: null });
  assert.throws(() => evaluate([training, row], [{ event_id: row.event_id, scenario: 'normal', truth: false }, { event_id: training.event_id, scenario: 'normal', truth: false }], [prediction(row, false)]), /unknown test label/);
});

test('scoring rejects missing, duplicate, extra and malformed label/prediction rows', () => {
  const row = event(0);
  const label = { event_id: row.event_id, scenario: 'normal', truth: false };
  const output = prediction(row, false);
  assert.throws(() => evaluate([row, row], [label], [output]), /duplicate event/);
  assert.throws(() => evaluate([row], [], [output]), /missing labels/);
  assert.throws(() => evaluate([row], [label, label], [output]), /duplicate label/);
  assert.throws(() => evaluate([row], [{ ...label, event_id: 'extra' }], [output]), /unknown test label/);
  assert.throws(() => evaluate([row], [label], []), /missing predictions/);
  assert.throws(() => evaluate([row], [label], [output, output]), /duplicate prediction/);
  assert.throws(() => evaluate([row], [label], [{ ...output, event_id: 'extra' }]), /unknown prediction/);
  assert.throws(() => evaluate([row, event(1)], [label, { ...label, event_id: event(1).event_id }], [output]), /missing predictions/);
  assert.throws(() => evaluate([row], [label], [{ ...output, decision_ms: Infinity }]), /finite/);
  assert.throws(() => evaluate([row], [{ ...label, scenario: 'unknown' }], [output]), /unknown scenario/);
  assert.throws(() => evaluate([row], [{ ...label, truth: 'false' }], [output]), /boolean/);
});

test('multiple algorithms score independently against the same hidden labels', () => {
  const rows = [event(0), event(1)];
  const labels = [{ event_id: rows[0].event_id, scenario: 'normal', truth: false }, { event_id: rows[1].event_id, scenario: 'slow_growth', truth: true }];
  const result = evaluate(rows, labels, [prediction(rows[0], false, 1, 'a'), prediction(rows[1], true, 1, 'a'), prediction(rows[0], true, 1, 'b'), prediction(rows[1], false, 1, 'b')]);
  assert.equal(result[0].metrics.recall, 1);
  assert.equal(result[0].metrics.false_positive_rate, 0);
  assert.equal(result[1].metrics.recall, 0);
  assert.equal(result[1].metrics.false_positive_rate, 1);
  assert.equal(result[1].metrics.median_detection_delay_windows, null);
});

test('detection delay uses window offsets across missing windows and exposes its detected denominator', () => {
  const rows = [event(10), event(20), event(30, {}, { stream_id: 'missed-stream' })];
  const labels = rows.map((row) => ({ event_id: row.event_id, scenario: 'slow_growth', truth: true }));
  const result = evaluate(rows, labels, rows.map((row, index) => prediction(row, index === 1)))[0].metrics;
  assert.equal(result.median_detection_delay_windows, 10);
  assert.equal(result.anomalous_events, 2);
  assert.equal(result.detected_events, 1);
  assert.equal(result.missed_events, 1);
  assert.equal(result.event_recall, 0.5);
});

test('streaming predictions for a fixed prefix are independent of future observations', () => {
  for (const id of defaultConfig.engine_ids) {
    const left = createEngine(id);
    const right = createEngine(id);
    const prefix = Array.from({ length: 6 }, (_, index) => event(index, { request_count: 20 + index }));
    const leftPrefix = prefix.map((row) => left.observe(row));
    const stableCopy = structuredClone(leftPrefix);
    left.observe(event(6, { request_count: 10000, failure_ratio: 1, retry_ratio: 1 }));
    assert.deepEqual(leftPrefix, stableCopy, 'future processing cannot mutate issued decisions');
    const rightPrefix = prefix.map((row) => right.observe(row));
    right.observe(event(6));
    assert.deepEqual(leftPrefix, rightPrefix, 'same observed prefix yields identical decisions for distinct futures');
  }
});
