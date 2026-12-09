import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DataSource, Repository } from 'typeorm';
import {
  AuditEventEntity, AutomationTaskEntity, ChannelStateEntity, GatewayRequestEntity,
  IdempotencyRecordEntity, PolicyVersionEntity, ProjectEntity, ProjectTokenEntity,
  UpstreamCredentialEntity, UpstreamServiceEntity,
} from '../access/access.entities.js';
import { AutomationService } from '../automation/automation.service.js';
import type { ProjectTokenContext } from '../projects/project-token.context.js';
import { encryptValue } from '../security/secrets.js';
import { GatewayService } from './gateway.service.js';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const masterKey = Buffer.alloc(32, 17).toString('base64');
const fakeKey = ['sk', 'local-fake-credential-not-valid'].join('-');
const input = { model: 'gpt-4.1-mini-2025-04-14', input: 'harmless course text', max_output_tokens: 32 };

function fixture(options?: { target?: string; activeCredential?: boolean; duplicateCredential?: boolean }) {
  vi.stubEnv('UPSTREAM_MODE', 'openai');
  vi.stubEnv('UPSTREAM_WF08_REF', 'WF08-LOCAL-FAKE');
  vi.stubEnv('CREDENTIAL_MASTER_KEY', masterKey);
  const rows: GatewayRequestEntity[] = [];
  const bindings: IdempotencyRecordEntity[] = [];
  const tasks: AutomationTaskEntity[] = [];
  const upstream = { id: 'upstream-a', baseUrl: options?.target ?? 'https://api.openai.com/v1', allowedModel: input.model };
  const credential = { id: 'credential-a', projectId: 'project-a', upstreamServiceId: upstream.id,
    supersededAt: options?.activeCredential === false ? new Date() : null, ...encryptValue(fakeKey, masterKey) };
  const manager = {
    async query() { return []; },
    async findOneBy(entity: unknown, where: { id?: string; projectId?: string; key?: string }) {
      if (entity === ProjectEntity) return { id: where.id, status: 'ACTIVE' };
      if (entity === ProjectTokenEntity) return { id: where.id, projectId: where.projectId, status: 'ACTIVE', revokedAt: null };
      if (entity === IdempotencyRecordEntity) return bindings.find(row => row.projectId === where.projectId && row.key === where.key) ?? null;
      if (entity === GatewayRequestEntity) return rows.find(row => row.id === where.id) ?? null;
      if (entity === UpstreamServiceEntity) return upstream;
      if (entity === ChannelStateEntity) return null;
      throw new Error(`unexpected entity ${String(entity)}`);
    },
    async findOne(entity: unknown) {
      if (entity === PolicyVersionEntity) return { id: 'policy-a', version: 1, allowedEndpoint: '/v1/responses',
        allowedModel: input.model, maxInputChars: 100, maxRequestsPerMinute: 100, maxConcurrency: 10 };

      throw new Error(`unexpected findOne ${String(entity)}`);
    },
    async find(entity: unknown) {
      if (entity === UpstreamCredentialEntity) return credential.supersededAt ? [] : options?.duplicateCredential ? [credential, { ...credential, id: 'credential-b' }] : [credential];
      throw new Error('unexpected repository');
    },
    async count(_entity: unknown, { where }: { where: { state?: unknown } }) {
      return rows.filter(row => !where.state || row.state === 'SENDING').length;
    },
    create<T extends object>(entity: new () => T, values: object): T { return Object.assign(new entity(), values); },
    async save<T>(value: T): Promise<T> {
      if (value instanceof GatewayRequestEntity) rows.push(value);
      if (value instanceof IdempotencyRecordEntity) bindings.push(value);
      if (value instanceof AutomationTaskEntity) tasks.push(value);
      return value;
    },
    createQueryBuilder() {
      let target: GatewayRequestEntity | undefined;
      let values: object;
      const builder = {
        update() { return builder; },
        set(next: object) { values = next; return builder; },
        where(_sql: string, params: { id: string; expected: string }) {
          target = rows.find(row => row.id === params.id && row.state === params.expected);
          return builder;
        },
        async execute() { if (target) Object.assign(target, values); return { affected: target ? 1 : 0 }; },
      };
      return builder;
    },
  };
  const db = { transaction: async (fn: (m: typeof manager) => Promise<unknown>) => fn(manager) } as unknown as DataSource;
  const audit = { create: (value: object) => value, save: vi.fn().mockResolvedValue({}) } as unknown as Repository<AuditEventEntity>;
  const automation = new AutomationService(db);
  const service = new GatewayService({} as Repository<GatewayRequestEntity>, audit, db, automation);
  const context = { project: { id: 'project-a' }, token: { id: 'token-a' } } as ProjectTokenContext;
  return { service, context, rows, tasks, credential, upstream };
}

describe('OpenAI gateway path with isolated fake network', () => {
  it('uses project ciphertext only after admission, confirms once, and replays locally', async () => {
    const f = fixture();
    const network = vi.fn(async (_url: string | URL | Request, options?: RequestInit) => {
      expect(f.rows).toHaveLength(1);
      expect(f.rows[0]?.state).toBe('SENDING');
      expect(options?.headers).toMatchObject({ authorization: `Bearer ${fakeKey}` });
      return Response.json({ id: 'resp_one', object: 'response', status: 'completed',
        output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok' }] }],
        usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 } });
    });
    vi.stubGlobal('fetch', network);
    const first = await f.service.create(f.context, 'entry-a', 'idem-a', input);
    expect(first.httpStatus).toBe(200);
    expect(first.payload).toMatchObject({ status: 'execution_confirmed', output_text: 'ok' });
    expect(JSON.stringify(first.payload)).not.toContain(fakeKey);
    const replay = await f.service.create(f.context, 'entry-b', 'idem-a', input);
    expect(replay.payload.replayed).toBe(true);
    expect(network).toHaveBeenCalledTimes(1);
    expect(f.tasks).toHaveLength(0);
  });

  it('keeps HTTP errors and incomplete results unknown, with no second create', async () => {
    for (const body of [new Response('error', { status: 503 }), Response.json({
      id: 'resp_wait', object: 'response', status: 'in_progress', output: [], usage: null,
    })]) {
      const f = fixture();
      const network = vi.fn(async () => body);
      vi.stubGlobal('fetch', network);
      const first = await f.service.create(f.context, 'entry-a', 'idem-a', input);
      expect(first.httpStatus).toBe(202);
      expect(first.payload.status).toBe('execution_unknown');
      expect(f.tasks).toHaveLength(1);
      expect(f.tasks[0]?.status).toBe(body.status === 503 ? 'MANUAL_REQUIRED' : 'PENDING');
      if (body.status === 200) expect(f.tasks[0]?.payload).toMatchObject({ upstream_kind: 'OPENAI_RESPONSES', credential_id: 'credential-a', upstream_response_id: 'resp_wait' });
      const replay = await f.service.create(f.context, 'entry-b', 'idem-a', input);
      expect(replay.payload.replayed).toBe(true);
      expect(network).toHaveBeenCalledTimes(1);
    }
  });

  it('denies a non-approved target or missing current credential before any send', async () => {
    for (const config of [{ target: 'https://other.example/v1' }, { activeCredential: false }, { duplicateCredential: true }]) {
      const f = fixture(config);
      const network = vi.fn();
      vi.stubGlobal('fetch', network);
      await expect(f.service.create(f.context, 'entry', 'idem', input)).rejects.toThrow();
      expect(network).not.toHaveBeenCalled();
      expect(f.rows).toHaveLength(0);
    }
  });
});
