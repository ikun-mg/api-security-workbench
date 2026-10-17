import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine, createVersionEngine, defaultConfig, legacyConfig, validateEvent } from './versions/fixed-v2.mjs';

function event(offset, signals = {}, options = {}) {
  return {
    event_id: `${options.stream_id ?? 's'}-${options.phase ?? 'test'}-${offset}`,
    stream_id: 's', phase: 'test', offset,
    signals: { request_count: 20, concurrency: 2, avg_tokens: 100, failure_ratio: 0.01, retry_ratio: 0.01, authorized: true, model_allowed: true, batch_authorized: false, ...signals },
    ...options,
  };
}

const moderateFailure = { request_count: 20, failure_ratio: 0.2, retry_ratio: 0.15 };
const growth = { request_count: 60, avg_tokens: 400 };
const observe = (engine, rows) => rows.map((row) => engine.observe(row));
const repeated = (start, size, signals = {}, options = {}) => Array.from({ length: size }, (_, index) => event(start + index, signals, options));

test('version factory preserves the original hard-only rule and identifies v2 explicitly', () => {
  assert.deepEqual(defaultConfig.rule, legacyConfig.rule);
  const rows = repeated(0, 3, { request_count: 80 });
  assert.deepEqual(observe(createVersionEngine('fixed-v1', 'rule'), rows).map((row) => row.alert), [false, false, false]);
  assert.deepEqual(observe(createVersionEngine('fixed-v2', 'rule'), rows).map((row) => row.alert), [false, false, true]);
  assert.throws(() => createVersionEngine('adaptive', 'rule'), /unknown fixed-rule version/);
  assert.throws(() => createEngine('adaptive'), /unknown engine/);
  assert.throws(() => createVersionEngine('fixed-v1', 'rule', defaultConfig), /forbidden/);
  assert.throws(() => createEngine('rule', legacyConfig), /forbidden/);
});

test('hard authorization, models and all original thresholds retain their exact first-window semantics', () => {
  assert.deepEqual(createEngine('rule').observe(event(0, { ...defaultConfig.rule })).reasons, []);
  for (const batch_authorized of [true, false]) {
    for (const [field, reason] of [['authorized', 'authorization_denied'], ['model_allowed', 'model_denied']]) {
      assert.deepEqual(createEngine('rule').observe(event(0, { [field]: false, batch_authorized })), { alert: true, score: 1, reasons: [reason] });
    }
    for (const [field, limit] of Object.entries(defaultConfig.rule)) {
      const result = createEngine('rule').observe(event(0, { [field]: limit + (field.endsWith('_ratio') ? .01 : 1), batch_authorized }));
      assert.equal(result.alert, true, field);
      assert.deepEqual(result.reasons, [`threshold:${field}`]);
    }
  }
});

test('moderate joint retry/failure requires the configured two windows at inclusive boundaries', () => {
  const engine = createEngine('rule');
  assert.equal(engine.observe(event(0, moderateFailure)).alert, false);
  assert.deepEqual(engine.observe(event(1, moderateFailure)).reasons, ['temporal:retry_failure']);
  assert.deepEqual(engine.observe(event(2, moderateFailure)).reasons, ['temporal:retry_failure']);
  for (const signals of [{ failure_ratio: .199 }, { retry_ratio: .149 }, { request_count: 9 }]) {
    assert.ok(observe(createEngine('rule'), repeated(0, 5, { ...moderateFailure, ...signals })).every((row) => !row.alert));
  }
  assert.deepEqual(observe(createEngine('rule'), repeated(0, 2, { ...moderateFailure, request_count: 10 })).map((row) => row.alert), [false, true]);
});

test('low-N failure ratios cannot trigger the moderate rule, while original hard failures remain enforced', () => {
  assert.ok(observe(createEngine('rule'), repeated(0, 6, { request_count: 0, failure_ratio: .5, retry_ratio: .6 })).every((row) => !row.alert));
  assert.deepEqual(createEngine('rule').observe(event(0, { request_count: 0, failure_ratio: .51 })).reasons, ['threshold:failure_ratio']);
});

test('pressure uses the frozen hard rate limit fraction and three consecutive windows', () => {
  assert.deepEqual(observe(createEngine('rule'), repeated(0, 4, { request_count: 80 })).map((row) => row.alert), [false, false, true, true]);
  assert.ok(observe(createEngine('rule'), repeated(0, 10, { request_count: 79 })).every((row) => !row.alert));
  const config = structuredClone(defaultConfig);
  config.rule.request_count = 50;
  assert.deepEqual(observe(createEngine('rule', config), repeated(0, 3, { request_count: 40 })).map((row) => row.alert), [false, false, true]);
});

test('joint growth needs both fixed buffers and two confirmations below every hard cap', () => {
  const rows = [...repeated(0, 6), ...repeated(6, 4, growth)];
  const outputs = observe(createEngine('rule'), rows);
  assert.ok(outputs.slice(0, 9).every((row) => !row.alert));
  assert.deepEqual(outputs[9].reasons, ['temporal:joint_growth']);
  assert.ok(rows.every((row) => Object.entries(defaultConfig.rule).every(([field, limit]) => row.signals[field] <= limit)));
});

test('growth ratio and absolute gain boundaries are independent, inclusive and hand-computable', () => {
  const config = structuredClone(defaultConfig);
  config.temporal.growth_confirm_windows = 1;
  const check = (prior, recent) => observe(createEngine('rule', config), [...repeated(0, 6, prior), ...repeated(6, 3, recent)]).at(-1);
  assert.deepEqual(check({ request_count: 20, avg_tokens: 100 }, { request_count: 28, avg_tokens: 125 }).reasons, ['temporal:joint_growth']);
  assert.equal(check({ request_count: 10, avg_tokens: 100 }, { request_count: 14, avg_tokens: 125 }).alert, false, 'count ratio passes, absolute count gain fails');
  assert.equal(check({ request_count: 30, avg_tokens: 100 }, { request_count: 38, avg_tokens: 125 }).alert, false, 'count gain passes, ratio fails');
  assert.equal(check({ request_count: 20, avg_tokens: 50 }, { request_count: 28, avg_tokens: 70 }).alert, false, 'token ratio passes, absolute token gain fails');
  assert.equal(check({ request_count: 20, avg_tokens: 400 }, { request_count: 28, avg_tokens: 425 }).alert, false, 'token gain passes, ratio fails');
  assert.equal(check({ request_count: 0, avg_tokens: 100 }, { request_count: 28, avg_tokens: 125 }).alert, false, 'no division by a zero count reference');
  assert.equal(check({ request_count: 20, avg_tokens: 0 }, { request_count: 28, avg_tokens: 125 }).alert, false, 'no division by a zero token reference');
});

test('a fixed two-thirds recent-window majority prevents one joint spike from creating repeated confirmations', () => {
  const rows = [...repeated(0, 12), event(12, { request_count: 79, avg_tokens: 900 }), ...repeated(13, 12)];
  assert.ok(observe(createEngine('rule'), rows).every((row) => !row.alert));
  const config = structuredClone(defaultConfig);
  config.temporal.growth_confirm_windows = 1;
  const twoSupport = [...repeated(0, 6), event(6), ...repeated(7, 2, growth)];
  assert.deepEqual(observe(createEngine('rule', config), twoSupport).at(-1).reasons, ['temporal:joint_growth']);
});

test('one-signal growth, small noise and mild healthy drift retain their normal decisions', () => {
  for (const signals of [{ request_count: 60 }, { avg_tokens: 400 }]) {
    assert.ok(observe(createEngine('rule'), [...repeated(0, 6), ...repeated(6, 5, signals)]).every((row) => !row.alert));
  }
  const rows = Array.from({ length: 48 }, (_, index) => event(index, {
    request_count: Math.round(20 * (1 + .35 * index / 48)) + (index % 3 - 1),
    avg_tokens: 100 + index % 5,
  }));
  assert.ok(observe(createEngine('rule'), rows).every((row) => !row.alert));
});

test('healthy approved batches suppress only soft growth/pressure, while unmarked normal batches still expose false positives', () => {
  const batch = [...repeated(0, 6, { batch_authorized: true }), ...repeated(6, 8, { request_count: 90, avg_tokens: 400, batch_authorized: true, failure_ratio: .05, retry_ratio: .05 })];
  assert.ok(observe(createEngine('rule'), batch).every((row) => !row.alert));
  assert.deepEqual(observe(createEngine('rule'), repeated(0, 2, { ...moderateFailure, batch_authorized: true })).at(-1).reasons, ['temporal:retry_failure']);
  assert.deepEqual(observe(createEngine('rule'), repeated(0, 3, { request_count: 80, batch_authorized: true, failure_ratio: .0501 })).at(-1).reasons, ['temporal:sustained_pressure']);
  assert.equal(observe(createEngine('rule'), repeated(0, 3, { request_count: 90 })).at(-1).alert, true, 'unmarked legitimate high pressure remains an acknowledged false-positive risk');
});

test('retry and pressure counters reset on recovery rather than accumulating separated incidents', () => {
  for (const signals of [moderateFailure, { request_count: 80 }]) {
    const engine = createEngine('rule');
    observe(engine, repeated(0, 3, signals));
    assert.equal(engine.observe(event(3)).alert, false);
    assert.equal(engine.observe(event(4, signals)).alert, false);
  }
  const engine = createEngine('rule');
  observe(engine, [...repeated(0, 6), ...repeated(6, 4, growth)]);
  const recovery = observe(engine, repeated(10, 10));
  assert.ok(recovery.slice(3).every((row) => !row.alert), 'rolling growth context clears within its finite buffer; it is not a permanent latch');
});

test('hard rule hits clear soft state and remain the only reasons on those windows', () => {
  for (const signals of [{ authorized: false }, { model_allowed: false }, { request_count: 101 }, { failure_ratio: .51 }]) {
    const engine = createEngine('rule');
    engine.observe(event(0, moderateFailure));
    const hard = engine.observe(event(1, { ...moderateFailure, ...signals }));
    assert.equal(hard.alert, true);
    assert.ok(hard.reasons.every((reason) => !reason.startsWith('temporal:')));
    assert.equal(engine.observe(event(2, moderateFailure)).alert, false);
    assert.deepEqual(engine.observe(event(3, moderateFailure)).reasons, ['temporal:retry_failure']);
  }
});

test('phase transitions, missing offsets and approval context changes reset temporal state', () => {
  const gap = createEngine('rule');
  gap.observe(event(0, moderateFailure));
  assert.equal(gap.observe(event(2, moderateFailure)).alert, false);
  assert.equal(gap.observe(event(3, moderateFailure)).alert, true);

  const phase = createEngine('rule');
  phase.observe(event(0, moderateFailure, { phase: 'train' }));
  assert.equal(phase.observe(event(0, moderateFailure)).alert, false);
  assert.equal(phase.observe(event(1, moderateFailure)).alert, true);

  const context = createEngine('rule');
  context.observe(event(0, moderateFailure));
  assert.equal(context.observe(event(1, { ...moderateFailure, batch_authorized: true })).alert, false);
  assert.equal(context.observe(event(2, { ...moderateFailure, batch_authorized: true })).alert, true);
  assert.equal(context.observe(event(3, moderateFailure)).alert, false);
  assert.equal(context.observe(event(4, moderateFailure)).alert, true);
});

test('approved healthy traffic cannot contaminate later standard growth history', () => {
  const engine = createEngine('rule');
  observe(engine, repeated(0, 8, { batch_authorized: true }));
  const after = observe(engine, repeated(8, 8, growth));
  assert.ok(after.every((row) => !row.alert), 'new context must collect its own complete reference and recent buffers');
  const healthier = createEngine('rule');
  observe(healthier, repeated(0, 2, { request_count: 90, batch_authorized: true, failure_ratio: .06 }));
  assert.equal(healthier.observe(event(2, { request_count: 90, batch_authorized: true })).alert, false);
  assert.equal(healthier.observe(event(3, { request_count: 90, batch_authorized: true, failure_ratio: .06 })).alert, false);
});

test('interleaved stream histories and run counters remain independent', () => {
  const engine = createEngine('rule');
  engine.observe(event(0, moderateFailure, { stream_id: 'a' }));
  engine.observe(event(0, {}, { stream_id: 'b' }));
  assert.equal(engine.observe(event(1, moderateFailure, { stream_id: 'a' })).alert, true);
  assert.equal(engine.observe(event(1, moderateFailure, { stream_id: 'b' })).alert, false);
  assert.equal(engine.observe(event(2, moderateFailure, { stream_id: 'b' })).alert, true);
});

test('invalid, labelled, replayed and reordered inputs are rejected before altering valid state', () => {
  const engine = createEngine('rule');
  engine.observe(event(0, moderateFailure));
  for (const bad of [event(1, { request_count: NaN }), { ...event(1), truth: false }, event(1, { scenario: 'normal' })]) {
    assert.throws(() => engine.observe(bad));
  }
  assert.equal(engine.observe(event(1, moderateFailure)).alert, true);
  assert.throws(() => engine.observe(event(1, moderateFailure)), /duplicate/);
  assert.throws(() => engine.observe({ ...event(0), event_id: 'reordered' }), /strictly increase/);
  assert.throws(() => engine.observe(event(2, {}, { phase: 'train' })), /training cannot follow/);
  const accessor = event(2);
  Object.defineProperty(accessor.signals, 'authorized', { enumerable: true, get() { throw new Error('do not execute accessor'); } });
  assert.throws(() => validateEvent(accessor), /accessors/);
  assert.throws(() => engine.observe(accessor), /accessors/);
});

test('all temporal parameters are bounded, strictly checked and frozen without consuming labels', () => {
  assert.ok(Object.isFrozen(defaultConfig.temporal));
  for (const field of Object.keys(defaultConfig.temporal)) {
    const config = structuredClone(defaultConfig);
    config.temporal[field] = NaN;
    assert.throws(() => createEngine('rule', config), /finite/);
  }
  for (const edit of [{ growth_recent_windows: 1.5 }, { growth_reference_windows: 11 }, { growth_recent_windows: 5, growth_reference_windows: 6 }, { growth_count_ratio: 1 }, { growth_tokens_ratio: 1 }, { retry_min_requests: 1.5 }, { retry_failure_ratio: 1.1 }, { pressure_request_fraction: 0 }]) {
    const config = structuredClone(defaultConfig);
    Object.assign(config.temporal, edit);
    assert.throws(() => createEngine('rule', config));
  }
  assert.throws(() => createEngine('rule', { ...structuredClone(defaultConfig), label: true }), /forbidden/);
  const nested = structuredClone(defaultConfig);
  nested.temporal.truth = true;
  assert.throws(() => createEngine('rule', nested), /forbidden/);
  const getter = structuredClone(defaultConfig);
  Object.defineProperty(getter.temporal, 'growth_recent_windows', { enumerable: true, get() { throw new Error('do not execute config accessor'); } });
  assert.throws(() => createEngine('rule', getter), /accessors/);
  const arrayGetter = structuredClone(defaultConfig);
  Object.defineProperty(arrayGetter.engine_ids, '0', { get() { throw new Error('do not execute array accessor'); } });
  assert.throws(() => createEngine('rule', arrayGetter), /plain data/);
});

test('caller mutations cannot alter copied policy or already-observed rolling signals', () => {
  const config = structuredClone(defaultConfig);
  const engine = createEngine('rule', config);
  const control = createEngine('rule');
  config.temporal.retry_confirm_windows = 10;
  config.rule.failure_ratio = 1;
  const first = event(0, moderateFailure);
  assert.deepEqual(engine.observe(first), control.observe(first));
  first.signals.failure_ratio = 0;
  first.signals.request_count = 10000;
  assert.deepEqual(engine.observe(event(1, moderateFailure)), control.observe(event(1, moderateFailure)));
  const growthEngine = createEngine('rule');
  const growthControl = createEngine('rule');
  for (const row of [...repeated(0, 6), ...repeated(6, 4, growth)]) {
    assert.deepEqual(growthEngine.observe(row), growthControl.observe(row));
    row.signals.request_count = 0;
    row.signals.avg_tokens = 0;
  }
});

test('same observed prefixes give identical decisions for different futures with bounded historical influence', () => {
  const rows = [...repeated(0, 6), ...repeated(6, 4, growth)];
  const left = createEngine('rule'), right = createEngine('rule');
  const prefix = observe(left, rows);
  const saved = structuredClone(prefix);
  assert.deepEqual(prefix, observe(right, rows));
  left.observe(event(10, { request_count: 10000 }));
  right.observe(event(10));
  assert.deepEqual(prefix, saved);

  const long = createEngine('rule'), short = createEngine('rule');
  observe(long, repeated(0, 1000));
  const suffix = [...repeated(1000, 9), ...repeated(1009, 4, growth)];
  assert.deepEqual(observe(long, suffix), observe(short, suffix));
});
