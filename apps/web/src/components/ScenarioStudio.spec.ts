import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import ScenarioStudio from './ScenarioStudio.vue';
import DataChart from './DataChart.vue';
vi.mock('./DataChart.vue', () => ({ default: { props: ['option', 'label'], emits: ['select'], template: '<div role="figure" :aria-label="label" />' } }));
const ids = ['normal', 'rule_violation', 'slow_growth', 'retry_outage', 'legitimate_batch'];
const rows = ids.map((id, i) => ({ id, name: id, windows: 100, metrics: { tp: i * 3, tn: 80 - i * 3, fp: 8, fn: 12, recall: .5, false_positive_rate: .1, event_recall: null, median_detection_delay_windows: i } }));
const baseline = rows.map(row => ({ ...row, metrics: { ...row.metrics, fp: 3, tn: row.metrics.tn + 5, recall: .4 } }));
const setup = () => mount(ScenarioStudio, { props: { rows, baseline } });
describe('linked scenario studio', () => {
  it('selects scenario and version without fetching, changes both diagrams and retains exact totals', async () => {
    const wrapper = setup();
    expect(wrapper.get('.scenario-reading').text()).toContain('检出 6');
    await wrapper.findAll('.scenario-switch button')[4].trigger('click');
    expect(wrapper.get('.scenario-reading').text()).toContain('检出 12');
    await wrapper.findAll('.version-switch button')[0].trigger('click');
    expect(wrapper.get('.scenario-reading').text()).toContain('误报 3');
    const links = wrapper.findAllComponents(DataChart)[0].props('option').series[0].links;
    expect(links.reduce((sum: number, l: any) => sum + l.value, 0)).toBe(100);
    expect(wrapper.findAllComponents(DataChart)[1].props('option').series[0].data[0]).toBe(40);
  });
  it('supports chart or keyboard-accessible outcome focus and ignores invalid chart messages', async () => {
    const wrapper = setup(); const chart = wrapper.findAllComponents(DataChart)[0];
    chart.vm.$emit('select', { dataType: 'edge', data: { outcome: 'fn' } }); await wrapper.vm.$nextTick();
    expect(wrapper.get('.focus-explanation').text()).toContain('漏报 FN');
    chart.vm.$emit('select', { dataType: 'edge', data: { outcome: '__proto__' } }); await wrapper.vm.$nextTick();
    expect(wrapper.get('.focus-explanation').text()).toContain('漏报 FN');
    await wrapper.findAll('.outcome-matrix button')[3].trigger('click');
    expect(wrapper.get('.focus-explanation').text()).toContain('看见规则的边界');
    await wrapper.findAll('.outcome-matrix button')[2].trigger('click');
    await wrapper.findAll('.scenario-switch button')[0].trigger('click');
    expect(wrapper.findAll('.outcome-matrix button').every(b => b.attributes('aria-pressed') === 'false')).toBe(true);
  });
  it('manual presentation clamps at both ends, supports arrows/Escape and never auto-advances', async () => {
    const wrapper = setup();
    await wrapper.get('.tour-toggle').trigger('click');
    expect(wrapper.get('.tour-controls').text()).toContain('01 / 05');
    expect(wrapper.findAll('.tour-controls button')[0].attributes('disabled')).toBeDefined();
    for (let n = 0; n < 7; n++) await wrapper.trigger('keydown', { key: 'ArrowRight' });
    expect(wrapper.findAll('.scenario-switch button')[4].attributes('aria-pressed')).toBe('true');
    expect(wrapper.findAll('.tour-controls button')[1].attributes('disabled')).toBeDefined();
    await wrapper.trigger('keydown', { key: 'ArrowLeft' });
    expect(wrapper.findAll('.scenario-switch button')[3].attributes('aria-pressed')).toBe('true');
    await wrapper.trigger('keydown', { key: 'Escape' });
    expect(wrapper.find('.tour-controls').exists()).toBe(false);
    wrapper.unmount();
  });
  it('preserves not-applicable rates and resets presentation on a new report', async () => {
    const wrapper = setup();
    expect(wrapper.get('.version-lens').text()).not.toContain('NaN');
    await wrapper.get('.tour-toggle').trigger('click');
    await wrapper.setProps({ rows: rows.map(r => ({ ...r, metrics: { ...r.metrics, recall: null } })) });
    expect(wrapper.find('.tour-controls').exists()).toBe(false);
    expect(wrapper.get('.version-deltas').text()).toContain('无对应分母');
  });
  it('restores prior body scrolling when a presentation is unmounted', async () => {
    document.body.style.overflow = 'auto';
    const wrapper = setup();
    await wrapper.get('.tour-toggle').trigger('click');
    expect(document.body.style.overflow).toBe('hidden');
    wrapper.unmount();
    expect(document.body.style.overflow).toBe('auto');
    document.body.style.overflow = '';
  });
});
