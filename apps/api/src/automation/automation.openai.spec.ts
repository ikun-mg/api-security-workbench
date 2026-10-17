import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import {
  AutomationAttemptEntity, AutomationTaskEntity, GatewayRequestEntity, ProjectEntity,
  UpstreamCredentialEntity, UpstreamServiceEntity,
} from '../access/access.entities.js';
import { encryptValue } from '../security/secrets.js';
import { AutomationService } from './automation.service.js';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function fixture(credentialCurrent = true) {
  let currentCredential = credentialCurrent;
  vi.stubEnv('UPSTREAM_MODE', 'openai');
  vi.stubEnv('UPSTREAM_WF08_REF', 'WF08-LOCAL-FAKE');
  vi.stubEnv('APP_INSTANCE_ID', 'worker-local');
  const masterKey = Buffer.alloc(32, 18).toString('base64');
  vi.stubEnv('CREDENTIAL_MASTER_KEY', masterKey);
  const fakeKey = ['sk', 'local-fake-worker-credential'].join('-');
  const encrypted = encryptValue(fakeKey, masterKey);
  const task = Object.assign(new AutomationTaskEntity(), {
    id: 'task-a', projectId: 'project-a', gatewayRequestId: 'request-a', type: 'RECONCILE_CALL',
    status: 'RUNNING', currentAttemptId: 'attempt-a', leaseOwner: 'worker-local',
    operationKey: 'reconcile:request-a', payload: { upstream_kind: 'OPENAI_RESPONSES',
      upstream_response_id: 'resp_known', credential_id: 'credential-a' },
  });
  const request = Object.assign(new GatewayRequestEntity(), {
    id: 'request-a', projectId: 'project-a', state: 'EXECUTION_UNKNOWN',
    upstreamResponseId: 'resp_known', outputText: null, usage: null,
  });
  const attempt = Object.assign(new AutomationAttemptEntity(), { id: 'attempt-a', outcome: 'RUNNING' });
  const manager = {
    async findOneBy(entity: unknown, where?: { projectId?: string; upstreamResponseId?: string; state?: string }) {
      if (entity === AutomationTaskEntity) return task;
      if (entity === GatewayRequestEntity) return request.projectId === where?.projectId &&
        request.upstreamResponseId === where.upstreamResponseId && request.state === where.state ? request : null;
      if (entity === ProjectEntity) return { id: 'project-a', status: 'ACTIVE' };
      if (entity === UpstreamServiceEntity) return { id: 'upstream-a', baseUrl: 'https://api.openai.com/v1', status: 'ACTIVE' };
      if (entity === UpstreamCredentialEntity) return currentCredential
        ? { id: 'credential-a', projectId: 'project-a', upstreamServiceId: 'upstream-a', supersededAt: null, ...encrypted } : null;
      throw new Error(`unexpected entity ${String(entity)}`);
    },
    async findOneByOrFail(entity: unknown) {
      if (entity === AutomationTaskEntity) return task;
      if (entity === GatewayRequestEntity) return request;
      if (entity === AutomationAttemptEntity) return attempt;
      throw new Error(`unexpected required entity ${String(entity)}`);
    },
    create<T extends object>(entity: new () => T, values: object): T { return Object.assign(new entity(), values); },
    async save<T>(value: T): Promise<T> { return value; },
    createQueryBuilder() {
      const builder = {
        insert() { return builder; }, into() { return builder; }, values() { return builder; },
        orIgnore() { return builder; }, async execute() { return { affected: 1 }; },
      };
      return builder;
    },
  };
  const db = { transaction: async (fn: (m: typeof manager) => Promise<unknown>) => fn(manager) } as unknown as DataSource;
  const service = new AutomationService(db);
  const reconcile = (service as unknown as { reconcile(t: AutomationTaskEntity, attemptId: string): Promise<void> }).reconcile.bind(service);
  return { task, request, attempt, fakeKey, reconcile,
    rotateCredential: () => { currentCredential = false; } };
}

describe('OpenAI unknown-call reconciliation with fake network', () => {
  it('only GETs the known ID and confirms a matching completed response', async () => {
    const f = fixture();
    const network = vi.fn(async (_url: string | URL | Request, options?: RequestInit) => {
      expect(options?.method).toBe('GET');
      expect(options?.body).toBeUndefined();
      expect(options?.headers).toMatchObject({ authorization: `Bearer ${f.fakeKey}` });
      return Response.json({ id: 'resp_known', object: 'response', status: 'completed',
        output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'verified' }] }],
        usage: { input_tokens: 2, output_tokens: 2, total_tokens: 4 } });
    });
    vi.stubGlobal('fetch', network);
    await f.reconcile(f.task, 'attempt-a');
    expect(network).toHaveBeenCalledTimes(1);
    expect(network.mock.calls[0]?.[0]).toBe('https://api.openai.com/v1/responses/resp_known');
    expect(f.request.state).toBe('EXECUTION_CONFIRMED');
    expect(f.request.outputText).toBe('verified');
    expect(f.task.status).toBe('SUCCEEDED');
  });

  it('requires manual handling after credential rotation, without network', async () => {
    const f = fixture(false);
    const network = vi.fn();
    vi.stubGlobal('fetch', network);
    await f.reconcile(f.task, 'attempt-a');
    expect(network).not.toHaveBeenCalled();
    expect(f.task.status).toBe('MANUAL_REQUIRED');
    expect(f.request.state).toBe('EXECUTION_UNKNOWN');
  });

  it('does not commit a retrieved result when the credential rotates during GET', async () => {
    const f = fixture();
    const network = vi.fn(async () => {
      f.rotateCredential();
      return Response.json({ id: 'resp_known', object: 'response', status: 'completed',
        output: [{ type: 'message', role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: 'late result' }] }],
        usage: { input_tokens: 2, output_tokens: 2, total_tokens: 4 } });
    });
    vi.stubGlobal('fetch', network);
    await f.reconcile(f.task, 'attempt-a');
    expect(network).toHaveBeenCalledTimes(1);
    expect(f.request.state).toBe('EXECUTION_UNKNOWN');
    expect(f.task.status).toBe('MANUAL_REQUIRED');
  });

  it('requires manual handling for a task linked to another project or response', async () => {
    const f = fixture();
    f.request.projectId = 'project-b';
    const network = vi.fn();
    vi.stubGlobal('fetch', network);
    await f.reconcile(f.task, 'attempt-a');
    expect(network).not.toHaveBeenCalled();
    expect(f.task.status).toBe('MANUAL_REQUIRED');
    expect(f.request.state).toBe('EXECUTION_UNKNOWN');
  });

  it('does not treat a 404 retrieval as proof of non-execution', async () => {
    const f = fixture();
    const network = vi.fn(async () => new Response('missing', { status: 404 }));
    vi.stubGlobal('fetch', network);
    await expect(f.reconcile(f.task, 'attempt-a')).rejects.toThrow('openai_reconcile_unconfirmed');
    expect(network).toHaveBeenCalledTimes(1);
    expect(f.request.state).toBe('EXECUTION_UNKNOWN');
  });

  it('never sends a Harness probe from the real mode', async () => {
    const f = fixture();
    const service = new AutomationService({ transaction: async (fn: (m: unknown) => Promise<unknown>) => {
      const manager = {
        findOneByOrFail: async () => f.task,
        save: async (value: unknown) => value,
      };
      return fn(manager);
    } } as unknown as DataSource);
    const probe = (service as unknown as { probe(t: AutomationTaskEntity, attemptId: string): Promise<void> }).probe.bind(service);
    const network = vi.fn();
    vi.stubGlobal('fetch', network);
    await probe(f.task, 'attempt-a');
    expect(network).not.toHaveBeenCalled();
    expect(f.task.status).toBe('MANUAL_REQUIRED');
  });
});
