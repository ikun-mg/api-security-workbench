import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.vue';

const projectId = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';
let taskAllowed = true;
let taskFailure = 0;
let adminNeedsMfa = false;
let confirmedAdmin = false;
let manualTask = false;

function response(body: unknown) {
  return { ok: true, status: 200, json: async () => body, headers: new Headers(), blob: async () => new Blob() };
}

describe('App evidence workbench', () => {
  beforeEach(() => {
    taskAllowed = true;
    taskFailure = 0;
    adminNeedsMfa = false;
    confirmedAdmin = false;
    manualTask = false;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/health/live')) return response({ status: 'ok' });
      if (url.endsWith('/auth/login')) return response({ token: 'usr_test' });
      if (url.endsWith('/auth/me')) return response({ system_role: adminNeedsMfa || confirmedAdmin ? 'SYSTEM_ADMIN' : 'NONE', mfa_enabled: !adminNeedsMfa });
      if (url.endsWith('/auth/mfa/enroll')) return response({ secret: 'TESTTOTPSECRET', otpauth_uri: 'otpauth://totp/test' });
      if (url.endsWith('/auth/mfa/confirm')) { adminNeedsMfa = false; return response({ mfa_enabled: true }); }
      if (url.endsWith('/auth/logout')) return response({ revoked: true });
      if (url.endsWith('/auth/reauth')) return response({ reauthenticated_until: '2026-09-09T12:00:00.000Z' });
      if (url.endsWith('/disposition')) { manualTask = false; return response({ decision: 'CANCEL', replay: false }); }
      if (url.endsWith('/users')) return response([{ id: 'admin-user', email: 'admin@example.test', status: 'ACTIVE' }]);
      if (url.endsWith('/projects')) return response([{ id: projectId, name: '安全验证项目', slug: 'secure', status: 'ACTIVE' }]);
      if (url.endsWith('/members')) return response([{ id: 'member-1', user_id: 'admin-user', role: 'PROJECT_OWNER' }]);
      if (url.endsWith('/upstream')) return { ...response({}), ok: false, status: 404 };
      if (url.endsWith('/tokens')) return response([]);
      if (url.endsWith('/policies')) return response([]);
      if (url.includes('/observability/overview')) return response({ counts: { calls: 1, execution_unknown: 1, denied_events: 2, automation_tasks: 1, manual_required: 0 }, channel: { status: 'ACTIVE', consecutive_failures: 0, probe_attempts: 0 }, updated_at: '2026-09-06T00:00:00.000Z', data_scope: { authority: 'REAL_POSTGRESQL', upstream: 'SIMULATED_HARNESS', missing: [] } });
      if (url.includes('/automation-tasks')) return taskFailure
        ? { ...response({}), ok: false, status: taskFailure }
        : taskAllowed
        ? response({ items: [{ id: 'task-1', type: 'RECONCILE_UNKNOWN', status: manualTask ? 'MANUAL_REQUIRED' : 'SUCCEEDED', attempt_count: 1, last_error_code: manualTask ? 'EVIDENCE_REQUIRED' : null }] })
        : { ...response({}), ok: false, status: 404 };
      if (url.endsWith('/nodes')) return response({ items: [{ instance_id: 'api-a', role: 'api', freshness: 'CURRENT', last_seen_at: '2026-09-06T00:00:00.000Z' }] });
      if (url.includes(`/calls/${requestId}`)) return response({ call: { request_id: requestId }, transitions: [{ metadata: { instance_id: '<img src=x onerror=alert(1)>' } }] });
      if (url.includes('/calls?')) return response({ items: [{ id: 'call-1', request_id: requestId, state: 'EXECUTION_UNKNOWN', model: '<img src=x onerror=alert(1)>', error_code: null, created_at: '2026-09-06T00:00:00.000Z' }] });
      throw new Error(`Unexpected URL: ${url}`);
    }));
  });

  it('logs in and renders authoritative project evidence', async () => {
    const wrapper = mount(App);
    await flushPromises();
    await wrapper.get('input[type=email]').setValue('auditor@example.test');
    await wrapper.get('input[type=password]').setValue('correct horse battery staple');
    await wrapper.get('form').trigger('submit');
    await flushPromises();

    expect(wrapper.text()).toContain('安全验证项目');
    expect(wrapper.text()).toContain('REAL_POSTGRESQL');
    expect(wrapper.text()).toContain('SIMULATED_HARNESS');
    expect(wrapper.text()).toContain('EXECUTION_UNKNOWN');
    expect(wrapper.text()).toContain('RECONCILE_UNKNOWN');
    expect(wrapper.text()).toContain('api-a');
  });

  it('shows one workspace at a time without triggering a search or changing project data', async () => {
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    await wrapper.get('input[type=email]').setValue('auditor@example.test');
    await wrapper.get('input[type=password]').setValue('correct horse battery staple');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.get('#view-modules').isVisible()).toBe(true);
    expect(wrapper.findAll('[data-module]')).toHaveLength(8);
    expect(wrapper.get('#view-experiments').isVisible()).toBe(false);
    expect(wrapper.get('#view-evidence').isVisible()).toBe(false);
    const previous = vi.mocked(fetch).mock.calls.length;
    await wrapper.get('[aria-controls=view-flow]').trigger('click');
    expect(wrapper.get('#view-gateway').isVisible()).toBe(true);
    await wrapper.get('[aria-controls=view-evidence]').trigger('click');
    expect(wrapper.get('#view-evidence').isVisible()).toBe(true);
    expect(wrapper.get('#view-experiments').isVisible()).toBe(false);
    expect(wrapper.get('[aria-controls=view-evidence]').attributes('aria-pressed')).toBe('true');
    await wrapper.get('[aria-controls=view-experiments]').trigger('click');
    expect(wrapper.get('#view-experiments').isVisible()).toBe(true);
    expect(wrapper.get('#view-evidence').isVisible()).toBe(false);
    expect(vi.mocked(fetch).mock.calls.length).toBe(previous);
    expect(wrapper.text()).toContain('SIMULATED_HARNESS');
    wrapper.unmount();
  });

  it('renders hostile evidence as text rather than executable HTML', async () => {
    const wrapper = mount(App);
    await flushPromises();
    await wrapper.get('input[type=email]').setValue('auditor@example.test');
    await wrapper.get('input[type=password]').setValue('correct horse battery staple');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    await wrapper.get('tbody tr[tabindex]').trigger('click');
    await flushPromises();

    expect(wrapper.text()).toContain('<img src=x onerror=alert(1)>');
    expect(wrapper.find('img').exists()).toBe(false);
  });

  it('keeps member-level evidence visible when the task security view is denied', async () => {
    taskAllowed = false;
    const wrapper = mount(App);
    await flushPromises();
    await wrapper.get('input[type=email]').setValue('member@example.test');
    await wrapper.get('input[type=password]').setValue('correct horse battery staple');
    await wrapper.get('form').trigger('submit');
    await flushPromises();

    expect(wrapper.text()).toContain('EXECUTION_UNKNOWN');
    expect(wrapper.text()).toContain('当前角色无权查看任务安全视图');
    expect(wrapper.find('[role=alert]').exists()).toBe(false);
  });

  it('reports task service failures instead of mislabelling them as denied', async () => {
    taskFailure = 500;
    const wrapper = mount(App);
    await flushPromises();
    await wrapper.get('input[type=email]').setValue('auditor@example.test');
    await wrapper.get('input[type=password]').setValue('correct horse battery staple');
    await wrapper.get('form').trigger('submit');
    await flushPromises();

    expect(wrapper.get('[role=alert]').text()).toContain('请求失败（500）');
    expect(wrapper.text()).not.toContain('当前角色无权查看任务安全视图');
  });

  it('revokes the server session before clearing the in-memory session', async () => {
    const wrapper = mount(App);
    await flushPromises();
    await wrapper.get('input[type=email]').setValue('auditor@example.test');
    await wrapper.get('input[type=password]').setValue('correct horse battery staple');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    await wrapper.get('button.quiet').trigger('click');
    await flushPromises();

    const logout = vi.mocked(fetch).mock.calls.find(([input]) => String(input).endsWith('/auth/logout'));
    expect(logout?.[1]).toMatchObject({ method: 'POST' });
    expect(new Headers(logout?.[1]?.headers).get('authorization')).toBe('Bearer usr_test');
    expect(wrapper.find('form').exists()).toBe(true);
  });

  it.each(['logout', '401'])('clears sensitive forms and project state on %s', async reason => {
    confirmedAdmin = true;
    manualTask = true;
    const wrapper = mount(App);
    const login = async () => {
      await wrapper.get('input[type=email]').setValue('admin@example.test');
      await wrapper.get('input[type=password]').setValue('fixture');
      await wrapper.get('form').trigger('submit');
      await flushPromises();
    };
    await login();
    const openForm = async () => {
      await wrapper.get('[aria-controls=view-flow]').trigger('click');
      await wrapper.get('[aria-controls=view-evidence]').trigger('click');
      await wrapper.findAll('button').find(button => button.text() === '人工处置')!.trigger('click');
    };
    await openForm();
    await wrapper.get('.manual-form input[type=password]').setValue('fixture-private');
    await wrapper.get('.manual-form input[inputmode=numeric]').setValue('123456');
    if (reason === '401') {
      taskFailure = 401;
      await wrapper.findAll('button').find(button => button.text() === '刷新')!.trigger('click');
    } else await wrapper.get('button.quiet').trigger('click');
    await flushPromises();
    expect(wrapper.find('input[type=email]').exists()).toBe(true);
    expect(wrapper.find('.manual-form').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('安全验证项目');
    taskFailure = 0;
    await login();
    await openForm();
    expect((wrapper.get('.manual-form input[type=password]').element as HTMLInputElement).value).toBe('');
    expect((wrapper.get('.manual-form input[inputmode=numeric]').element as HTMLInputElement).value).toBe('');
    wrapper.unmount();
  });

  it('forces an administrator through MFA enrollment before loading projects', async () => {
    adminNeedsMfa = true;
    const wrapper = mount(App);
    await flushPromises();
    await wrapper.get('input[type=email]').setValue('admin@example.test');
    await wrapper.get('input[type=password]').setValue('correct horse battery staple');
    await wrapper.get('form').trigger('submit');
    await flushPromises();

    expect(wrapper.text()).toContain('管理员安全初始化');
    expect(wrapper.get('input[readonly]').element.value).toBe('TESTTOTPSECRET');
    await wrapper.get('input[inputmode=numeric]').setValue('123456');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('安全验证项目');
  });

  it('requires reauthentication before submitting a manual disposition', async () => {
    confirmedAdmin = true;
    manualTask = true;
    const wrapper = mount(App);
    await flushPromises();
    await wrapper.get('input[type=email]').setValue('admin@example.test');
    await wrapper.get('input[type=password]').setValue('correct horse battery staple');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    await wrapper.get('table button').trigger('click');
    await wrapper.get('textarea').setValue('The evidence is insufficient, so automation must remain stopped.');
    const passwordInputs = wrapper.findAll('input[type=password]');
    await passwordInputs.at(-1)!.setValue('correct horse battery staple');
    await wrapper.get('.manual-form input[inputmode=numeric]').setValue('123456');
    await wrapper.get('.manual-form').trigger('submit');
    await flushPromises();

    const reauth = vi.mocked(fetch).mock.calls.find(([input]) => String(input).endsWith('/auth/reauth'));
    const disposition = vi.mocked(fetch).mock.calls.find(([input]) => String(input).endsWith('/disposition'));
    expect(reauth?.[1]).toMatchObject({ method: 'POST' });
    expect(disposition?.[1]).toMatchObject({ method: 'POST' });
    expect(wrapper.find('.manual-form').exists()).toBe(false);
  });
});
