import { mount } from '@vue/test-utils';
import { expect, it } from 'vitest';
import CallTimeline from './CallTimeline.vue';

it('orders one admission transaction by state when the database timestamps are equal', () => {
  const at = '2026-12-23T08:00:00.000Z';
  const later = '2026-12-23T08:00:05.000Z';
  const wrapper = mount(CallTimeline, { props: { detail: { call: { request_id: 'r-1' },
    transitions: [{ to_state: 'SENDING', created_at: at }, { to_state: 'RECEIVED', created_at: at }, { to_state: 'READY_TO_SEND', created_at: at }, { to_state: 'EXECUTION_UNKNOWN', created_at: later }],
    tasks: [{ type: 'RECONCILE_CALL', status: 'MANUAL_REQUIRED', created_at: later, attempts: [], manual_disposition: null }],
    audit_events: [{ action: 'GATEWAY_ADMITTED', created_at: at, chain_sequence: '1', event_hash: 'abc' }] } } });
  expect(wrapper.findAll('li strong').map(node => node.text())).toEqual(['收到请求', '检查通过，准备发送', '已发往上游', '网关准入', '执行结果未知', '创建自动任务 RECONCILE_CALL']);
});
