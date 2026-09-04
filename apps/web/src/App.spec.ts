import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.vue';

describe('App', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers({ 'x-request-id': 'dashboard-test' }),
      }),
    );
  });

  it('shows the API liveness result and request id', async () => {
    const wrapper = mount(App);
    await flushPromises();

    expect(wrapper.text()).toContain('API 安全调用与自动化管控系统');
    expect(wrapper.text()).toContain('online');
    expect(wrapper.text()).toContain('dashboard-test');
  });
});
