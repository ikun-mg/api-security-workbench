import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FlowService } from './flow.service.js';

const projectId = '11111111-1111-4111-8111-111111111111';
const context = { user: { id: 'user-1', systemRole: 'NONE' } } as never;
function build(role: string, owned: string[] = []) {
  const save = vi.fn(async (row: unknown) => row);
  const query = vi.fn(async () => owned.map(request_id => ({ request_id })));
  const observability = { authorize: vi.fn(async () => ({ project: { id: projectId, status: 'ACTIVE' }, role })) };
  return { save, query, service: new FlowService({ query, getRepository: () => ({ save, create: (row: unknown) => row }) } as never, observability as never) };
}

describe('FlowService harness boundary', () => {
  beforeEach(() => {
    vi.stubEnv('UPSTREAM_MODE', 'harness');
    vi.stubEnv('HARNESS_BASE_URL', 'http://harness:4100');
    vi.stubEnv('HARNESS_CONTROL_TOKEN', 'control-token');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([
      { testRunId: 'mine', endpoint: '/v1/responses', createdAt: 'now' }, { testRunId: 'other-project', endpoint: '/v1/responses', createdAt: 'now' }]))));
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('counts only receipts bound to calls of the authorized project', async () => {
    const result = await build('PROJECT_MEMBER', ['mine']).service.receipts(context, projectId, 'wb-1', 'entry');
    expect(result.received).toBe(1);
    expect(JSON.stringify(result)).not.toContain('other-project');
  });

  it.each(['../runs/x', '', undefined])('rejects client id %s before contacting the harness', async id => {
    await expect(build('PROJECT_OWNER').service.receipts(context, projectId, id, 'entry')).rejects.toMatchObject({ status: 400 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['PROJECT_MEMBER', 'AUDITOR'])('denies and audits fault injection by %s', async role => {
    const { service, save } = build(role);
    await expect(service.armScenario(context, projectId, 'reject_before_execution', 'entry')).rejects.toMatchObject({ status: 404 });
    expect(fetch).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ action: 'HARNESS_SCENARIO_ARM', outcome: 'DENIED' }));
  });

  it('generates the armed client id on the server', async () => {
    const { service, save } = build('PROJECT_OWNER');
    const armed = await service.armScenario(context, projectId, 'timeout_after_execution', 'entry');
    expect(armed.client_request_id).toMatch(/^wb-[0-9a-f-]{36}$/);
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toBe(`http://harness:4100/_control/scenarios/${armed.client_request_id}`);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'SUCCESS' }));
  });

  it('never contacts a harness in real-upstream mode', async () => {
    vi.stubEnv('UPSTREAM_MODE', 'openai');
    await expect(build('PROJECT_OWNER').service.armScenario(context, projectId, 'timeout_after_execution', 'entry')).rejects.toMatchObject({ status: 503 });
    expect(fetch).not.toHaveBeenCalled();
  });
});
