/** Fixed-rule replay validator. It receives observations only, never ground truth. */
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
});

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
  objectWithKeys(config, ['engine_ids', 'rule'], 'config');
  if (!Array.isArray(config.engine_ids) || config.engine_ids.length !== 1 || config.engine_ids[0] !== 'rule') throw new TypeError('config.engine_ids must contain only rule');
  objectWithKeys(config.rule, signalNames, 'config.rule');
  for (const name of signalNames) finiteNumber(config.rule[name], `config.rule.${name}`, Number.MIN_VALUE, name.endsWith('_ratio') ? 1 : Infinity);
  return structuredClone(config);
}

function hardGates(signals) {
  const reasons = [];
  if (!signals.authorized) reasons.push('authorization_denied');
  if (!signals.model_allowed) reasons.push('model_denied');
  // A legitimate batch is a workload property, not permission to bypass request/model authorization.
  return reasons;
}

/** One instance per run. Streams track ordering independently; thresholds never learn from history. */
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
      const stream = previous ?? { phase: null, offset: -1 };
      streams.set(event.stream_id, stream);
      stream.phase = event.phase;
      stream.offset = event.offset;
      eventIds.add(event.event_id);

      const gates = hardGates(event.signals);
      if (gates.length > 0) return { alert: true, score: 1, reasons: gates };

      const reasons = signalNames.filter((name) => event.signals[name] > settings.rule[name]).map((name) => `threshold:${name}`);
      const severity = Math.max(...signalNames.map((name) => event.signals[name] / settings.rule[name]));
      return { alert: reasons.length > 0, score: Math.min(1, severity / 2), reasons };
    },
  };
}
