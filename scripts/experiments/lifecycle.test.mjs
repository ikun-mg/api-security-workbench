import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { evaluateRun } from './run.mjs';

function seal() {
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('run.mjs', import.meta.url)), 'seal'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}
function sealV4() {
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('run.mjs', import.meta.url)), 'seal-v4'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}
test('sealed run generates private truth after freeze but does not predict, publish, or reveal seed', async () => {
  const result = seal();
  assert.equal(result.status, 'SEALED_NOT_EVALUATED');
  assert.equal(result.seed_revealed, false);
  assert.equal(result.scope, 'FIXED_RULE_ONLY');
  const freeze = JSON.parse(await readFile(resolve(result.directory, 'freeze.json'), 'utf8'));
  const manifest = JSON.parse(await readFile(resolve(result.directory, 'manifest.json'), 'utf8'));
  assert.deepEqual(freeze.config.engine_ids, ['rule']);
  assert.deepEqual(freeze.versions, { current: 'fixed-v3', baseline: 'fixed-v2' });
  assert.deepEqual(freeze.baseline_config.engine_ids, ['rule']);
  assert.ok(Date.parse(freeze.frozen_at) <= Date.parse(manifest.generated_at));
  await access(resolve(result.directory, 'private/labels.jsonl'));
  await access(resolve(result.directory, 'private/generation.json'));
  await access(resolve(result.directory, 'frozen/engines.mjs'));
  await assert.rejects(access(resolve(result.directory, 'report.json')));
  await assert.rejects(access(resolve(result.directory, 'predictions-rule.json')));
  await assert.rejects(access(resolve(result.directory, 'predictions-rule-v1.json')));
  await assert.rejects(access(resolve(result.directory, 'predictions-rule-v2.json')));
  await assert.rejects(access(resolve(result.directory, 'reveal.json')));
  assert.equal(Object.hasOwn(manifest, 'seed'), false);
});
test('fixed-v4 seal freezes v3/v4 and leaves the candidate holdout unevaluated', async () => {
  const result = sealV4();
  assert.equal(result.status, 'SEALED_NOT_EVALUATED');
  assert.equal(result.seed_revealed, false);
  assert.equal(result.scope, 'FIXED_RULE_ONLY');
  const freeze = JSON.parse(await readFile(resolve(result.directory, 'freeze.json'), 'utf8'));
  const manifest = JSON.parse(await readFile(resolve(result.directory, 'manifest.json'), 'utf8'));
  assert.equal(freeze.mode, 'sealed_candidate_test');
  assert.deepEqual(freeze.versions, { current: 'fixed-v4', baseline: 'fixed-v3' });
  assert.equal(freeze.config.temporal.growth_count_ratio, 1.3);
  assert.equal(freeze.config.temporal.growth_tokens_ratio, 1.2);
  assert.equal(freeze.baseline_config.temporal.growth_count_ratio, 1.4);
  assert.equal(freeze.baseline_config.temporal.growth_tokens_ratio, 1.25);
  assert.ok(Date.parse(freeze.frozen_at) <= Date.parse(manifest.generated_at));
  assert.equal(Object.hasOwn(manifest, 'seed'), false);
  for (const name of ['private/labels.jsonl', 'private/generation.json', 'frozen/engines.mjs']) await access(resolve(result.directory, name));
  for (const name of ['report.json', 'predictions-complete.json', 'predictions-rule.json', 'predictions-rule-v4.json', 'reveal.json', 'evaluation-started.json']) {
    await assert.rejects(access(resolve(result.directory, name)));
  }
});
test('fixed-v4 sealed evaluation commits both versions before reveal and cannot be published or replayed', async () => {
  const { directory } = sealV4();
  await assert.rejects(evaluateRun(directory, true), /Sealed reports cannot be published/);
  await assert.rejects(access(resolve(directory, 'evaluation-started.json')));
  const result = await evaluateRun(directory);
  assert.equal(result.version_comparison.candidate_version, 'fixed-v4');
  assert.equal(result.version_comparison.same_dataset_sha256, result.dataset_sha256);
  assert.equal(result.version_comparison.predictions_committed_before_reveal, true);
  assert.equal(result.version_comparison.baseline.version, 'fixed-v3');
  const report = JSON.parse(await readFile(resolve(directory, 'report.json'), 'utf8'));
  const complete = JSON.parse(await readFile(resolve(directory, 'predictions-complete.json'), 'utf8'));
  const reveal = JSON.parse(await readFile(resolve(directory, 'reveal.json'), 'utf8'));
  assert.deepEqual(Object.keys(complete.hashes).sort(), ['fixed-v3', 'fixed-v4']);
  assert.equal(report.algorithms[0].policy.version, 'fixed-v4');
  assert.equal(report.version_comparison.baseline.version, 'fixed-v3');
  assert.equal(report.version_comparison.predictions_committed_before_reveal, true);
  assert.ok(Date.parse(complete.completed_at) <= Date.parse(reveal.revealed_at));
  for (const [version, name] of [['fixed-v3', 'predictions-rule.json'], ['fixed-v4', 'predictions-rule-v4.json']]) {
    const bytes = await readFile(resolve(directory, name));
    assert.equal(complete.hashes[version], createHash('sha256').update(bytes).digest('hex'));
    const prediction = JSON.parse(bytes);
    assert.equal(prediction.rule_version, version);
    assert.equal(prediction.input_sha256, JSON.parse(await readFile(resolve(directory, 'predictions-rule.json'), 'utf8')).input_sha256);
  }
  assert.deepEqual(report.algorithms.map(row => row.id), ['rule']);
  assert.equal(reveal.status, 'REVEALED');
  await assert.rejects(evaluateRun(directory), /EEXIST/);
});
test('changed public dataset is rejected instead of evaluated', async () => {
  const { directory } = seal();
  const path = resolve(directory, 'events.jsonl');
  await writeFile(path, (await readFile(path, 'utf8')) + '\n');
  await assert.rejects(evaluateRun(directory), /Dataset changed/);
  await assert.rejects(access(resolve(directory, 'predictions-rule.json')));
});
test('changed freeze configuration is rejected instead of silently accepted', async () => {
  const { directory } = seal();
  const path = resolve(directory, 'freeze.json');
  const freeze = JSON.parse(await readFile(path, 'utf8'));
  freeze.config.rule.request_count = 1;
  await writeFile(path, JSON.stringify(freeze));
  await assert.rejects(evaluateRun(directory), /Freeze manifest changed/);
  await assert.rejects(access(resolve(directory, 'predictions-rule.json')));
});
test('changed frozen implementation snapshot is rejected', async () => {
  const { directory } = seal();
  await writeFile(resolve(directory, 'frozen/engines.mjs'), '// replaced implementation');
  await assert.rejects(evaluateRun(directory), /Frozen snapshot changed/);
  await assert.rejects(access(resolve(directory, 'predictions-rule.json')));
});
test('changed v1 snapshot is rejected before either version predicts', async () => {
  const { directory } = seal();
  await writeFile(resolve(directory, 'frozen/versions/fixed-v1.mjs'), '// tampered v1');
  await assert.rejects(evaluateRun(directory), /Frozen snapshot changed/);
  await assert.rejects(access(resolve(directory, 'predictions-rule-v1.json')));
  await assert.rejects(access(resolve(directory, 'predictions-rule.json')));
});
test('changed v2 comparison snapshot is rejected before baseline prediction', async () => {
  const { directory } = seal();
  await writeFile(resolve(directory, 'frozen/versions/fixed-v2.mjs'), '// tampered v2');
  await assert.rejects(evaluateRun(directory), /Frozen snapshot changed/);
  await assert.rejects(access(resolve(directory, 'predictions-rule-v2.json')));
  await assert.rejects(access(resolve(directory, 'predictions-rule.json')));
});
test('changed baseline configuration cannot be laundered into a fair comparison', async () => {
  const { directory } = seal();
  const path = resolve(directory, 'freeze.json');
  const freeze = JSON.parse(await readFile(path, 'utf8'));
  freeze.baseline_config.rule.request_count = 1;
  await writeFile(path, JSON.stringify(freeze));
  await assert.rejects(evaluateRun(directory), /Freeze manifest changed/);
  await assert.rejects(access(resolve(directory, 'predictions-rule-v2.json')));
});
test('reveal hash matches the exact report artifact and evaluation cannot be replayed', async () => {
  const { directory } = seal();
  await evaluateRun(directory);
  const reveal = JSON.parse(await readFile(resolve(directory, 'reveal.json'), 'utf8'));
  const actual = createHash('sha256').update(await readFile(resolve(directory, 'report.json'))).digest('hex');
  assert.equal(reveal.report_sha256, actual);
  const report = JSON.parse(await readFile(resolve(directory, 'report.json'), 'utf8'));
  const committed = JSON.parse(await readFile(resolve(directory, 'predictions-complete.json'), 'utf8'));
  assert.deepEqual(report.algorithms.map(row => row.id), ['rule']);
  assert.equal(report.version_comparison.same_dataset_sha256, report.dataset_sha256);
  assert.equal(report.version_comparison.predictions_committed_before_reveal, true);
  assert.deepEqual(Object.keys(committed.hashes).sort(), ['fixed-v2', 'fixed-v3']);
  const inputHashes = [];
  for (const [version, filename] of [['fixed-v2', 'predictions-rule-v2.json'], ['fixed-v3', 'predictions-rule.json']]) {
    const bytes = await readFile(resolve(directory, filename));
    assert.equal(committed.hashes[version], createHash('sha256').update(bytes).digest('hex'));
    assert.equal(JSON.parse(bytes).rule_version, version);
    inputHashes.push(JSON.parse(bytes).input_sha256);
  }
  assert.equal(inputHashes[0], inputHashes[1]);
  assert.ok(Date.parse(committed.completed_at) <= Date.parse(reveal.revealed_at));
  await assert.rejects(evaluateRun(directory), /EEXIST/);
});
