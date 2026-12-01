import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DataSource, Repository } from 'typeorm';
import { AuditEventEntity, GatewayRequestEntity, IdempotencyRecordEntity, PolicyVersionEntity,
  ProjectEntity, ProjectTokenEntity, UpstreamServiceEntity } from '../access/access.entities.js';
import type { GatewayOperation } from '../access/access.entities.js';
import type { ProjectTokenContext } from '../projects/project-token.context.js';
import { GatewayService } from './gateway.service.js';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function fixture() {
  const rows: GatewayRequestEntity[] = [];
  const bindings: IdempotencyRecordEntity[] = [];
  const audits: AuditEventEntity[] = [];
  const bans = new Map<string, number>();
  let now = Date.parse('2026-12-01T00:00:00Z');
  let failBanQuery = false;
  const manager = {
    async query(sql: string, params: string[]) {
      if (sql.includes('pg_advisory_xact_lock')) return [];
      if (sql.includes('FROM project_api_bans')) {
        if (failBanQuery) throw new Error('authority_down');
        return (bans.get(`${params[0]}:${params[1]}`) ?? 0) > now ? [{ id: 'ban' }] : [];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    async findOneBy(entity: unknown, where: { id?: string; projectId?: string; key?: string }) {
      if (entity === ProjectEntity) return { id: where.id, status: 'ACTIVE' };
      if (entity === ProjectTokenEntity) return { id: where.id, projectId: where.projectId, status: 'ACTIVE', revokedAt: null };
      if (entity === IdempotencyRecordEntity) return bindings.find(row => row.projectId === where.projectId && row.key === where.key) ?? null;
      if (entity === GatewayRequestEntity) return rows.find(row => row.id === where.id) ?? null;
      if (entity === UpstreamServiceEntity) return { id: 'harness-upstream' };
      throw new Error('Unexpected entity');
    },
    async findOne(entity: unknown) {
      if (entity !== PolicyVersionEntity) throw new Error('Unexpected policy query');
      return { id: 'policy', version: 1, allowedEndpoint: '/v1/responses', allowedModel: 'gpt-4.1-mini-2025-04-14',
        maxInputChars: 100, maxRequestsPerMinute: 100, maxConcurrency: 10 };
    },
    async count(entity: unknown, { where }: { where: { projectId: string } }) {
      if (entity !== GatewayRequestEntity) throw new Error('Unexpected count');
      return rows.filter(row => row.projectId === where.projectId).length;
    },
    create<T extends object>(entity: new () => T, values: object): T { return Object.assign(new entity(), values); },
    async save<T>(value: T): Promise<T> {
      if (value instanceof GatewayRequestEntity) rows.push(value);
      if (value instanceof IdempotencyRecordEntity) bindings.push(value);
      if (value instanceof AuditEventEntity) audits.push(value);
      return value;
    },
    createQueryBuilder() {
      let target: GatewayRequestEntity | undefined;
      let values: object;
      const builder = {
        update() { return builder; }, set(next: object) { values = next; return builder; },
        where(_sql: string, params: { id: string; expected: string }) {
          target = rows.find(row => row.id === params.id && row.state === params.expected); return builder;
        },
        async execute() { if (target) Object.assign(target, values); return { affected: target ? 1 : 0 }; },
      };
      return builder;
    },
  };
  const dataSource = { transaction: async (work: (m: typeof manager) => Promise<unknown>) => work(manager) } as unknown as DataSource;
  const audit = { create: (values: object) => Object.assign(new AuditEventEntity(), values) } as unknown as Repository<AuditEventEntity>;
  const automation = { assertChannelActive: async () => undefined, scheduleUnknown: async () => undefined };
  const gateway = new GatewayService({} as Repository<GatewayRequestEntity>, audit, dataSource, automation as never);
  const input = { model: 'gpt-4.1-mini-2025-04-14', input: 'local sample', max_output_tokens: 16 };
  const context = (projectId: string) => ({ project: { id: projectId }, token: { id: `token-${projectId}` } }) as ProjectTokenContext;
  return { gateway, input, context, rows, bindings, audits, bans,
    setNow(value: number) { now = value; }, setBanQueryFailure(value: boolean) { failBanQuery = value; } };
}

describe('project-scoped temporary API ban at the authoritative gateway boundary', () => {
  it('blocks only A/Responses while A/Echo and B/Responses still reach distinct Harness endpoints, then expires', async () => {
    vi.stubEnv('UPSTREAM_MODE', 'harness'); vi.stubEnv('HARNESS_BASE_URL', 'http://harness:4100');
    const f = fixture();
    const until = Date.parse('2026-12-01T00:00:10Z');
    f.bans.set('project-a:RESPONSES', until);
    const fetcher = vi.fn(async (_url: string) => Response.json({ id: 'hresp_local', status: 'completed', output_text: 'ok',
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }));
    vi.stubGlobal('fetch', fetcher);
    await expect(f.gateway.create(f.context('project-a'), 'entry-a-x', 'key-a-x', f.input)).rejects.toMatchObject({
      response: { code: 'API_TEMP_BANNED' },
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.rows).toHaveLength(0);
    expect(f.audits.some(row => row.metadata.code === 'API_TEMP_BANNED' && row.metadata.operation === 'RESPONSES')).toBe(true);
    await f.gateway.create(f.context('project-a'), 'entry-a-y', 'key-a-y', f.input, 'HARNESS_ECHO');
    await f.gateway.create(f.context('project-b'), 'entry-b-x', 'key-b-x', f.input);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['http://harness:4100/v1/echo', 'http://harness:4100/v1/responses']);
    f.setNow(until);
    await f.gateway.create(f.context('project-a'), 'entry-expired', 'key-expired', f.input);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('does not let a same-key replay bypass a new ban, and fails closed when the authority query fails', async () => {
    vi.stubEnv('UPSTREAM_MODE', 'harness'); vi.stubEnv('HARNESS_BASE_URL', 'http://harness:4100');
    const f = fixture();
    const fetcher = vi.fn(async () => Response.json({ id: 'hresp_local', status: 'completed', output_text: 'ok',
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }));
    vi.stubGlobal('fetch', fetcher);
    await f.gateway.create(f.context('project-a'), 'entry-first', 'same-key', f.input, 'HARNESS_ECHO');
    f.bans.set('project-a:HARNESS_ECHO', Date.parse('2026-12-01T00:00:10Z'));
    await expect(f.gateway.create(f.context('project-a'), 'entry-replay', 'same-key', f.input, 'HARNESS_ECHO')).rejects.toMatchObject({
      response: { code: 'API_TEMP_BANNED' },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    f.setBanQueryFailure(true);
    await expect(f.gateway.create(f.context('project-b'), 'entry-down', 'new-key', f.input)).rejects.toThrow('authority_down');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
