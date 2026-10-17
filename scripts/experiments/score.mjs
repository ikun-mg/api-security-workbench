import { validateEvent } from './engines.mjs';

export const scenarioNames = Object.freeze({
  normal: '正常调用',
  rule_violation: '明确违反规则',
  slow_growth: '缓慢增长等行为异常',
  retry_outage: '重试风暴和上游故障',
  legitimate_batch: '合法批量任务等正常业务变化',
});

function exactKeys(row, keys, description) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || Reflect.ownKeys(row).length !== keys.length || Reflect.ownKeys(row).some((key) => !keys.includes(key))) {
    throw new TypeError(`${description} has unexpected or missing fields`);
  }
}

function finiteNonnegative(value, description) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new TypeError(`${description} must be finite and nonnegative`);
}

const divide = (numerator, denominator) => denominator > 0 ? numerator / denominator : null;
const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

function metrics(rows) {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  const streams = new Map();
  for (const row of rows) {
    if (row.truth) row.prediction.alert ? tp++ : fn++;
    else row.prediction.alert ? fp++ : tn++;
    if (!streams.has(row.event.stream_id)) streams.set(row.event.stream_id, []);
    streams.get(row.event.stream_id).push(row);
  }
  let anomalousStreams = 0;
  let detectedStreams = 0;
  const delays = [];
  for (const stream of streams.values()) {
    stream.sort((a, b) => a.event.offset - b.event.offset);
    const onset = stream.findIndex((row) => row.truth);
    if (onset < 0) continue;
    anomalousStreams += 1;
    const firstHit = stream.findIndex((row, index) => index >= onset && row.truth && row.prediction.alert);
    if (firstHit >= 0) {
      detectedStreams += 1;
      delays.push(stream[firstHit].event.offset - stream[onset].event.offset);
    }
  }
  const times = rows.map((row) => row.prediction.decision_ms).sort((a, b) => a - b);
  return {
    tp, fp, tn, fn,
    recall: divide(tp, tp + fn),
    false_positive_rate: divide(fp, fp + tn),
    precision: divide(tp, tp + fp),
    p95_decision_ms: times.length ? times[Math.ceil(times.length * 0.95) - 1] : null,
    event_recall: divide(detectedStreams, anomalousStreams),
    anomalous_events: anomalousStreams,
    detected_events: detectedStreams,
    missed_events: anomalousStreams - detectedStreams,
    median_detection_delay_windows: median(delays),
  };
}

/** Score only the sealed test partition; missing, duplicate and extra rows are errors. */
export function evaluate(events, labels, predictions) {
  if (![events, labels, predictions].every(Array.isArray)) throw new TypeError('events, labels and predictions must be arrays');
  const ids = new Set();
  const eventById = new Map();
  const offsets = new Set();
  for (const event of events) {
    validateEvent(event);
    if (ids.has(event.event_id)) throw new TypeError(`duplicate event_id: ${event.event_id}`);
    ids.add(event.event_id);
    const offsetKey = JSON.stringify([event.stream_id, event.phase, event.offset]);
    if (offsets.has(offsetKey)) throw new TypeError('duplicate stream window offset');
    offsets.add(offsetKey);
    if (event.phase === 'test') eventById.set(event.event_id, event);
  }
  const labelById = new Map();
  for (const label of labels) {
    exactKeys(label, ['event_id', 'scenario', 'truth'], 'label');
    if (!eventById.has(label.event_id)) throw new TypeError(`unknown test label event_id: ${label.event_id}`);
    if (labelById.has(label.event_id)) throw new TypeError(`duplicate label: ${label.event_id}`);
    if (!Object.hasOwn(scenarioNames, label.scenario)) throw new TypeError(`unknown scenario: ${label.scenario}`);
    if (typeof label.truth !== 'boolean') throw new TypeError('label truth must be boolean');
    labelById.set(label.event_id, label);
  }
  if (labelById.size !== eventById.size) throw new TypeError('missing labels for test events');

  const algorithms = new Map();
  for (const prediction of predictions) {
    exactKeys(prediction, ['algorithm_id', 'event_id', 'alert', 'score', 'reasons', 'decision_ms'], 'prediction');
    if (typeof prediction.algorithm_id !== 'string' || prediction.algorithm_id.trim().length === 0) throw new TypeError('algorithm_id must be a nonempty identifier');
    if (!eventById.has(prediction.event_id)) throw new TypeError(`unknown prediction event_id: ${prediction.event_id}`);
    if (typeof prediction.alert !== 'boolean') throw new TypeError('prediction alert must be boolean');
    finiteNonnegative(prediction.score, 'prediction score');
    finiteNonnegative(prediction.decision_ms, 'decision_ms');
    if (!Array.isArray(prediction.reasons) || prediction.reasons.some((reason) => typeof reason !== 'string')) throw new TypeError('prediction reasons must be strings');
    if (!algorithms.has(prediction.algorithm_id)) algorithms.set(prediction.algorithm_id, new Map());
    const algorithm = algorithms.get(prediction.algorithm_id);
    if (algorithm.has(prediction.event_id)) throw new TypeError(`duplicate prediction: ${prediction.algorithm_id}/${prediction.event_id}`);
    algorithm.set(prediction.event_id, prediction);
  }
  if (eventById.size > 0 && algorithms.size === 0) throw new TypeError('missing predictions for test events');
  return [...algorithms.entries()].map(([algorithmId, algorithm]) => {
    if (algorithm.size !== eventById.size) throw new TypeError(`missing predictions for algorithm: ${algorithmId}`);
    const rows = [...eventById.values()].map((event) => ({ event, ...labelById.get(event.event_id), prediction: algorithm.get(event.event_id) }));
    return {
      id: algorithmId,
      metrics: metrics(rows),
      by_scenario: Object.entries(scenarioNames).map(([scenario, name]) => ({
        scenario, name, metrics: metrics(rows.filter((row) => row.scenario === scenario)),
      })),
    };
  });
}
