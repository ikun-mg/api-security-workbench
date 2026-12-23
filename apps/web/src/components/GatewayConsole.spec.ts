import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import GatewayConsole from './GatewayConsole.vue';
import { sampleFlow } from '../workbench/flow.fixture';

const projectId = '11111111-1111-4111-8111-111111111111';
let gatewayReply: { status: number; body: Record<string, unknown> };
let received: number;
const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const calls = (part: string) => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes(part));
const props = { sessionToken: 'usr_session', projectId, projectToken: 'prj_token', flow: sampleFlow(), canInjectFaults: true };
const press = async (wrapper: ReturnType<typeof mount>, id: string) => { await wrapper.get(`[data-scenario="${id}"]`).trigger('click'); await flushPromises(); };

describe('GatewayConsole', () => {
  beforeEach(() => {
    gatewayReply = { status: 200, body: { request_id: 'req-1', status: 'execution_confirmed', replayed: false } };
    received = 1;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/gateway/')) return json(gatewayReply.status, gatewayReply.body);
      if (url.includes('/upstream-receipts')) return json(200, { received });
      if (url.endsWith('/harness-scenarios')) return json(200, { client_request_id: 'wb-armed' });
      throw new Error(url);
    }));
  });

  it('sends with the project token, keeps the user session separate and checks the independent receipt', async () => {
    const wrapper = mount(GatewayConsole, { props });
    await press(wrapper, 'normal');
    expect((calls('/gateway/')[0][1]!.headers as Record<string, string>).authorization).toBe('Bearer prj_token');
    expect((calls('/upstream-receipts')[0][1]!.headers as Record<string, string>).authorization).toBe('Bearer usr_session');
    expect(wrapper.get('.verdict').text()).toContain('符合预期');
    await wrapper.get('.open-call').trigger('click');
    expect(wrapper.emitted('open-call')).toEqual([['req-1']]);
  });

  it('reports a duplicated upstream execution as a mismatch', async () => {
    received = 2;
    const wrapper = mount(GatewayConsole, { props });
    await press(wrapper, 'normal');
    expect(wrapper.get('.verdict').text()).toContain('与预期不符');
  });

  it('replays the identical body and key', async () => {
    const wrapper = mount(GatewayConsole, { props });
    await press(wrapper, 'normal');
    gatewayReply.body = { ...gatewayReply.body, replayed: true };
    await press(wrapper, 'replay');
    const [first, second] = calls('/gateway/').map(([, init]) => init!);
    expect(second.body).toBe(first.body);
    expect((second.headers as Record<string, string>)['idempotency-key']).toBe((first.headers as Record<string, string>)['idempotency-key']);
    expect(wrapper.get('.gates .answered').text()).toContain('重复请求');
  });

  it('does not treat a rejected project token as an expired user session', async () => {
    gatewayReply = { status: 401, body: { request_id: 'entry', status: 401, code: 'REQUEST_REJECTED' } };
    received = 0;
    const wrapper = mount(GatewayConsole, { props });
    await press(wrapper, 'bad-token');
    expect(wrapper.emitted('session-expired')).toBeUndefined();
    expect(wrapper.get('.gates .stopped').text()).toContain('令牌校验');
    expect(wrapper.find('.open-call').exists()).toBe(false);
  });

  it('arms faults through the authorized endpoint and blocks them for other roles', async () => {
    gatewayReply = { status: 202, body: { request_id: 'req-2', status: 'execution_unknown', replayed: false } };
    const wrapper = mount(GatewayConsole, { props });
    await press(wrapper, 'timeout-unknown');
    expect(JSON.parse(String(calls('/gateway/')[0][1]!.body)).client_request_id).toBe('wb-armed');
    await wrapper.setProps({ canInjectFaults: false });
    expect(wrapper.get('[data-scenario="timeout-unknown"]').attributes('disabled')).toBeDefined();
  });

  it('forgets results when the project changes', async () => {
    const wrapper = mount(GatewayConsole, { props });
    await press(wrapper, 'normal');
    await wrapper.setProps({ projectId: '22222222-2222-4222-8222-222222222222' });
    expect(wrapper.find('.verdict').exists()).toBe(false);
    expect(wrapper.get('[data-scenario="replay"]').attributes('disabled')).toBeDefined();
  });
});
