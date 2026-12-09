import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DataSource, Repository } from 'typeorm';
import { AuditEventEntity, GatewayRequestEntity, IdempotencyRecordEntity, PolicyVersionEntity, ProjectEntity, ProjectTokenEntity, UpstreamServiceEntity } from '../access/access.entities.js';
import type { ProjectTokenContext } from '../projects/project-token.context.js';
import { GatewayService } from './gateway.service.js';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

// Transaction/lock model for deterministic scheduling; live PostgreSQL validation remains separate.
function harness(rate: number, concurrency: number) {
  const rows: GatewayRequestEntity[] = [];
  const bindings: IdempotencyRecordEntity[] = [];
  const deniedAudits: object[] = [];
  const locks = new Map<string, Promise<void>>();
  const input = { model: 'gpt-4.1-mini-2025-04-14', input: 'test text', max_output_tokens: 32 };
  const db = {
    async transaction(work: (manager: unknown) => Promise<unknown>) {
      let release = () => {};
      const manager = {
        async query(sql: string, [key]: string[]) {
          if (!sql.includes('pg_advisory_xact_lock')) return [];
          const previous = locks.get(key) ?? Promise.resolve();
          const next = new Promise<void>(resolve => { release = resolve; });
          locks.set(key, next);
          await previous;
        },
        async findOneBy(entity: unknown, where: { projectId?: string; key?: string; id?: string }) {
          if (entity === IdempotencyRecordEntity) return bindings.find(r => r.projectId === where.projectId && r.key === where.key);
          if (entity === GatewayRequestEntity) return rows.find(r => r.id === where.id);
          if (entity === UpstreamServiceEntity) return { id: 'upstream' };
          if (entity === ProjectEntity) return { id: where.id, status: 'ACTIVE' };
          if (entity === ProjectTokenEntity) return { id: where.id, projectId: where.projectId, status: 'ACTIVE', revokedAt: null };
          throw new Error('Unsupported entity');
        },
        async findOne(entity: unknown) {
          if (entity !== PolicyVersionEntity) throw new Error('Unsupported entity');
          return { id: 'policy', version: 1, allowedEndpoint: '/v1/responses', allowedModel: input.model,
            maxInputChars: 64, maxRequestsPerMinute: rate, maxConcurrency: concurrency };
        },
        async count(_entity: unknown, { where }: { where: { projectId: string; state?: unknown } }) {
          const count = rows.filter(r => r.projectId === where.projectId && (!where.state || r.state === 'SENDING')).length;
          await Promise.resolve();
          return count;
        },
        create(entity: new () => object, values: object) { return Object.assign(new entity(), values); },
        async save(value: unknown) {
          if (value instanceof GatewayRequestEntity) rows.push(value);
          if (value instanceof IdempotencyRecordEntity) bindings.push(value);
          if (value instanceof AuditEventEntity && value.outcome === 'DENIED') deniedAudits.push(value);
          return value;
        },
        createQueryBuilder() {
          let values: object;
          let target: GatewayRequestEntity | undefined;
          const builder = {
            update() { return builder; },
            set(v: object) { values = v; return builder; },
            where(_sql: string, params: { id: string; expected: string }) {
              target = rows.find(r => r.id === params.id && r.state === params.expected); return builder;
            },
            async execute() { if (target) Object.assign(target, values); return { affected: target ? 1 : 0 }; },
          };
          return builder;
        },
      };
      try { return await work(manager); } finally { release(); }
    },
  } as unknown as DataSource;
  const audit = { create: (v: object) => Object.assign(new AuditEventEntity(), v), save: vi.fn().mockResolvedValue({}) } as unknown as Repository<AuditEventEntity>;
  const automation = { assertChannelActive: async () => undefined, scheduleUnknown: async () => undefined };
  const services = [0, 1].map(() => new GatewayService(
    {} as Repository<GatewayRequestEntity>, audit, db, automation as never,
  ));
  const context = { project: { id: 'project-a' }, token: { id: 'token-a' } } as ProjectTokenContext;
  return { services, context, input, rows, bindings, deniedAudits, audit };
}

describe('project quota admission across different idempotency keys', () => {
  for (const [label, rate, concurrency, code] of [
    ['concurrency', 100, 1, 'CONCURRENCY_LIMITED'],
    ['rate', 1, 100, 'RATE_LIMITED'],
  ] as const) {
    it(`admits only one concurrent new key under ${label} limit 1`, async () => {
      vi.stubEnv('UPSTREAM_MODE', 'harness');
      vi.stubEnv('HARNESS_BASE_URL', 'http://harness:4100');
      const f = harness(rate, concurrency);
      let complete!: () => void;
      const barrier = new Promise<void>(resolve => { complete = resolve; });
      const upstream = vi.fn(async () => {
        await barrier;
        return new Response(JSON.stringify({ id: 'hresp_test', status: 'completed', output_text: 'ok',
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }));
      });
      vi.stubGlobal('fetch', upstream);
      const calls = Array.from({ length: 12 }, (_, i) => f.services[i % 2].create(f.context, `entry-${i}`, `key-${i}`, f.input));
      // Observe rejections immediately so this regression never creates unhandled promise rejections.
      const settled = Promise.allSettled(calls);
      try {
        await vi.waitFor(() => expect(upstream.mock.calls.length + f.deniedAudits.length).toBe(12));
        expect(upstream).toHaveBeenCalledTimes(1);
      } finally { complete(); await settled; }
      const outcomes = await settled;
      expect(outcomes.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = outcomes.filter(r => r.status === 'rejected');
      expect(rejected).toHaveLength(11);
      for (const rejection of rejected) {
        if (rejection.status === 'rejected') expect(rejection.reason.getResponse().code).toBe(code);
      }
      expect(f.rows).toHaveLength(1);
      expect(f.bindings).toHaveLength(1);
      const replay = await f.services[1].create(f.context, 'replay', f.bindings[0].key, f.input);
      expect(replay.payload.replayed).toBe(true);
      expect(upstream).toHaveBeenCalledTimes(1);
      await f.services[1].create({ ...f.context, project: { ...f.context.project, id: 'project-b' } }, 'other', 'key-0', f.input);
      expect(upstream).toHaveBeenCalledTimes(2);
    });
  }
});
