import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DataChart from './DataChart.vue';
const engine = vi.hoisted(() => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(), init: vi.fn() }));
vi.mock('../visualization/echarts', () => ({ init: engine.init }));
describe('chart lifecycle and accessibility', () => {
  let media: { matches: boolean; addEventListener: ReturnType<typeof vi.fn>; removeEventListener: ReturnType<typeof vi.fn> };
  let disconnect: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.clearAllMocks();
    media = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    disconnect = vi.fn();
    vi.stubGlobal('matchMedia', vi.fn(() => media));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() { disconnect(); } });
    engine.init.mockImplementation(() => engine);
  });
  afterEach(() => vi.unstubAllGlobals());
  it('renders SVG, reacts to new data and viewport, and releases resources on unmount', async () => {
    const wrapper = mount(DataChart, { props: { label: '实际指标', option: { series: [] } } });
    await flushPromises();
    expect(engine.init).toHaveBeenCalledWith(expect.any(HTMLElement), undefined, { renderer: 'svg' });
    expect(engine.setOption).toHaveBeenCalledWith(expect.objectContaining({ animation: true }), { notMerge: true });
    await wrapper.setProps({ option: { title: { text: 'new' } } });
    expect(engine.setOption).toHaveBeenLastCalledWith(expect.objectContaining({ title: { text: 'new' } }), { notMerge: true });
    window.dispatchEvent(new Event('resize'));
    expect(engine.resize).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    expect(engine.dispose).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(media.removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    window.dispatchEvent(new Event('resize'));
    expect(engine.resize).toHaveBeenCalledTimes(1);
  });
  it('disables animations for reduced-motion users and responds to preference changes', async () => {
    media.matches = true;
    const wrapper = mount(DataChart, { props: { label: '无动画', option: {} } });
    await flushPromises();
    expect(engine.setOption).toHaveBeenLastCalledWith(expect.objectContaining({ animation: false }), { notMerge: true });
    media.matches = false;
    media.addEventListener.mock.calls[0][1]();
    expect(engine.setOption).toHaveBeenLastCalledWith(expect.objectContaining({ animation: true }), { notMerge: true });
    wrapper.unmount();
  });
  it('does not create a chart if unmounted during the async module load', async () => {
    const wrapper = mount(DataChart, { props: { label: '已离开', option: {} } });
    wrapper.unmount();
    await flushPromises();
    expect(engine.init).not.toHaveBeenCalled();
  });
  it('shows a table fallback rather than a fictional chart when initialization fails', async () => {
    engine.init.mockImplementation(() => { throw new Error('renderer unavailable'); });
    const wrapper = mount(DataChart, { props: { label: '失效', option: {} } });
    await flushPromises();
    expect(wrapper.get('[role=status]').text()).toContain('查看实际结果');
    wrapper.unmount();
  });
});
