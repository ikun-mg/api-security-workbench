import { describe, expect, it } from 'vitest';
import { buildStages, expectationFor, matches, SCENARIOS, stoppedAt, type Flow, type ScenarioId } from './flow';
import { sampleFlow } from './flow.fixture';

const scenario = (id: ScenarioId) => SCENARIOS.find(item => item.id === id)!;
const level = (flow: Flow, id: string) => buildStages(flow).find(item => item.id === id)?.level;

describe('flow stages', () => {
  it('distinguishes healthy, paused, disabled and restricted stages', () => {
    expect(buildStages(sampleFlow()).map(item => item.level)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
    const paused = sampleFlow({ channel: { status: 'AUTO_PAUSED', last_reason: 'ONLINE_FIXED_RULE_CONFIRMED', updated_at: null } });
    expect(level(paused, 'gateway')).toBe('blocked');
    expect(level(paused, 'disposition')).toBe('blocked');
    expect(level(sampleFlow({ detection: { mode: 'DISABLED', auto_pause: false, windows: 0, matched: 0, latest_window: null } }), 'online')).toBe('idle');
    expect(level(sampleFlow({ access: { members: 1, active_tokens: 0, policy_version: null, upstream_configured: false } }), 'access')).toBe('attention');
    const member = buildStages(sampleFlow({ gateway: null, detection: null, disposition: null, audit: null }));
    expect(member.find(item => item.id === 'audit')).toMatchObject({ level: 'idle', detail: '当前角色无权查看' });
    expect(buildStages(null).every(item => item.level === 'idle')).toBe(true);
  });
});

describe('gateway result interpretation', () => {
  const at = (http: number, code = '', replayed = false) => stoppedAt({ http, code, replayed, requestId: null });
  it('maps response codes to the gateway check order and does not guess on server errors', () => {
    expect(at(200)).toBeNull();
    expect(at(202)).toBeNull();
    expect(at(200, '', true)).toBe('重复请求');
    expect(at(401, 'REQUEST_REJECTED')).toBe('令牌校验');
    expect(at(400, 'REQUEST_REJECTED')).toBe('格式校验');
    expect(at(403, 'API_TEMP_BANNED')).toBe('接口封禁');
    expect(at(503, 'CHANNEL_PAUSED')).toBe('通道状态');
    expect(at(429, 'RATE_LIMITED')).toBe('频率与并发');
    expect(at(500, 'INTERNAL_ERROR')).toBeUndefined();
  });

  it('expects a ban or pause to override the normal outcome only where the gateway checks it first', () => {
    const banned = sampleFlow({ disposition: { tasks: [], active_bans: [{ id: 'b', operation: 'RESPONSES', expires_at: '' }] } });
    expect(expectationFor(scenario('normal'), banned, 'RESPONSES')).toMatchObject({ http: 403, code: 'API_TEMP_BANNED', receipts: 0 });
    expect(expectationFor(scenario('normal'), banned, 'HARNESS_ECHO')).toMatchObject({ http: 200 });
    expect(expectationFor(scenario('model'), banned, 'RESPONSES')).toMatchObject({ http: 400 });
    const paused = sampleFlow({ channel: { status: 'AUTO_PAUSED', last_reason: null, updated_at: null } });
    expect(expectationFor(scenario('normal'), paused, 'RESPONSES')).toMatchObject({ http: 503, code: 'CHANNEL_PAUSED' });
    expect(expectationFor(scenario('replay'), paused, 'RESPONSES')).toMatchObject({ http: 200, replayed: true });
  });

  it('fails a match on a wrong receipt count and stays undecided when receipts are unavailable', () => {
    const expected = expectationFor(scenario('normal'), sampleFlow(), 'RESPONSES');
    const result = { http: 200, code: '', replayed: false, requestId: 'r', status: 'execution_confirmed' };
    expect(matches(expected, result, 1)).toBe(true);
    expect(matches(expected, result, 2)).toBe(false);
    expect(matches(expected, result, null)).toBeNull();
    expect(matches(expected, { ...result, replayed: true }, 1)).toBe(false);
  });
});
