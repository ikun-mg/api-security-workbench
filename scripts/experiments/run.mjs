import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { defaultConfig, legacyConfig, v4Config, engineNames } from './engines.mjs';
import { evaluate, scenarioNames } from './score.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const root = resolve(projectRoot, 'reports/experiments');
const sources = ['engines.mjs', 'versions/fixed-v1.mjs', 'versions/fixed-v2.mjs', 'worker.mjs', 'generate.mjs', 'score.mjs', 'run.mjs'];
const digest = data => createHash('sha256').update(data).digest('hex');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const jsonl = async path => (await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const save = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
function versionSpec(mode) {
  if (mode === 'sealed_candidate_test') return {
    current: 'fixed-v4', baseline: 'fixed-v3', currentConfig: v4Config, baselineConfig: defaultConfig,
  };
  return { current: 'fixed-v3', baseline: 'fixed-v2', currentConfig: defaultConfig, baselineConfig: legacyConfig };
}
function predictionFile(version) {
  return version === 'fixed-v3' ? 'predictions-rule.json' : `predictions-rule-${version.slice('fixed-'.length)}.json`;
}
async function sourceHashes() {
  return Object.fromEntries(await Promise.all(sources.map(async name => [name, digest(await readFile(new URL(name, import.meta.url)))])));
}
function confinedRun(path) {
  const target = resolve(path), rel = relative(root, target);
  assert.ok(rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !resolve(rel).startsWith('\\\\'), 'Run must be a child of reports/experiments');
  assert.ok(!rel.includes(':') && !rel.startsWith(sep), 'Invalid run path');
  return target;
}
async function createRun(mode, developerSeed = 'classroom-development-v1') {
  await mkdir(root, { recursive: true });
  const runId = `${mode}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const dir = resolve(root, runId);
  await mkdir(dir);
  await mkdir(resolve(dir, 'frozen'));
  const snapshots = {};
  for (const name of sources) {
    const bytes = await readFile(new URL(name, import.meta.url));
    await mkdir(dirname(resolve(dir, 'frozen', name)), { recursive: true });
    await writeFile(resolve(dir, 'frozen', name), bytes, { flag: 'wx' });
    snapshots[name] = digest(bytes);
  }
  const gitBase = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' }).trim();
  const dirty = Boolean(execFileSync('git', ['status', '--porcelain'], { cwd: projectRoot, encoding: 'utf8' }).trim());
  assert.deepEqual(await sourceHashes(), snapshots, 'Source changed while freezing');
  const spec = versionSpec(mode);
  const freeze = { schema_version: 2, scope: 'FIXED_RULE_ONLY', run_id: runId, mode, frozen_at: new Date().toISOString(), git_base: gitBase, dirty, sources: snapshots, config: spec.currentConfig, baseline_config: spec.baselineConfig, versions: { current: spec.current, baseline: spec.baseline }, feature_schema: 'window-v1', metrics_version: 'window-confusion-event-delay-v1', implementations: { rule: 'reference' } };
  await save(resolve(dir, 'freeze.json'), freeze);
  // Freeze is durably recorded before spawning the generator. Never print hidden seed/parameters.
  const generated = spawnSync(process.execPath, [resolve(dir, 'frozen/generate.mjs'), '--out', dir], {
    encoding: 'utf8', timeout: 30000,
    env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', ...(mode !== 'sealed_test' ? { EXPERIMENT_DEV_SEED: developerSeed } : {}) },
  });
  assert.equal(generated.status, 0, generated.stderr);
  const generation = JSON.parse(generated.stdout);
  const manifest = { ...generation, run_id: runId, mode, generated_at: new Date().toISOString(), freeze_sha256: digest(await readFile(resolve(dir, 'freeze.json'))), dataset_sha256: digest(await readFile(resolve(dir, 'events.jsonl'))), labels_sha256: digest(await readFile(resolve(dir, 'private/labels.jsonl'))) };
  await save(resolve(dir, 'manifest.json'), manifest);
  return dir;
}
export async function evaluateRun(dir, publish = false) {
  dir = confinedRun(dir);
  assert.equal(await realpath(dir), dir, 'Symlinked run directories are not allowed');
  const requestedFreeze = await json(resolve(dir, 'freeze.json'));
  assert.ok(!publish || ['development_demo', 'development_validation'].includes(requestedFreeze.mode), 'Sealed reports cannot be published');
  await save(resolve(dir, 'evaluation-started.json'), { started_at: new Date().toISOString() });
  const freeze = requestedFreeze;
  assert.equal(freeze.schema_version, 2, 'Only fixed-rule schema 2 runs are supported');
  assert.equal(freeze.scope, 'FIXED_RULE_ONLY');
  const manifest = await json(resolve(dir, 'manifest.json'));
  assert.equal(digest(await readFile(resolve(dir, 'freeze.json'))), manifest.freeze_sha256, 'Freeze manifest changed');
  assert.deepEqual(await sourceHashes(), freeze.sources, 'Frozen source changed; generate a new holdout');
  for (const name of sources) assert.equal(digest(await readFile(resolve(dir, 'frozen', name))), freeze.sources[name], 'Frozen snapshot changed');
  const spec = versionSpec(freeze.mode);
  assert.deepEqual(freeze.config, spec.currentConfig, 'Frozen config changed');
  assert.deepEqual(freeze.baseline_config, spec.baselineConfig, 'Frozen baseline config changed');
  assert.deepEqual(freeze.versions, { current: spec.current, baseline: spec.baseline }, 'Frozen version pair changed');
  assert.equal(digest(await readFile(resolve(dir, 'events.jsonl'))), manifest.dataset_sha256, 'Dataset changed');
  assert.equal(digest(await readFile(resolve(dir, 'private/labels.jsonl'))), manifest.labels_sha256, 'Labels changed');
  assert.ok(Date.parse(freeze.frozen_at) <= Date.parse(manifest.generated_at));
  const events = await jsonl(resolve(dir, 'events.jsonl'));
  const allowed = ['worker.mjs', 'engines.mjs', 'versions/fixed-v1.mjs', 'versions/fixed-v2.mjs'].map(name => resolve(dir, 'frozen', name));
  const outputs = new Map(), hashes = [], predictionHashes = {};
  for (const [version, config] of [
    [freeze.versions.baseline, freeze.baseline_config],
    [freeze.versions.current, freeze.config],
  ]) {
    const id = 'rule';
    const child = spawnSync(process.execPath, ['--permission', ...allowed.map(path => `--allow-fs-read=${path}`), allowed[0]], {
      input: JSON.stringify({ algorithm_id: id, rule_version: version, config, events }), encoding: 'utf8', timeout: 30000, maxBuffer: 20 * 1024 * 1024,
      env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
    });
    assert.equal(child.status, 0, `Engine ${id} failed: ${child.stderr}`);
    const output = JSON.parse(child.stdout);
    assert.equal(output.rule_version, version);
    assert.equal(output.input_sha256, digest(JSON.stringify(events)));
    assert.ok(Array.isArray(output.predictions) && output.predictions.length === events.filter(event => event.phase === 'test').length);
    assert.ok(output.predictions.every(row => row.algorithm_id === id), 'Unexpected algorithm ID');
    hashes.push(output.input_sha256);
    outputs.set(version, output.predictions);
    await save(resolve(dir, predictionFile(version)), output);
    predictionHashes[version] = digest(await readFile(resolve(dir, predictionFile(version))));
  }
  assert.deepEqual(Object.keys(predictionHashes).sort(), [freeze.versions.baseline, freeze.versions.current].sort());
  await save(resolve(dir, 'predictions-complete.json'), { completed_at: new Date().toISOString(), hashes: predictionHashes });
  // Both versions receive identical unlabeled input; decode truth only after BOTH predictions are committed.
  const labels = await jsonl(resolve(dir, 'private/labels.jsonl'));
  const predictions = outputs.get(freeze.versions.current);
  const scores = evaluate(events, labels, predictions);
  const baseline = evaluate(events, labels, outputs.get(freeze.versions.baseline))[0];
  const normalizedScenarios = rows => rows.map(row => ({ ...row, id: row.scenario, windows: labels.filter(label => label.scenario === row.scenario).length }));
  const lookup = new Map(labels.map(label => [label.event_id, label]));
  const decisions = new Map();
  for (const prediction of predictions) {
    if (!decisions.has(prediction.event_id)) decisions.set(prediction.event_id, []);
    decisions.get(prediction.event_id).push(prediction);
  }
  const report = {
    schema_version: 2, scope: 'FIXED_RULE_ONLY', run_id: freeze.run_id, created_at: new Date().toISOString(), mode: freeze.mode,
    source: 'SYNTHETIC_OFFLINE_REPLAY', dataset_sha256: manifest.dataset_sha256, freeze_sha256: manifest.freeze_sha256, seed_commitment: manifest.seed_commitment,
    algorithms: scores.map(score => ({ ...score, name: engineNames[score.id], implementation: 'reference', source_sha256: freeze.sources['engines.mjs'], by_scenario: normalizedScenarios(score.by_scenario), policy: { version: freeze.versions.current, config_sha256: digest(JSON.stringify(freeze.config)), thresholds: freeze.config.rule, temporal: freeze.config.temporal, priority: ['authorization/model', 'hard_threshold', 'retry_combination', 'growth/pressure'] } })),
    version_comparison: { baseline: { version: freeze.versions.baseline, source_sha256: freeze.sources['engines.mjs'], config_sha256: digest(JSON.stringify(freeze.baseline_config)), metrics: baseline.metrics, by_scenario: normalizedScenarios(baseline.by_scenario) }, candidate_version: freeze.versions.current, same_dataset_sha256: manifest.dataset_sha256, predictions_committed_before_reveal: true },
    timeline: events.filter(event => event.phase === 'test').map(event => ({ ...event, scenario: lookup.get(event.event_id).scenario, truth: lookup.get(event.event_id).truth, decisions: decisions.get(event.event_id) })),
    scenario_names: scenarioNames,
    integrity: { input_hash_verified: hashes.length === 2 && hashes.every(hash => hash === digest(JSON.stringify(events))), labels_isolated: true, algorithm_frozen_before_generation: true },
    limitations: [
      '本项目只验证固定规则；本次离线回放不表示实际网关执行过全部请求或已产生线上拦截效果。',
      '开发演示已公开结果与标签；正式隐藏测试需新冻结、新种子，并由独立人保管和揭盲。',
      '合成的一分钟统计窗口，不是实际付费 API 流量；不表示线上拦截效果或费用损失。',
      '时序规则参数固定、不训练；增长事件只在固定参考和当前证据成立时有限保持，低幅未触发异常仍可能漏报，未标记合法增长也可能误报。',
      '纯容量观察不计正式告警或检出；异常窗口只收到观察提示时仍计漏报。批量上下文不能豁免硬规则。',
      `${freeze.versions.baseline}/${freeze.versions.current}仅为固定规则版本回归，不是与队友方法的比较；本机开发者可访问私有数据，不能替代第三方独立保管、揭盲或教师验收。`,
      '上游故障属于运行异常，不直接证明恶意；失败率和 Token 用量是窗口完成后才知道的特征。',
      '本机权限受限子进程隔离标签；本地管理员仍可访问文件，哈希不等于独立盲测签署。',
    ],
  };
  await save(resolve(dir, 'report.json'), report);
  await save(resolve(dir, 'reveal.json'), { revealed_at: new Date().toISOString(), status: 'REVEALED', report_sha256: digest(await readFile(resolve(dir, 'report.json'))), prediction_hashes: predictionHashes });
  if (publish) {
    const publishDir = resolve(projectRoot, 'apps/web/public/experiments');
    await mkdir(publishDir, { recursive: true });
    await writeFile(resolve(publishDir, 'latest.json'), JSON.stringify(publicProjection(report), null, 2) + '\n');
  }
  return { run_id: freeze.run_id, directory: dir, published: publish, metrics: report.algorithms.map(({ id, metrics, by_scenario }) => ({ id, metrics, by_scenario })), version_comparison: report.version_comparison, dataset_sha256: manifest.dataset_sha256, scope: 'FIXED_RULE_ONLY', real_upstream: false };
}

// Web receives a deliberately narrow, post-scoring projection. Never publish the
// internal report: its per-window labels and signals can be re-associated.
export function publicProjection(report) {
  const projectMetrics = metrics => ({
    tp: metrics.tp, fp: metrics.fp, tn: metrics.tn, fn: metrics.fn,
    recall: metrics.recall, false_positive_rate: metrics.false_positive_rate, precision: metrics.precision,
    p95_decision_ms: metrics.p95_decision_ms, event_recall: metrics.event_recall,
    median_detection_delay_windows: metrics.median_detection_delay_windows,
    ...(metrics.anomalous_events === undefined ? {} : { anomalous_events: metrics.anomalous_events }),
    ...(metrics.detected_events === undefined ? {} : { detected_events: metrics.detected_events }),
    ...(metrics.missed_events === undefined ? {} : { missed_events: metrics.missed_events }),
  });
  const projectScenarios = rows => rows.map(row => ({ id: row.id, name: row.name, windows: row.windows, metrics: projectMetrics(row.metrics) }));
  const algorithm = report.algorithms[0];
  assert.equal(report.algorithms.length, 1, 'Only the fixed-rule result may be published');
  assert.equal(algorithm.id, 'rule');
  assert.ok(['development_demo', 'development_validation'].includes(report.mode), 'Sealed reports cannot be published');
  const projection = {
    schema_version: 3,
    run_id: report.run_id,
    created_at: report.created_at,
    mode: report.mode,
    source: 'SYNTHETIC_OFFLINE_REPLAY',
    dataset_sha256: report.dataset_sha256,
    freeze_sha256: report.freeze_sha256,
    algorithms: [{
      id: 'rule', name: algorithm.name, implementation: 'reference',
      metrics: projectMetrics(algorithm.metrics), by_scenario: projectScenarios(algorithm.by_scenario),
      policy: { version: algorithm.policy.version, config_sha256: algorithm.policy.config_sha256,
        thresholds: { ...algorithm.policy.thresholds }, temporal: { ...algorithm.policy.temporal }, priority: [...algorithm.policy.priority] },
    }],
    version_comparison: {
      baseline: { version: report.version_comparison.baseline.version,
        metrics: projectMetrics(report.version_comparison.baseline.metrics),
        by_scenario: projectScenarios(report.version_comparison.baseline.by_scenario) },
      candidate_version: report.version_comparison.candidate_version,
      same_dataset_sha256: report.version_comparison.same_dataset_sha256,
      predictions_committed_before_reveal: report.version_comparison.predictions_committed_before_reveal,
    },
    integrity: { ...report.integrity },
    limitations: [...report.limitations],
  };
  assert.deepEqual(projection.algorithms.map(item => item.id), ['rule']);
  assert.equal(projection.algorithms[0].by_scenario.length, 5);
  return projection;
}

async function validateVersions() {
  // Predeclared in the round-17 plan; round-16 revealed data are development evidence only.
  const seeds = Array.from({ length: 5 }, (_, i) => `validation-v3-${String(i + 1).padStart(2, '0')}`);
  const before = await sourceHashes();
  const runs = [];
  for (const seed of seeds) runs.push({ seed, ...await evaluateRun(await createRun('development_validation', seed)) });
  assert.deepEqual(await sourceHashes(), before, 'Source changed during validation');
  function pool(rows) {
    const keys = ['tp', 'fp', 'tn', 'fn', 'anomalous_events', 'detected_events', 'missed_events'];
    const totals = Object.fromEntries(keys.map(key => [key, rows.reduce((sum, row) => sum + row[key], 0)]));
    const ratio = (a, b) => b === 0 ? null : a / b;
    return { ...totals, recall: ratio(totals.tp, totals.tp + totals.fn), false_positive_rate: ratio(totals.fp, totals.fp + totals.tn), precision: ratio(totals.tp, totals.tp + totals.fp), event_recall: ratio(totals.detected_events, totals.anomalous_events) };
  }
  const summary = { status: 'PUBLIC_DEVELOPMENT_VALIDATION_NOT_INDEPENDENT_HOLDOUT', created_at: new Date().toISOString(), sources: before, seeds, runs, pooled: { baseline: pool(runs.map(run => run.version_comparison.baseline.metrics)), current: pool(runs.map(run => run.metrics[0].metrics)) } };
  const path = resolve(root, `validation-v3-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  await save(path, summary);
  return { path, ...summary };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.argv[2] ?? 'demo';
  if (command === 'demo') console.log(JSON.stringify(await evaluateRun(await createRun('development_demo'), true), null, 2));
  else if (command === 'seal' || command === 'seal-v4') {
    const dir = await createRun(command === 'seal-v4' ? 'sealed_candidate_test' : 'sealed_test');
    console.log(JSON.stringify({ status: 'SEALED_NOT_EVALUATED', directory: dir, scope: 'FIXED_RULE_ONLY', seed_revealed: false }));
  } else if (command === 'evaluate') console.log(JSON.stringify(await evaluateRun(process.argv[3], process.argv.includes('--publish')), null, 2));
  else if (command === 'validate') console.log(JSON.stringify(await validateVersions(), null, 2));
  else throw new Error('Use demo | validate | seal | seal-v4 | evaluate <run-directory> [--publish]');
}
