import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine, createVersionEngine, defaultConfig, legacyConfig, v1Config, v4Config } from './engines.mjs';
import { createEngine as createV2Engine } from './versions/fixed-v2.mjs';

function event(offset, signals = {}, options = {}) {
  return {
    event_id: `${options.stream_id ?? 's'}-${options.phase ?? 'test'}-${offset}`,
    stream_id: 's', phase: 'test', offset,
    signals: { request_count: 20, concurrency: 2, avg_tokens: 100, failure_ratio: .01, retry_ratio: .01, authorized: true, model_allowed: true, batch_authorized: false, ...signals },
    ...options,
  };
}

const repeated = (start, size, signals = {}, options = {}) => Array.from({ length: size }, (_, index) => event(start + index, signals, options));
const observe = (engine, rows) => rows.map((row) => engine.observe(row));
const growth = { request_count: 60, avg_tokens: 400 };
const moderate = { failure_ratio: .2, retry_ratio: .15 };
const entryRows = (signals = growth, options = {}) => [...repeated(0, 6, {}, options), ...repeated(6, 4, signals, options)];

test('fixed rules expose versioned configs while v3 and v4 preserve every hard and non-growth parameter', () => {
  assert.deepEqual(v1Config.rule, legacyConfig.rule);
  assert.deepEqual(legacyConfig.rule, defaultConfig.rule);
  const v2Temporal = { ...defaultConfig.temporal };
  delete v2Temporal.growth_hold_windows;
  assert.deepEqual(v2Temporal, legacyConfig.temporal);
  assert.equal(defaultConfig.temporal.growth_hold_windows, 12);
  assert.ok(Object.isFrozen(defaultConfig.temporal));
  assert.deepEqual(v4Config.rule, defaultConfig.rule);
  for (const [name, value] of Object.entries(defaultConfig.temporal)) {
    if (name === 'growth_count_ratio') assert.equal(v4Config.temporal[name], 1.3);
    else if (name === 'growth_tokens_ratio') assert.equal(v4Config.temporal[name], 1.2);
    else assert.equal(v4Config.temporal[name], value, `v4 changed unrelated parameter ${name}`);
  }
  assert.ok(Object.isFrozen(v4Config.temporal));
  for (const [version, config] of [['fixed-v1', v1Config], ['fixed-v2', legacyConfig], ['fixed-v3', defaultConfig], ['fixed-v4', v4Config]]) {
    assert.equal(createVersionEngine(version, 'rule', config).observe(event(0)).alert, false);
  }
  const rows = repeated(0, 3, { request_count: 80 });
  assert.equal(observe(createVersionEngine('fixed-v1', 'rule'), rows).at(-1).alert, false);
  assert.equal(observe(createVersionEngine('fixed-v2', 'rule'), rows).at(-1).alert, true);
  assert.deepEqual(observe(createVersionEngine('fixed-v3', 'rule'), rows).at(-1).reasons, ['observation:sustained_pressure']);
  const moderateGrowth = [...repeated(0, 6, { avg_tokens: 200 }), ...repeated(6, 4, { request_count: 28, avg_tokens: 245 })];
  assert.equal(observe(createVersionEngine('fixed-v3', 'rule'), moderateGrowth).at(-1).alert, false);
  assert.deepEqual(observe(createVersionEngine('fixed-v4', 'rule'), moderateGrowth).at(-1).reasons, ['temporal:joint_growth']);
  assert.throws(() => createVersionEngine('adaptive', 'rule'), /unknown fixed-rule version/);
  assert.throws(() => createVersionEngine('fixed-v2', 'rule', defaultConfig), /forbidden/);
  assert.throws(() => createEngine('rule', legacyConfig), /forbidden/);
});

test('pure pressure is an observation, not an alert or an inflated alert score', () => {
  const outputs = observe(createEngine('rule'), repeated(0, 4, { request_count: 80 }));
  assert.ok(outputs.every((row) => !row.alert));
  assert.deepEqual(outputs[1].reasons, []);
  assert.deepEqual(outputs[2], { alert: false, score: .4, reasons: ['observation:sustained_pressure'] });
  assert.deepEqual(outputs[3], outputs[2]);
  assert.deepEqual(Object.keys(outputs[2]), ['alert', 'score', 'reasons']);
  assert.ok(observe(createEngine('rule'), repeated(0, 5, { request_count: 79 })).every((row) => row.reasons.length === 0));
});

test('pressure observations can accompany an independent retry/failure alert', () => {
  const outputs = observe(createEngine('rule'), repeated(0, 3, { request_count: 80, ...moderate }));
  assert.equal(outputs[0].alert, false);
  assert.deepEqual(outputs[1].reasons, ['temporal:retry_failure']);
  assert.deepEqual(outputs[2].reasons, ['temporal:retry_failure', 'observation:sustained_pressure']);
  assert.equal(outputs[2].alert, true);
});

test('a first growth alert fixes a finite episode and subsequent elevated windows use the hold reason', () => {
  const engine = createEngine('rule');
  const initial = observe(engine, entryRows());
  assert.ok(initial.slice(0, 9).every((row) => !row.alert));
  assert.deepEqual(initial[9].reasons, ['temporal:joint_growth']);
  assert.deepEqual(engine.observe(event(10, growth)).reasons, ['temporal:growth_hold']);
  assert.deepEqual(engine.observe(event(11, growth)).reasons, ['temporal:growth_hold']);
});

test('the first candidate anchor remains unchanged during confirmation and the episode', () => {
  const engine = createEngine('rule');
  observe(engine, [...repeated(0, 6), ...repeated(6, 3, growth)]);
  const minimum = { request_count: 28, avg_tokens: 125 };
  // The initial anchor is 20/100. A rolling, contaminated anchor at the second
  // confirmation would reject this exact 1.4/+8 and 1.25/+25 boundary.
  assert.deepEqual(engine.observe(event(9, minimum)).reasons, ['temporal:joint_growth']);
  for (let offset = 10; offset <= 20; offset++) {
    assert.deepEqual(engine.observe(event(offset, minimum)).reasons, ['temporal:growth_hold']);
  }
});

test('entry requires the current window itself, preventing two old spikes from alerting after recovery', () => {
  const rows = [...repeated(0, 6), ...repeated(6, 2, growth), ...repeated(8, 6)];
  assert.ok(observe(createEngine('rule'), rows).every((row) => !row.alert));
  const broken = createEngine('rule');
  observe(broken, [...repeated(0, 6), ...repeated(6, 3, growth)]);
  assert.equal(broken.observe(event(9)).alert, false);
  assert.ok(observe(broken, repeated(10, 5, { request_count: 28, avg_tokens: 125 })).every((row) => !row.alert), 'broken confirmation must discard its original candidate anchor');
});

test('hold stops on the first failed current ratio or absolute-gain condition', () => {
  for (const signals of [{ request_count: 27, avg_tokens: 400 }, { request_count: 60, avg_tokens: 124 }, { request_count: 20, avg_tokens: 100 }]) {
    const engine = createEngine('rule');
    observe(engine, entryRows());
    assert.deepEqual(engine.observe(event(10, signals)).reasons, []);
    assert.equal(engine.observe(event(11, { request_count: 28, avg_tokens: 125 })).alert, false, 'recovery discards the old anchor and cannot immediately re-enter');
  }
});

test('the episode lasts exactly 12 windows including entry, then cannot auto-renew on a flat plateau', () => {
  const engine = createEngine('rule');
  const outputs = [...observe(engine, entryRows()), ...observe(engine, repeated(10, 30, growth))];
  const alerts = outputs.filter((row) => row.alert);
  assert.equal(alerts.length, 12);
  assert.deepEqual(outputs[9].reasons, ['temporal:joint_growth']);
  for (let offset = 10; offset <= 20; offset++) assert.deepEqual(outputs[offset].reasons, ['temporal:growth_hold']);
  assert.equal(outputs[21].alert, false);
  assert.ok(outputs.slice(21).every((row) => !row.alert), 'the same sustained plateau cannot renew the episode without fresh evidence');
});

test('custom fixed TTLs retain inclusive boundaries and expiry cannot re-enter on the same window', () => {
  const config = structuredClone(defaultConfig);
  config.temporal.growth_hold_windows = 1;
  const engine = createEngine('rule', config);
  const initial = observe(engine, entryRows());
  assert.equal(initial.at(-1).alert, true);
  assert.equal(engine.observe(event(10, growth)).alert, false);
  assert.ok(observe(engine, repeated(11, 10, growth)).every((row) => !row.alert));
});

test('growth recovery preserves independent retry confirmation and pressure observations', () => {
  const retry = createEngine('rule');
  observe(retry, entryRows());
  assert.deepEqual(retry.observe(event(10, { ...growth, ...moderate })).reasons, ['temporal:growth_hold']);
  assert.deepEqual(retry.observe(event(11, moderate)).reasons, ['temporal:retry_failure'], 'growth recovery cannot discard the previous moderate failure');

  const pressure = createEngine('rule');
  observe(pressure, entryRows({ request_count: 90, avg_tokens: 400 }));
  assert.deepEqual(pressure.observe(event(10, { request_count: 90, avg_tokens: 100 })), { alert: false, score: .45, reasons: ['observation:sustained_pressure'] });
});

test('TTL expiry preserves concurrent retry confirmation and ongoing pressure observations', () => {
  const engine = createEngine('rule');
  observe(engine, entryRows({ request_count: 90, avg_tokens: 400 }));
  observe(engine, repeated(10, 10, { request_count: 90, avg_tokens: 400 }));
  assert.deepEqual(engine.observe(event(20, { request_count: 90, avg_tokens: 400, ...moderate })).reasons, ['temporal:growth_hold', 'observation:sustained_pressure']);
  assert.deepEqual(engine.observe(event(21, { request_count: 90, avg_tokens: 400, ...moderate })).reasons, ['temporal:retry_failure', 'observation:sustained_pressure']);
});

test('phase, gap and batch-context transitions clear episode and every soft counter', () => {
  const gap = createEngine('rule');
  observe(gap, entryRows());
  assert.equal(gap.observe(event(11, growth)).alert, false);

  const phase = createEngine('rule');
  observe(phase, entryRows(growth, { phase: 'train' }));
  assert.equal(phase.observe(event(0, growth)).alert, false);

  const batch = createEngine('rule');
  observe(batch, entryRows());
  assert.equal(batch.observe(event(10, { ...growth, batch_authorized: true })).alert, false);
  assert.equal(batch.observe(event(11, growth)).alert, false);

  const health = createEngine('rule');
  observe(health, entryRows({ ...growth, batch_authorized: true, failure_ratio: .06 }));
  assert.equal(health.observe(event(10, { ...growth, batch_authorized: true })).alert, false);
  assert.equal(health.observe(event(11, { ...growth, batch_authorized: true, failure_ratio: .06 })).alert, false);
});

test('hard authorization, model, quota and upstream failure rules interrupt holds with unchanged decisions', () => {
  for (const signals of [{ authorized: false }, { model_allowed: false }, { request_count: 101 }, { concurrency: 11 }, { avg_tokens: 10001 }, { failure_ratio: .51 }, { retry_ratio: .61 }]) {
    const engine = createEngine('rule');
    observe(engine, entryRows());
    const row = event(10, { ...growth, ...signals });
    assert.deepEqual(engine.observe(row), createV2Engine('rule').observe(row));
    assert.equal(engine.observe(event(11, growth)).alert, false, 'a hard interruption clears the episode');
  }
});

test('healthy batch context never bypasses hard security rules or the unchanged retry combination', () => {
  for (const signals of [{ authorized: false }, { model_allowed: false }, { request_count: 101 }, { concurrency: 11 }, { failure_ratio: .51 }]) {
    const row = event(0, { ...signals, batch_authorized: true });
    assert.deepEqual(createEngine('rule').observe(row), createV2Engine('rule').observe(row));
  }
  assert.ok(observe(createEngine('rule'), repeated(0, 15, { request_count: 90, avg_tokens: 400, batch_authorized: true })).every((row) => !row.alert));
  const failure = observe(createEngine('rule'), repeated(0, 3, { request_count: 10, ...moderate, batch_authorized: true }));
  assert.deepEqual(failure.map((row) => row.alert), [false, true, true]);
  assert.ok(observe(createEngine('rule'), repeated(0, 4, { request_count: 9, ...moderate })).every((row) => !row.alert));
});

test('single spikes and one-signal growth cannot start or hold an episode', () => {
  const spike = [...repeated(0, 9), event(9, { request_count: 79, avg_tokens: 900 }), ...repeated(10, 10)];
  assert.ok(observe(createEngine('rule'), spike).every((row) => !row.alert));
  for (const signals of [{ request_count: 60 }, { avg_tokens: 400 }]) {
    assert.ok(observe(createEngine('rule'), [...repeated(0, 6), ...repeated(6, 15, signals)]).every((row) => !row.alert));
  }
});

test('matching unmarked benign and malicious observations remain indistinguishable and expose the same alert tradeoff', () => {
  const benign = [...entryRows(), ...repeated(10, 11, growth)];
  const malicious = structuredClone(benign);
  const benignOutput = observe(createEngine('rule'), benign);
  const maliciousOutput = observe(createEngine('rule'), malicious);
  assert.deepEqual(benignOutput, maliciousOutput);
  assert.equal(benignOutput.filter((row) => row.alert).length, 12, 'an identical unmarked legal batch would also produce these alerts; labels cannot change a decision');
});

test('episode anchors are independent across interleaved streams and cannot be mutated by callers', () => {
  const engine = createEngine('rule');
  for (const row of entryRows(growth, { stream_id: 'a' })) {
    engine.observe(row);
    engine.observe(event(row.offset, {}, { stream_id: 'b' }));
    row.signals.request_count = 1;
    row.signals.avg_tokens = 1;
  }
  assert.deepEqual(engine.observe(event(10, { request_count: 28, avg_tokens: 125 }, { stream_id: 'a' })).reasons, ['temporal:growth_hold']);
  assert.equal(engine.observe(event(10, growth, { stream_id: 'b' })).alert, false);
});

test('invalid, duplicate and label-bearing events cannot advance, end or contaminate an episode', () => {
  const engine = createEngine('rule');
  observe(engine, entryRows());
  for (const row of [{ ...event(10), truth: false }, event(10, { label: true }), event(10, { request_count: NaN })]) {
    assert.throws(() => engine.observe(row));
  }
  const valid = event(10, growth);
  assert.deepEqual(engine.observe(valid).reasons, ['temporal:growth_hold']);
  assert.throws(() => engine.observe(valid), /duplicate/);
  assert.deepEqual(engine.observe(event(11, growth)).reasons, ['temporal:growth_hold']);
});

test('hold configuration validation and policy copies prevent undeclared or mutable episode behavior', () => {
  for (const invalid of [0, -1, 1.5, 13, NaN, Infinity, '12']) {
    const config = structuredClone(defaultConfig);
    config.temporal.growth_hold_windows = invalid;
    assert.throws(() => createEngine('rule', config));
  }
  const config = structuredClone(defaultConfig);
  const engine = createEngine('rule', config);
  config.temporal.growth_hold_windows = 1;
  observe(engine, entryRows());
  assert.deepEqual(engine.observe(event(10, growth)).reasons, ['temporal:growth_hold']);
  const extra = structuredClone(defaultConfig);
  extra.temporal.truth = true;
  assert.throws(() => createEngine('rule', extra), /forbidden/);
});

test('episode decisions remain causal and already-issued results do not depend on future observations', () => {
  const rows = [...entryRows(), ...repeated(10, 3, growth)];
  const left = createEngine('rule'), right = createEngine('rule');
  const prefix = observe(left, rows);
  const saved = structuredClone(prefix);
  assert.deepEqual(observe(right, rows), saved);
  left.observe(event(13));
  right.observe(event(13, { request_count: 101 }));
  assert.deepEqual(prefix, saved);
});
