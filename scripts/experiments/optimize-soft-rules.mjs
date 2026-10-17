import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { defaultConfig, v4Config } from './engines.mjs';
import { evaluate, scenarioNames } from './score.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const experimentRoot = resolve(projectRoot, 'reports/experiments');
const sourceRoot = resolve(projectRoot, 'scripts/experiments');
const frozenSources = [
  'optimize-soft-rules.mjs', 'generate.mjs', 'worker.mjs', 'engines.mjs',
  'versions/fixed-v1.mjs', 'versions/fixed-v2.mjs', 'score.mjs',
];
const hash = data => createHash('sha256').update(data).digest('hex');
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const readJsonl = async path => (await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const saveNew = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
function gitMetadata(args) {
  try { return execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return null; }
}

export const candidateDefinitions = Object.freeze([
  Object.freeze({ id: 'v3_baseline', count_ratio: 1.4, tokens_ratio: 1.25 }),
  Object.freeze({ id: 'growth_moderate', count_ratio: 1.3, tokens_ratio: 1.2 }),
  Object.freeze({ id: 'growth_recall_oriented', count_ratio: 1.2, tokens_ratio: 1.1 }),
  Object.freeze({ id: 'growth_conservative', count_ratio: 1.6, tokens_ratio: 1.35 }),
]);

export function buildCandidates() {
  const candidates = candidateDefinitions.map(definition => {
    const config = structuredClone(defaultConfig);
    config.temporal.growth_count_ratio = definition.count_ratio;
    config.temporal.growth_tokens_ratio = definition.tokens_ratio;
    return { id: definition.id, version: 'fixed-v3', config };
  });
  for (const { config } of candidates) {
    assert.deepEqual(config.rule, defaultConfig.rule, 'Hard rule thresholds must remain frozen');
    for (const [key, value] of Object.entries(defaultConfig.temporal)) {
      if (!['growth_count_ratio', 'growth_tokens_ratio'].includes(key)) assert.equal(config.temporal[key], value, `Only growth ratios may vary: ${key}`);
    }
    assert.deepEqual(config.engine_ids, ['rule']);
  }
  return candidates;
}

export function validationCandidates() {
  const selected = buildCandidates().filter(candidate => ['v3_baseline', 'growth_moderate'].includes(candidate.id));
  assert.deepEqual(selected.map(candidate => candidate.id), ['v3_baseline', 'growth_moderate']);
  return selected;
}

export function fixedV4ValidationCandidates() {
  const candidates = [
    { id: 'fixed-v3', version: 'fixed-v3', config: structuredClone(defaultConfig) },
    { id: 'fixed-v4', version: 'fixed-v4', config: structuredClone(v4Config) },
  ];
  assert.deepEqual(candidates.map(candidate => candidate.id), ['fixed-v3', 'fixed-v4']);
  assert.deepEqual(candidates[0].config.rule, candidates[1].config.rule);
  for (const [name, value] of Object.entries(candidates[0].config.temporal)) {
    if (name === 'growth_count_ratio') assert.equal(candidates[1].config.temporal[name], 1.3);
    else if (name === 'growth_tokens_ratio') assert.equal(candidates[1].config.temporal[name], 1.2);
    else assert.equal(candidates[1].config.temporal[name], value, `fixed-v4 changed unrelated parameter ${name}`);
  }
  return candidates;
}

const metricDirections = Object.freeze({ recall: 1, false_positive_rate: -1, precision: 1, event_recall: 1, median_detection_delay_windows: -1 });
export function paretoFrontier(rows) {
  const dominates = (left, right) => {
    let strict = false;
    for (const [metric, direction] of Object.entries(metricDirections)) {
      const a = left.metrics[metric];
      const b = right.metrics[metric];
      if (a === null || b === null || !Number.isFinite(a) || !Number.isFinite(b)) return false;
      const difference = (a - b) * direction;
      if (difference < 0) return false;
      if (difference > 0) strict = true;
    }
    return strict;
  };
  return rows.filter(candidate => !rows.some(other => other !== candidate && dominates(other, candidate))).map(row => row.id);
}

function runChild(args, input, options = {}) {
  const result = spawnSync(process.execPath, args, {
    input, encoding: 'utf8', timeout: options.timeout ?? 30000,
    maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
    env: options.env ?? { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
  });
  assert.equal(result.status, 0, `${args.at(-1)} failed: ${result.stderr}`);
  return result.stdout;
}

async function snapshot(runDir) {
  const sourceHashes = {};
  for (const name of frozenSources) {
    const source = resolve(sourceRoot, name);
    const destination = resolve(runDir, 'frozen', name);
    await mkdir(dirname(destination), { recursive: true });
    const bytes = await readFile(source);
    await writeFile(destination, bytes, { flag: 'wx' });
    sourceHashes[name] = hash(bytes);
  }
  return sourceHashes;
}

async function main(mode = 'search') {
  assert.ok(['search', 'validate-moderate', 'validate-v4'].includes(mode), 'Allowed modes are search, validate-moderate and validate-v4');
  await mkdir(experimentRoot, { recursive: true });
  const validationMode = mode !== 'search';
  const runPrefix = mode === 'validate-v4' ? 'fixed-v4-validation-dev' : mode === 'validate-moderate' ? 'soft-validation-moderate-dev' : 'soft-optimization-dev';
  const runId = `${runPrefix}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(4).toString('hex')}`;
  const runDir = resolve(experimentRoot, runId);
  await mkdir(resolve(runDir, 'frozen'), { recursive: true });
  await mkdir(resolve(runDir, 'private'), { recursive: true, mode: 0o700 });
  const candidates = mode === 'validate-v4' ? fixedV4ValidationCandidates() : validationMode ? validationCandidates() : buildCandidates();
  const datasetCount = validationMode ? 20 : 5;
  const sourceHashes = await snapshot(runDir);
  const gitBase = gitMetadata(['rev-parse', 'HEAD']);
  const seedCommitments = [];
  const datasets = [];
  const freeze = {
    schema_version: 1,
    scope: 'FIXED_RULE_DEVELOPMENT_ONLY',
    mode,
    run_id: runId,
    frozen_at: new Date().toISOString(),
    git_base: gitBase,
    dirty: gitBase === null ? null : Boolean(gitMetadata(['status', '--porcelain'])),
    candidates,
    variable_parameters_only: ['temporal.growth_count_ratio', 'temporal.growth_tokens_ratio'],
    hard_rule: defaultConfig.rule,
    fixed_temporal_parameters: Object.fromEntries(Object.entries(defaultConfig.temporal).filter(([key]) => !['growth_count_ratio', 'growth_tokens_ratio'].includes(key))),
    source_hashes: sourceHashes,
    generator_options: { repeats: 8, trainWindows: 48, testWindows: 48, dataset_count: datasetCount },
    metrics: 'window-confusion-event-delay-v1',
    algorithms: ['rule'],
  };
  await saveNew(resolve(runDir, 'freeze.json'), freeze);
  const freezeHash = hash(await readFile(resolve(runDir, 'freeze.json')));

  // Seeds are generated after the frozen candidate manifest; values stay private.
  for (let index = 0; index < datasetCount; index++) {
    const seed = randomBytes(32).toString('hex');
    const dataDir = resolve(runDir, `dataset-${String(index + 1).padStart(2, '0')}`);
    await mkdir(resolve(dataDir, 'private'), { recursive: true, mode: 0o700 });
    const output = runChild([resolve(dataDir, '../frozen/generate.mjs'), '--out', dataDir], '', {
      env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', EXPERIMENT_DEV_SEED: seed },
    });
    const generated = JSON.parse(output);
    seedCommitments.push(generated.seed_commitment);
    datasets.push({ index: index + 1, directory: dataDir, ...generated, events_sha256: hash(await readFile(resolve(dataDir, 'events.jsonl'))), labels_sha256: hash(await readFile(resolve(dataDir, 'private/labels.jsonl'))) });
    await writeFile(resolve(dataDir, 'private/seed.txt'), `${seed}\n`, { flag: 'wx', mode: 0o600 });
  }
  await saveNew(resolve(runDir, 'private/datasets.json'), datasets.map(({ directory, ...row }) => ({ directory: directory.slice(runDir.length + 1), ...row, seed_commitment: seedCommitments[row.index - 1] })));

  const worker = resolve(runDir, 'frozen/worker.mjs');
  const engine = resolve(runDir, 'frozen/engines.mjs');
  const v1 = resolve(runDir, 'frozen/versions/fixed-v1.mjs');
  const v2 = resolve(runDir, 'frozen/versions/fixed-v2.mjs');
  const allEvents = [];
  const predictionMap = new Map(candidates.map(candidate => [candidate.id, []]));
  const inputHashes = new Set();
  for (const dataset of datasets) {
    const events = await readJsonl(resolve(dataset.directory, 'events.jsonl'));
    allEvents.push(...events);
    const eventInput = JSON.stringify(events);
    inputHashes.add(hash(eventInput));
    for (const candidate of candidates) {
      const stdout = runChild([
        '--permission', `--allow-fs-read=${worker}`, `--allow-fs-read=${engine}`,
        `--allow-fs-read=${v1}`, `--allow-fs-read=${v2}`, worker,
      ], JSON.stringify({ algorithm_id: 'rule', rule_version: candidate.version ?? 'fixed-v3', config: candidate.config, events }), { maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
      const output = JSON.parse(stdout);
      assert.equal(output.rule_version, candidate.version ?? 'fixed-v3');
      assert.equal(output.input_sha256, hash(eventInput));
      assert.equal(output.predictions.length, events.filter(event => event.phase === 'test').length);
      assert.ok(output.predictions.every(row => row.algorithm_id === 'rule'));
      predictionMap.get(candidate.id).push(output.predictions);
      const outPath = resolve(runDir, 'private', `${candidate.id}-dataset-${String(dataset.index).padStart(2, '0')}-predictions.json`);
      await saveNew(outPath, { candidate_id: candidate.id, dataset_index: dataset.index, input_sha256: output.input_sha256, predictions: output.predictions });
    }
  }

  // No private label file is read until every candidate prediction is durable and hashed.
  const predictionHashes = {};
  for (const candidate of candidates) {
    const parts = [];
    for (const dataset of datasets) {
      const path = resolve(runDir, 'private', `${candidate.id}-dataset-${String(dataset.index).padStart(2, '0')}-predictions.json`);
      parts.push({ path: path.slice(runDir.length + 1), sha256: hash(await readFile(path)) });
    }
    predictionHashes[candidate.id] = parts;
  }
  assert.equal(inputHashes.size, datasets.length);
  await saveNew(resolve(runDir, 'private/predictions-complete.json'), {
    completed_at: new Date().toISOString(), freeze_sha256: freezeHash,
    dataset_input_sha256: [...inputHashes].sort(), predictions: predictionHashes,
  });

  const labelsByDataset = new Map();
  const labels = [];
  for (const dataset of datasets) {
    const privateLabels = await readJsonl(resolve(dataset.directory, 'private/labels.jsonl'));
    labelsByDataset.set(dataset.index, privateLabels);
    labels.push(...privateLabels);
  }
  const scored = candidates.map(candidate => {
    const rows = evaluate(allEvents, labels, predictionMap.get(candidate.id).flat());
    assert.equal(rows.length, 1);
    const row = rows[0];
    return {
      id: candidate.id,
      version: candidate.version ?? 'fixed-v3',
      config: { growth_count_ratio: candidate.config.temporal.growth_count_ratio, growth_tokens_ratio: candidate.config.temporal.growth_tokens_ratio },
      metrics: row.metrics,
      by_scenario: row.by_scenario.map(scenario => ({ scenario: scenario.scenario, name: scenarioNames[scenario.scenario], metrics: scenario.metrics })),
    };
  });
  const perDataset = validationMode ? datasets.map(dataset => {
    const events = readJsonl(resolve(dataset.directory, 'events.jsonl'));
    return events.then(datasetEvents => {
      const datasetLabels = labelsByDataset.get(dataset.index);
      const predictionsByCandidate = candidates.map(candidate => ({
        id: candidate.id,
        result: evaluate(datasetEvents, datasetLabels, predictionMap.get(candidate.id)[dataset.index - 1])[0],
      }));
      const baselineId = mode === 'validate-v4' ? 'fixed-v3' : 'v3_baseline';
      const candidateId = mode === 'validate-v4' ? 'fixed-v4' : 'growth_moderate';
      const baseline = predictionsByCandidate.find(row => row.id === baselineId).result;
      const candidate = predictionsByCandidate.find(row => row.id === candidateId).result;
      return {
        dataset_index: dataset.index,
        baseline: baseline.metrics,
        candidate: candidate.metrics,
        delta: Object.fromEntries(['recall', 'false_positive_rate', 'precision', 'event_recall', 'median_detection_delay_windows'].map(metric => [metric,
          baseline.metrics[metric] === null || candidate.metrics[metric] === null ? null : candidate.metrics[metric] - baseline.metrics[metric],
        ])),
        scenarios: Object.fromEntries(candidate.by_scenario.map(scenario => {
          const baselineScenario = baseline.by_scenario.find(row => row.scenario === scenario.scenario);
          return [scenario.scenario, {
            baseline: baselineScenario.metrics,
            candidate: scenario.metrics,
          }];
        })),
      };
    });
  }) : [];
  const seedComparisons = await Promise.all(perDataset);
  const summary = {
    schema_version: 1,
    scope: 'FIXED_RULE_DEVELOPMENT_ONLY',
    run_id: runId,
    evaluated_at: new Date().toISOString(),
    mode,
    dataset_count: datasets.length,
    streams_per_dataset: 40,
    input_hashes_verified: inputHashes.size === datasets.length,
    predictions_committed_before_reveal: true,
    one_method: 'rule',
    pareto_metrics: metricDirections,
    pareto_frontier: paretoFrontier(scored),
    candidates: scored,
    ...(validationMode ? {
      seed_comparisons: seedComparisons,
      seed_direction_counts: {
        recall_improved: seedComparisons.filter(row => row.delta.recall > 0).length,
        false_positive_rate_increased: seedComparisons.filter(row => row.delta.false_positive_rate > 0).length,
        precision_improved: seedComparisons.filter(row => row.delta.precision > 0).length,
        event_recall_improved: seedComparisons.filter(row => row.delta.event_recall > 0).length,
        median_delay_increased: seedComparisons.filter(row => row.delta.median_detection_delay_windows > 0).length,
      },
    } : {}),
    limitations: [
      '所有数据均为本轮新生成并已揭盲的合成开发数据，不是正式隐藏测试、独立验证或真实 API 调用。',
      '候选比较只运行预先冻结的固定规则版本/配置，不构成训练、自适应算法或普遍最优证明。',
      '硬规则、授权/模型门槛、重试规则、事件保持、动作策略和正确标签均未改变。',
      '不同数据种子的指标汇总不能替代独立人员保管标签和跨组复现。',
    ],
  };
  await saveNew(resolve(runDir, 'private/summary.json'), summary);
  if (mode === 'search') {
    const publicSummary = {
      schema_version: 1,
      scope: summary.scope,
      run_id: summary.run_id,
      evaluated_at: summary.evaluated_at,
      mode: summary.mode,
      dataset_count: summary.dataset_count,
      streams_per_dataset: summary.streams_per_dataset,
      input_hashes_verified: summary.input_hashes_verified,
      predictions_committed_before_reveal: summary.predictions_committed_before_reveal,
      one_method: summary.one_method,
      pareto_frontier: summary.pareto_frontier,
      candidates: summary.candidates,
      limitations: summary.limitations,
      freeze_sha256: freezeHash,
    };
    await saveNew(resolve(runDir, 'public-summary.json'), publicSummary);
  }
  console.log(JSON.stringify({ run_id: runId, summary_path: resolve(runDir, 'private/summary.json'), summary_sha256: hash(await readFile(resolve(runDir, 'private/summary.json'))), freeze_sha256: freezeHash, prediction_candidates: candidates.length, dataset_count: datasets.length, pareto_frontier: summary.pareto_frontier }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv[2] ?? 'search');
