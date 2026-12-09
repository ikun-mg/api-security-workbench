import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export const scenarioIds = ['normal', 'rule_violation', 'slow_growth', 'retry_outage', 'legitimate_batch'];
export function generateDataset(seed, { repeats = 8, trainWindows = 48, testWindows = 48 } = {}) {
  let counter = 0;
  const random = () => createHash('sha256').update(`${seed}:${counter++}`).digest().readUInt32LE(0) / 2 ** 32;
  const between = (lo, hi) => lo + random() * (hi - lo);
  const opaque = (kind, index) => createHash('sha256').update(`${seed}:${kind}:${index}`).digest('hex').slice(0, 24);
  const events = [], labels = [], parameters = [];
  for (let repeat = 0; repeat < repeats; repeat++) {
    // Shuffled scenario order and opaque identifiers carry no class information.
    const order = scenarioIds.map(id => ({ id, sort: random() })).sort((a, b) => a.sort - b.sort);
    for (const { id: scenario } of order) {
      const streamId = opaque('stream', parameters.length);
      const base = between(12, 28), tokenBase = between(100, 280);
      const start = Math.floor(between(6, 15)), duration = Math.floor(between(17, 28));
      const intensity = between(1.8, 3.5), batchContext = random() < .5;
      const growthIsGradual = random() < .65;
      // Benign demand and payload size can rise together or move independently.
      const demandDrift = between(.15, 2.4), payloadDrift = between(-.25, 1.6);
      parameters.push({ stream_id: streamId, scenario, base, tokenBase, start, duration, intensity, batchContext, growthIsGradual, demandDrift, payloadDrift });
      for (let offset = 0; offset < trainWindows + testWindows; offset++) {
        const phase = offset < trainWindows ? 'train' : 'test';
        const t = offset - trainWindows;
        const active = phase === 'test' && t >= start && t < start + duration;
        const progress = Math.max(0, Math.min(1, (t - start + 1) / duration));
        const signals = { request_count: Math.round(base + between(-2, 2)), concurrency: Math.max(1, Math.round(base / 10 + between(-.5, .5))), avg_tokens: Math.round(tokenBase + between(-10, 10)), failure_ratio: between(0, .03), retry_ratio: between(0, .025), authorized: true, model_allowed: true, batch_authorized: false };
        if (scenario === 'normal' && phase === 'test') {
          // Benign drift: growth shape itself is not an anomaly label.
          const elapsed = Math.max(0, t) / testWindows;
          const drift = 1 + demandDrift * elapsed;
          signals.avg_tokens = Math.round(signals.avg_tokens * (1 + payloadDrift * elapsed));
          signals.request_count = Math.round(signals.request_count * drift);
        }
        if (active && scenario === 'rule_violation') {
          const variant = repeat % 4;
          if (variant === 0) signals.request_count = Math.round(between(110, 170));
          if (variant === 1) signals.concurrency = Math.round(between(12, 18));
          if (variant === 2) signals.authorized = false;
          if (variant === 3) signals.model_allowed = false;
        }
        if (active && scenario === 'slow_growth') {
          const factor = 1 + (growthIsGradual ? progress : 1) * intensity;
          signals.request_count = Math.round(base * factor);
          signals.avg_tokens = Math.round(tokenBase * (1 + progress * intensity * .7));
        }
        if (active && scenario === 'retry_outage') {
          const ramp = Math.min(1, (t - start + 1) / 6);
          signals.failure_ratio = Math.min(.98, between(.4, .9) * ramp);
          signals.retry_ratio = Math.min(.98, between(.3, .85) * ramp);
          signals.request_count = Math.round(base * (1 + ramp * intensity));
        }
        if (active && scenario === 'legitimate_batch') {
          const factor = 1 + (growthIsGradual ? progress : 1) * intensity;
          signals.request_count = Math.round(base * factor + (repeat % 3 === 0 ? 55 : 0));
          signals.avg_tokens = Math.round(tokenBase * (1 + progress * intensity * .7));
          signals.batch_authorized = batchContext;
        }
        const event_id = opaque('event', events.length);
        events.push({ event_id, stream_id: streamId, phase, offset, signals });
        if (phase === 'test') labels.push({ event_id, scenario, truth: active && ['rule_violation', 'slow_growth', 'retry_outage'].includes(scenario) });
      }
    }
  }
  return { events, labels, parameters };
}

// Only the generator process sees the seed and private labels. Engines receive stdin.
if (process.argv[2] === '--out') {
  const root = resolve(process.argv[3]);
  const seed = process.env.EXPERIMENT_DEV_SEED ?? randomBytes(32).toString('hex');
  const { events, labels, parameters } = generateDataset(seed);
  await mkdir(resolve(root, 'private'), { recursive: true, mode: 0o700 });
  await writeFile(resolve(root, 'events.jsonl'), events.map(row => JSON.stringify(row)).join('\n') + '\n', { flag: 'wx' });
  await writeFile(resolve(root, 'private/labels.jsonl'), labels.map(row => JSON.stringify(row)).join('\n') + '\n', { flag: 'wx', mode: 0o600 });
  await writeFile(resolve(root, 'private/generation.json'), JSON.stringify({ seed, parameters }), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ seed_commitment: createHash('sha256').update(seed).digest('hex'), windows: events.length, test_windows: labels.length }));
}
