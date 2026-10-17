/** Frozen, deterministic fixed rules. Observations never contain ground truth. */
import { createEngine as createV1Engine, defaultConfig as frozenV1Config } from './versions/fixed-v1.mjs';
import { createEngine as createV2Engine, defaultConfig as frozenV2Config } from './versions/fixed-v2.mjs';

export const engineNames = Object.freeze({
  rule: '固定规则回放验证',
});

const signalNames = ['request_count', 'concurrency', 'avg_tokens', 'failure_ratio', 'retry_ratio'];
const gateNames = ['authorized', 'model_allowed', 'batch_authorized'];

function freeze(value) {
  for (const child of Object.values(value)) if (child && typeof child === 'object') freeze(child);
  return Object.freeze(value);
}

export const defaultConfig = freeze({
  engine_ids: ['rule'],
  rule: { request_count: 100, concurrency: 10, avg_tokens: 10000, failure_ratio: 0.5, retry_ratio: 0.6 },
  temporal: {
    growth_recent_windows: 3,
    growth_reference_windows: 6,
    growth_count_ratio: 1.4,
    growth_count_gain: 8,
    growth_tokens_ratio: 1.25,
    growth_tokens_gain: 25,
    growth_confirm_windows: 2,
    growth_hold_windows: 12,
    retry_min_requests: 10,
    retry_failure_ratio: 0.2,
    retry_retry_ratio: 0.15,
    retry_confirm_windows: 2,
    pressure_request_fraction: 0.8,
    pressure_confirm_windows: 3,
    batch_healthy_failure_ratio: 0.05,
    batch_healthy_retry_ratio: 0.05,
  },
});

export const v1Config = frozenV1Config;
export const legacyConfig = frozenV2Config;
const fixedV4Settings = structuredClone(defaultConfig);
fixedV4Settings.temporal.growth_count_ratio = 1.3;
fixedV4Settings.temporal.growth_tokens_ratio = 1.2;
export const v4Config = freeze(fixedV4Settings);

function objectWithKeys(value, expected, location) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${location} must be an object`);
  const actual = Reflect.ownKeys(value);
  if (actual.length !== expected.length || actual.some((key) => typeof key !== 'string' || !expected.includes(key))) {
    throw new TypeError(`${location} contains missing or forbidden fields; expected ${expected.join(', ')}`);
  }
  if (actual.some((key) => !('value' in Object.getOwnPropertyDescriptor(value, key)))) {
    throw new TypeError(`${location} must contain plain data, not accessors`);
  }
}

function finiteNumber(value, name, min = 0, max = Infinity) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new TypeError(`${name} must be a finite number between ${min} and ${max}`);
  }
}

function id(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 256) throw new TypeError(`${name} must be a nonempty identifier`);
}

/** Deliberately strict: scenario, truth, labels, metadata and nested extra fields cannot enter a detector. */
export function validateEvent(event) {
  objectWithKeys(event, ['event_id', 'stream_id', 'phase', 'offset', 'signals'], 'event');
  id(event.event_id, 'event_id');
  id(event.stream_id, 'stream_id');
  if (!['train', 'test'].includes(event.phase)) throw new TypeError('phase must be train or test');
  finiteNumber(event.offset, 'offset');
  if (!Number.isSafeInteger(event.offset)) throw new TypeError('offset must be a safe integer');
  objectWithKeys(event.signals, [...signalNames, ...gateNames], 'signals');
  for (const name of signalNames) finiteNumber(event.signals[name], `signals.${name}`, 0, name.endsWith('_ratio') ? 1 : Infinity);
  for (const name of ['request_count', 'concurrency']) {
    if (!Number.isSafeInteger(event.signals[name])) throw new TypeError(`signals.${name} must be a safe integer`);
  }
  for (const name of gateNames) if (typeof event.signals[name] !== 'boolean') throw new TypeError(`signals.${name} must be boolean`);
  return event;
}

function copyConfig(config) {
  objectWithKeys(config, ['engine_ids', 'rule', 'temporal'], 'config');
  if (!Array.isArray(config.engine_ids) || config.engine_ids.length !== 1) throw new TypeError('config.engine_ids must contain only rule');
  const engineDescriptor = Object.getOwnPropertyDescriptor(config.engine_ids, '0');
  if (!engineDescriptor || !('value' in engineDescriptor) || engineDescriptor.value !== 'rule'
    || Reflect.ownKeys(config.engine_ids).some((key) => key !== '0' && key !== 'length')) throw new TypeError('config.engine_ids must contain only rule as plain data');
  objectWithKeys(config.rule, signalNames, 'config.rule');
  for (const name of signalNames) finiteNumber(config.rule[name], `config.rule.${name}`, Number.MIN_VALUE, name.endsWith('_ratio') ? 1 : Infinity);
  const keys = Object.keys(defaultConfig.temporal);
  objectWithKeys(config.temporal, keys, 'config.temporal');
  for (const name of keys) {
    const fraction = name === 'pressure_request_fraction' || name.startsWith('retry_') && name.endsWith('_ratio') || name.startsWith('batch_healthy_');
    finiteNumber(config.temporal[name], `config.temporal.${name}`, name.startsWith('batch_healthy_') ? 0 : Number.MIN_VALUE, fraction ? 1 : Infinity);
    if (name.endsWith('_windows')) {
      const maximum = name === 'growth_hold_windows' ? 12 : 10;
      if (!Number.isSafeInteger(config.temporal[name]) || config.temporal[name] > maximum) throw new TypeError(`config.temporal.${name} must be an integer between 1 and ${maximum}`);
    }
  }
  if (config.temporal.growth_recent_windows + config.temporal.growth_reference_windows > 10) throw new TypeError('growth history cannot exceed 10 windows');
  for (const name of ['growth_count_ratio', 'growth_tokens_ratio']) {
    if (config.temporal[name] <= 1) throw new TypeError(`config.temporal.${name} must exceed 1`);
  }
  if (!Number.isSafeInteger(config.temporal.retry_min_requests)) throw new TypeError('config.temporal.retry_min_requests must be a safe integer');
  return structuredClone(config);
}

function hardGates(signals) {
  const reasons = [];
  if (!signals.authorized) reasons.push('authorization_denied');
  if (!signals.model_allowed) reasons.push('model_denied');
  // A legitimate batch is a workload property, not permission to bypass request/model authorization.
  return reasons;
}

function clearGrowth(stream) {
  stream.history = [];
  stream.growthRun = 0;
  stream.growthAnchor = null;
  stream.growthEpisode = null;
}

function clearTemporal(stream) {
  clearGrowth(stream);
  stream.retryRun = 0;
  stream.pressureRun = 0;
}

function mean(rows, name) {
  return rows.reduce((sum, row) => sum + row[name], 0) / rows.length;
}

function growthReference(history, settings) {
  const size = settings.growth_reference_windows + settings.growth_recent_windows;
  if (history.length < size) return null;
  const prior = history.slice(0, settings.growth_reference_windows);
  return { request_count: mean(prior, 'request_count'), avg_tokens: mean(prior, 'avg_tokens') };
}

function supportsGrowth(count, tokens, anchor, settings) {
  return anchor !== null && anchor.request_count > 0 && anchor.avg_tokens > 0
    && count / anchor.request_count >= settings.growth_count_ratio
    && count - anchor.request_count >= settings.growth_count_gain
    && tokens / anchor.avg_tokens >= settings.growth_tokens_ratio
    && tokens - anchor.avg_tokens >= settings.growth_tokens_gain;
}

function jointGrowth(history, anchor, settings) {
  if (history.length < settings.growth_reference_windows + settings.growth_recent_windows) return false;
  const recent = history.slice(-settings.growth_recent_windows);
  const currentCount = mean(recent, 'request_count');
  const currentTokens = mean(recent, 'avg_tokens');
  // Overlapping means must not count one spike as sustained growth. A fixed
  // two-thirds majority of recent windows must independently support the rule.
  const supportCount = recent.filter((row) => supportsGrowth(row.request_count, row.avg_tokens, anchor, settings)).length;
  return supportsGrowth(currentCount, currentTokens, anchor, settings)
    && supportCount >= Math.ceil(settings.growth_recent_windows * 2 / 3);
}

function observeGrowth(stream, signals, settings, healthyBatch) {
  if (stream.growthEpisode) {
    const episode = stream.growthEpisode;
    if (!healthyBatch && episode.windows < settings.growth_hold_windows
      && supportsGrowth(signals.request_count, signals.avg_tokens, episode.anchor, settings)) {
      episode.windows++;
      return 'temporal:growth_hold';
    }
    // Expiry/recovery discards the old trend instead of immediately re-entering
    // from its stale windows. Retry and capacity observations remain independent.
    clearGrowth(stream);
    return null;
  }
  const anchor = stream.growthAnchor ?? growthReference(stream.history, settings);
  const candidate = !healthyBatch
    && supportsGrowth(signals.request_count, signals.avg_tokens, anchor, settings)
    && jointGrowth(stream.history, anchor, settings);
  if (!candidate) {
    stream.growthRun = 0;
    stream.growthAnchor = null;
    return null;
  }
  // The first candidate fixes the preceding six-window anchor. Confirmation
  // and the finite episode never refit it to incoming observations.
  stream.growthAnchor ??= anchor;
  stream.growthRun++;
  if (stream.growthRun < settings.growth_confirm_windows) return null;
  stream.growthEpisode = { anchor: stream.growthAnchor, windows: 1 };
  stream.growthRun = 0;
  stream.growthAnchor = null;
  return 'temporal:joint_growth';
}

/** Rolling buffers evaluate fixed formulae; neither phase fits or adjusts policy parameters. */
export function createEngine(engineId, config = defaultConfig) {
  if (!Object.hasOwn(engineNames, engineId)) throw new TypeError(`unknown engine: ${engineId}`);
  const settings = copyConfig(config);
  const streams = new Map();
  const eventIds = new Set();
  return {
    observe(event) {
      validateEvent(event);
      if (eventIds.has(event.event_id)) throw new TypeError(`duplicate event_id: ${event.event_id}`);
      const previous = streams.get(event.stream_id);
      if (previous?.phase === 'test' && event.phase === 'train') throw new TypeError('training cannot follow test observations');
      if (previous?.phase === event.phase && event.offset <= previous.offset) throw new TypeError('stream offsets must strictly increase within a phase');
      const healthyBatch = event.signals.batch_authorized
        && event.signals.failure_ratio <= settings.temporal.batch_healthy_failure_ratio
        && event.signals.retry_ratio <= settings.temporal.batch_healthy_retry_ratio;
      const batchContext = healthyBatch ? 'approved_healthy' : event.signals.batch_authorized ? 'approved_unhealthy' : 'standard';
      const stream = previous ?? { phase: null, offset: -1, batchContext: null };
      if (!previous || previous.phase !== event.phase || event.offset !== previous.offset + 1 || previous.batchContext !== batchContext) clearTemporal(stream);
      streams.set(event.stream_id, stream);
      stream.phase = event.phase;
      stream.offset = event.offset;
      stream.batchContext = batchContext;
      eventIds.add(event.event_id);

      const gates = hardGates(event.signals);
      if (gates.length > 0) {
        clearTemporal(stream);
        return { alert: true, score: 1, reasons: gates };
      }

      const reasons = signalNames.filter((name) => event.signals[name] > settings.rule[name]).map((name) => `threshold:${name}`);
      const severity = Math.max(...signalNames.map((name) => event.signals[name] / settings.rule[name]));
      const hardScore = Math.min(1, severity / 2);
      if (reasons.length > 0) {
        clearTemporal(stream);
        return { alert: true, score: hardScore, reasons };
      }

      // Copy only measured signals; callers cannot mutate already-observed history.
      stream.history.push({ request_count: event.signals.request_count, avg_tokens: event.signals.avg_tokens });
      const historyLimit = settings.temporal.growth_reference_windows + settings.temporal.growth_recent_windows;
      if (stream.history.length > historyLimit) stream.history.shift();
      const growthReason = observeGrowth(stream, event.signals, settings.temporal, healthyBatch);
      const retry = event.signals.request_count >= settings.temporal.retry_min_requests
        && event.signals.failure_ratio >= settings.temporal.retry_failure_ratio
        && event.signals.retry_ratio >= settings.temporal.retry_retry_ratio;
      const pressure = !healthyBatch && event.signals.request_count >= settings.rule.request_count * settings.temporal.pressure_request_fraction;
      stream.retryRun = retry ? Math.min(settings.temporal.retry_confirm_windows, stream.retryRun + 1) : 0;
      stream.pressureRun = pressure ? Math.min(settings.temporal.pressure_confirm_windows, stream.pressureRun + 1) : 0;
      if (stream.retryRun >= settings.temporal.retry_confirm_windows) reasons.push('temporal:retry_failure');
      if (growthReason) reasons.push(growthReason);
      const alert = reasons.length > 0;
      if (stream.pressureRun >= settings.temporal.pressure_confirm_windows) reasons.push('observation:sustained_pressure');
      return { alert, score: Math.max(hardScore, alert ? 0.75 : 0), reasons };
    },
  };
}

export function createVersionEngine(version, engineId, config = version === 'fixed-v1' ? v1Config : version === 'fixed-v2' ? legacyConfig : version === 'fixed-v4' ? v4Config : defaultConfig) {
  if (version === 'fixed-v1') return createV1Engine(engineId, config);
  if (version === 'fixed-v2') return createV2Engine(engineId, config);
  if (version === 'fixed-v3' || version === 'fixed-v4') return createEngine(engineId, config);
  throw new TypeError(`unknown fixed-rule version: ${version}`);
}
