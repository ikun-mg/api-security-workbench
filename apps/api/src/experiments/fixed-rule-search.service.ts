import { BadGatewayException, ConflictException, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { QueryRunner } from 'typeorm';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { getEnvironment } from '../config/environment.js';

const executeFile = promisify(execFile);
const LOCK_KEY = '734921061';
const runPattern = /^soft-optimization-dev-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9]{8}$/;
const publicKeys = ['schema_version', 'scope', 'run_id', 'evaluated_at', 'mode', 'dataset_count', 'streams_per_dataset', 'input_hashes_verified', 'predictions_committed_before_reveal', 'one_method', 'pareto_frontier', 'candidates', 'limitations', 'freeze_sha256'];
const candidateKeys = ['id', 'version', 'config', 'metrics', 'by_scenario'];
const metricKeys = ['tp', 'fp', 'tn', 'fn', 'recall', 'false_positive_rate', 'precision', 'p95_decision_ms', 'event_recall', 'median_detection_delay_windows'];
const optionalMetricKeys = ['anomalous_events', 'detected_events', 'missed_events'];
const scenarioIds = ['normal', 'rule_violation', 'slow_growth', 'retry_outage', 'legitimate_batch'];
const hashPattern = /^[a-f0-9]{64}$/;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, expected: string[]) => Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));

@Injectable()
export class FixedRuleSearchService {
  constructor(@Optional() private readonly dataSource?: DataSource) {}

  async run() {
    const environment = getEnvironment();
    if (!environment.fixedRuleSearchEnabled || !environment.databaseEnabled || environment.role !== 'api' || environment.upstreamMode !== 'harness') {
      throw new ServiceUnavailableException('Fixed-rule development search is disabled');
    }

    if (!this.dataSource) throw new ServiceUnavailableException('Fixed-rule development search requires PostgreSQL');
    const runner = this.dataSource.createQueryRunner();
    let acquired = false;
    try {
      await runner.connect();
      acquired = await this.acquire(runner);
      if (!acquired) throw new ConflictException('A fixed-rule development search is already running');
      return await this.executeSearch();
    } finally {
      if (acquired) await this.releaseLock(runner);
      await runner.release();
    }
  }

  private async acquire(runner: QueryRunner): Promise<boolean> {
    const rows = await runner.query('SELECT pg_try_advisory_lock($1::bigint) AS locked', [LOCK_KEY]) as Array<{ locked: boolean }>;
    return rows[0]?.locked === true;
  }

  private async releaseLock(runner: QueryRunner): Promise<void> {
    try { await runner.query('SELECT pg_advisory_unlock($1::bigint)', [LOCK_KEY]); }
    catch { /* Releasing the query runner also releases a session lock. */ }
  }

  private async executeSearch() {
    const root = resolve(process.cwd());
    const script = resolve(root, 'scripts/experiments/optimize-soft-rules.mjs');
    let stdout: string;
    try {
      ({ stdout } = await executeFile(process.execPath, [script, 'search'], {
        cwd: root,
        env: { PATH: process.env.PATH ?? '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      }));
    } catch {
      throw new BadGatewayException('Fixed-rule development search failed or exceeded its time limit');
    }

    try {
      const commandResult: unknown = JSON.parse(stdout);
      if (!isObject(commandResult) || typeof commandResult.run_id !== 'string' || !runPattern.test(commandResult.run_id)) throw new Error('Invalid run id');
      const summaryPath = resolve(root, 'reports/experiments', commandResult.run_id, 'public-summary.json');
      const report: unknown = JSON.parse(await readFile(summaryPath, 'utf8'));
      return validateAndProject(report, commandResult.run_id);
    } catch {
      throw new BadGatewayException('Search completed but its aggregate result failed integrity validation');
    }
  }
}

export function validateAndProject(value: unknown, expectedRunId: string) {
  if (!isObject(value) || !exactKeys(value, publicKeys) || value.schema_version !== 1 || value.scope !== 'FIXED_RULE_DEVELOPMENT_ONLY'
    || value.run_id !== expectedRunId || !runPattern.test(expectedRunId) || value.mode !== 'search' || value.dataset_count !== 5
    || value.streams_per_dataset !== 40 || value.one_method !== 'rule' || value.input_hashes_verified !== true
    || value.predictions_committed_before_reveal !== true || typeof value.evaluated_at !== 'string'
    || !hashPattern.test(String(value.freeze_sha256)) || !Array.isArray(value.pareto_frontier)
    || !Array.isArray(value.candidates) || value.candidates.length !== 4 || !Array.isArray(value.limitations)
    || !value.limitations.every(item => typeof item === 'string')) throw new Error('Invalid public aggregate');

  const ids = ['v3_baseline', 'growth_moderate', 'growth_recall_oriented', 'growth_conservative'];
  for (const [index, candidate] of value.candidates.entries()) {
    if (!isObject(candidate) || !exactKeys(candidate, candidateKeys) || candidate.id !== ids[index] || candidate.version !== 'fixed-v3'
      || !isObject(candidate.config) || !exactKeys(candidate.config, ['growth_count_ratio', 'growth_tokens_ratio'])
      || ![candidate.config.growth_count_ratio, candidate.config.growth_tokens_ratio].every(item => typeof item === 'number' && Number.isFinite(item))
      || !validMetrics(candidate.metrics) || !Array.isArray(candidate.by_scenario) || candidate.by_scenario.length !== 5) throw new Error('Invalid candidate');
    if (!candidate.by_scenario.every((row: unknown, scenarioIndex: number) => isObject(row) && exactKeys(row, ['scenario', 'name', 'metrics'])
      && row.scenario === scenarioIds[scenarioIndex] && typeof row.name === 'string' && validMetrics(row.metrics))) throw new Error('Invalid scenario');
  }
  if (!value.pareto_frontier.every(id => typeof id === 'string' && ids.includes(id))) throw new Error('Invalid Pareto frontier');

  return {
    schema_version: 1,
    scope: value.scope,
    run_id: value.run_id,
    evaluated_at: value.evaluated_at,
    mode: value.mode,
    dataset_count: value.dataset_count,
    streams_per_dataset: value.streams_per_dataset,
    input_hashes_verified: value.input_hashes_verified,
    predictions_committed_before_reveal: value.predictions_committed_before_reveal,
    one_method: value.one_method,
    pareto_frontier: [...value.pareto_frontier],
    candidates: value.candidates.map(candidate => ({
      id: candidate.id,
      version: candidate.version,
      config: { growth_count_ratio: candidate.config.growth_count_ratio, growth_tokens_ratio: candidate.config.growth_tokens_ratio },
      metrics: projectMetrics(candidate.metrics),
      by_scenario: candidate.by_scenario.map((row: Record<string, unknown>) => ({ scenario: row.scenario, name: row.name, metrics: projectMetrics(row.metrics as Record<string, unknown>) })),
    })),
    limitations: [...value.limitations],
    freeze_sha256: value.freeze_sha256,
  };
}

function validMetrics(value: unknown): value is Record<string, number | null> {
  return isObject(value) && (exactKeys(value, metricKeys) || exactKeys(value, [...metricKeys, ...optionalMetricKeys]))
    && ['tp', 'fp', 'tn', 'fn'].every(key => Number.isSafeInteger(value[key]) && Number(value[key]) >= 0)
    && metricKeys.slice(4).every(key => value[key] === null || (typeof value[key] === 'number' && Number.isFinite(value[key]) && Number(value[key]) >= 0))
    && optionalMetricKeys.every(key => !Object.hasOwn(value, key) || (Number.isSafeInteger(value[key]) && Number(value[key]) >= 0));
}

function projectMetrics(value: Record<string, unknown>) {
  return Object.fromEntries([...metricKeys, ...optionalMetricKeys].filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
}
