import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectManagement from './ProjectManagement.vue';

const projectA = '11111111-1111-4111-8111-111111111111';
const projectB = '22222222-2222-4222-8222-222222222222';
const userId = '33333333-3333-4333-8333-333333333333';
const project = { id: projectA, name: 'A 项目', status: 'ACTIVE' };
type Call = { path: string; method: string; body: Record<string, unknown> | null };
let calls: Call[];
let responses: Record<string, unknown>;
let rejected: Record<string, number>;

function json(body: unknown, status = 200): Response { return Response.json(body, { status }); }

beforeEach(() => {
  calls = [];
  responses = {
    '/api/v1/users': [{ id: userId, email: 'owner@example.test', status: 'ACTIVE' }],
    [`/api/v1/projects/${projectA}/members`]: [{ id: 'membership-a', user_id: userId, role: 'PROJECT_OWNER' }],
    [`/api/v1/projects/${projectA}/upstream`]: { kind: 'OPENAI_RESPONSES', base_url: 'https://api.openai.com/v1',
      allowed_model: 'gpt-4.1-mini-2025-04-14', credential_configured: true, status: 'ACTIVE' },
    [`/api/v1/projects/${projectA}/tokens`]: [],
    [`/api/v1/projects/${projectA}/policies`]: [],
    [`/api/v1/projects/${projectA}/api-bans`]: [],
    [`/api/v1/projects/${projectB}/members`]: [],
    [`/api/v1/projects/${projectB}/upstream`]: null,
    [`/api/v1/projects/${projectB}/tokens`]: [],
    [`/api/v1/projects/${projectB}/policies`]: [],
    [`/api/v1/projects/${projectB}/api-bans`]: [],
    '/api/v1/auth/reauth': { reauthenticated_until: '2030-01-01T00:00:00Z' },
  };
  rejected = {};
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null });
    if (rejected[`${method} ${path}`]) return json({ code: 'TEST_DENIED' }, rejected[`${method} ${path}`]);
    const key = `${method} ${path}` in responses ? `${method} ${path}` : path;
    if (!(key in responses)) throw new Error(`Unexpected request: ${method} ${path}`);
    const body = responses[key];
    return body === null ? json({ code: 'NOT_FOUND' }, 404) : json(body);
  }));
  vi.stubGlobal('confirm', vi.fn(() => true));
});
afterEach(() => { vi.unstubAllGlobals(); });

function mountPanel(role: string, currentProject = projectA) {
  return mount(ProjectManagement, { props: {
    sessionToken: 'usr_local_fixture', projectId: currentProject,
    project: currentProject ? project : null, systemRole: role === 'SYSTEM_ADMIN' ? role : 'NONE',
    projectRole: role === 'SYSTEM_ADMIN' ? null : role,
    mfaEnabled: true,
  } });
}

async function fillReauth(wrapper: ReturnType<typeof mountPanel>) {
  await wrapper.get('.reauth-block input[type=password]').setValue('local password');
  await wrapper.get('.reauth-block input[inputmode=numeric]').setValue('123456');
}

describe('project management workbench', () => {
  it('lets only an administrator create and revoke an exact project/operation ban after reauthentication', async () => {
    const banId = '44444444-4444-4444-8444-444444444444';
    responses[`POST /api/v1/projects/${projectA}/api-bans`] = { id: banId };
    const wrapper = mountPanel('SYSTEM_ADMIN');
    await flushPromises();
    await wrapper.get('.api-ban-form select').setValue('HARNESS_ECHO');
    await wrapper.get('.api-ban-form input[type=datetime-local]').setValue('2029-12-01T12:00');
    await wrapper.get('.api-ban-form input[placeholder]').setValue('受控演示期间只封禁当前项目的 Echo 调用');
    await fillReauth(wrapper);
    await wrapper.get('.api-ban-form').trigger('submit');
    await flushPromises();
    // The browser-side 24-hour guard rejects a stale demonstration date.
    expect(calls.some(call => call.method === 'POST' && call.path.endsWith('/api-bans'))).toBe(false);
    expect(wrapper.get('[role=alert]').text()).toContain('24 小时');
    const nearExpiry = new Date(Date.now() + 10 * 60_000);
    const local = `${nearExpiry.getFullYear()}-${String(nearExpiry.getMonth() + 1).padStart(2, '0')}-${String(nearExpiry.getDate()).padStart(2, '0')}T${String(nearExpiry.getHours()).padStart(2, '0')}:${String(nearExpiry.getMinutes()).padStart(2, '0')}`;
    responses[`/api/v1/projects/${projectA}/api-bans`] = [{ id: banId, operation: 'HARNESS_ECHO', reason: '受控演示期间只封禁当前项目的 Echo 调用', expires_at: new Date(Date.now() + 600_000).toISOString(), active: true, revoked_at: null }];
    responses[`POST /api/v1/projects/${projectA}/api-bans/${banId}/revoke`] = { id: banId, active: false };
    await wrapper.get('.api-ban-form input[type=datetime-local]').setValue(local);
    await wrapper.get('.api-ban-form').trigger('submit');
    await flushPromises();
    expect(calls.find(call => call.method === 'POST' && call.path.endsWith('/api-bans'))?.body).toMatchObject({ operation: 'HARNESS_ECHO' });
    expect(calls.some(call => call.path === '/api/v1/auth/reauth')).toBe(true);
    await wrapper.get('[aria-label="接口级临时封禁"] button.quiet').trigger('click');
    await flushPromises();
    expect(calls.some(call => call.method === 'POST' && call.path.endsWith(`/${banId}/revoke`))).toBe(true);
    wrapper.unmount();
    const owner = mountPanel('PROJECT_OWNER');
    await flushPromises();
    expect(owner.find('.api-ban-form').exists()).toBe(false);
    expect(calls.some(call => call.path.includes(`${projectB}/api-bans`))).toBe(false);
  });
  it('creates a project only after reauthentication and emits its authoritative ID', async () => {
    responses['POST /api/v1/projects'] = { id: projectB, name: '新项目', status: 'ACTIVE' };
    const wrapper = mountPanel('SYSTEM_ADMIN', '');
    await flushPromises();
    await wrapper.get('.create-project-form input').setValue('new-project');
    await wrapper.findAll('.create-project-form input')[1]!.setValue('新项目');
    await wrapper.get('.create-project-form select').setValue(userId);
    await fillReauth(wrapper);
    await wrapper.get('.create-project-form').trigger('submit');
    await flushPromises();
    expect(calls.filter(call => call.method === 'POST').map(call => call.path)).toEqual([
      '/api/v1/auth/reauth', '/api/v1/projects',
    ]);
    expect(calls.find(call => call.path === '/api/v1/projects')?.body).toMatchObject({
      slug: 'new-project', name: '新项目', owner_user_id: userId,
    });
    expect(wrapper.emitted('projects-changed')?.[0]).toEqual([projectB]);
    expect(wrapper.get('.reauth-block input[type=password]').element.value).toBe('');
  });

  it('hides writes from auditors and security reads from members', async () => {
    const auditor = mountPanel('AUDITOR');
    await flushPromises();
    expect(auditor.text()).toContain('策略版本');
    expect(auditor.find('.policy-form').exists()).toBe(false);
    expect(auditor.find('.token-form').exists()).toBe(false);
    expect(auditor.find('.upstream-form').exists()).toBe(false);
    auditor.unmount();
    calls = [];
    const member = mountPanel('PROJECT_MEMBER');
    await flushPromises();
    expect(member.text()).toContain('成员');
    expect(member.text()).not.toContain('项目令牌');
    expect(calls.some(call => /\/upstream$|\/tokens$|\/policies$/.test(call.path))).toBe(false);
  });

  it('does not issue a token after reauthentication fails', async () => {
    rejected['POST /api/v1/auth/reauth'] = 403;
    const wrapper = mountPanel('PROJECT_OWNER');
    await flushPromises();
    await wrapper.findAll('.token-form input')[0]!.setValue('demo-token');
    await wrapper.get('.token-form input[type=datetime-local]').setValue('2026-11-17T12:00');
    await fillReauth(wrapper);
    await wrapper.get('.token-form').trigger('submit');
    await flushPromises();
    expect(calls.some(call => call.path.endsWith('/tokens') && call.method === 'POST')).toBe(false);
    expect(wrapper.get('[role=alert]').text()).toContain('403');
    expect(wrapper.get('.reauth-block input[type=password]').element.value).toBe('');
  });

  it('shows a newly issued token once and clears it on project switch', async () => {
    responses[`POST /api/v1/projects/${projectA}/tokens`] = { token: 'prj_local_one_time_fixture', name: 'demo-token' };
    const wrapper = mountPanel('PROJECT_OWNER');
    await flushPromises();
    await wrapper.findAll('.token-form input')[0]!.setValue('demo-token');
    await wrapper.get('.token-form input[type=datetime-local]').setValue('2026-11-17T12:00');
    await fillReauth(wrapper);
    await wrapper.get('.token-form').trigger('submit');
    await flushPromises();
    expect(wrapper.get('.one-time-secret').text()).toContain('prj_local_one_time_fixture');
    await wrapper.setProps({ projectId: projectB, project: { id: projectB, name: 'B 项目', status: 'ACTIVE' } });
    await flushPromises();
    expect(wrapper.text()).not.toContain('prj_local_one_time_fixture');
    expect(wrapper.find('.one-time-secret').exists()).toBe(false);
  });

  it('does not let a late response from another project restore a one-time token', async () => {
    let resolveIssue!: (response: Response) => void;
    const originalFetch = vi.mocked(fetch);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === `/api/v1/projects/${projectA}/tokens` && init?.method === 'POST') {
        return new Promise<Response>(resolve => { resolveIssue = resolve; });
      }
      return originalFetch(input, init);
    }));
    const wrapper = mountPanel('PROJECT_OWNER');
    await flushPromises();
    await wrapper.findAll('.token-form input')[0]!.setValue('demo-token');
    await wrapper.get('.token-form input[type=datetime-local]').setValue('2026-11-17T12:00');
    await fillReauth(wrapper);
    await wrapper.get('.token-form').trigger('submit');
    await flushPromises();
    await wrapper.setProps({ projectId: projectB, project: { id: projectB, name: 'B 项目', status: 'ACTIVE' } });
    resolveIssue(json({ token: 'prj_late_secret_fixture', name: 'late' }));
    await flushPromises();
    expect(wrapper.text()).not.toContain('prj_late_secret_fixture');
  });

  it('requires confirmation for destructive token actions and reports server failures', async () => {
    responses[`/api/v1/projects/${projectA}/tokens`] = [{ id: 'token-a', name: 'active', status: 'ACTIVE',
      display_prefix: 'prj_abc', display_suffix: '123456', expires_at: '2026-11-17T12:00:00Z', revoked_at: null }];
    const wrapper = mountPanel('PROJECT_OWNER');
    await flushPromises();
    vi.stubGlobal('confirm', vi.fn(() => false));
    await wrapper.get('.manage-list button:last-child').trigger('click');
    expect(calls.some(call => call.path.endsWith('/revoke'))).toBe(false);
    vi.stubGlobal('confirm', vi.fn(() => true));
    rejected[`POST /api/v1/projects/${projectA}/tokens/token-a/revoke`] = 500;
    await wrapper.get('.manage-list button:last-child').trigger('click');
    await flushPromises();
    expect(wrapper.get('[role=alert]').text()).toContain('500');
    expect(wrapper.text()).not.toContain('令牌已撤销，不可恢复');
  });
});
