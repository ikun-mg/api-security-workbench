import { describe, expect, it } from 'vitest';
import { sampleFlow } from './flow.fixture';
import { buildModules } from './modules';

const node = (role: string, freshness = 'CURRENT') => ({ instance_id: role, role, freshness, last_seen_at: '' });
const system = (nodes: ReturnType<typeof node>[]) => ({ ...sampleFlow().system, nodes });
const healthy = sampleFlow({ system: system([node('api'), node('worker')]) });
const find = (flow: Parameters<typeof buildModules>[0], code: string) => buildModules(flow).find(item => item.code === code)!;

describe('module overview', () => {
  it('covers P01 to P08 and shows no data as idle rather than healthy', () => {
    expect(buildModules(null).map(item => item.code)).toEqual(['P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08']);
    expect(buildModules(null).every(item => item.level === 'idle')).toBe(true);
    expect(buildModules(healthy).every(item => item.level === 'ok')).toBe(true);
  });

  it('localizes a stopped worker, a pause, a missing token and a ban to the affected modules', () => {
    const stopped = sampleFlow({ system: system([node('api'), node('worker', 'STALE')]) });
    expect([find(stopped, 'P04').level, find(stopped, 'P05').level, find(stopped, 'P07').level]).toEqual(['ok', 'blocked', 'blocked']);
    const paused = { ...healthy, channel: { status: 'AUTO_PAUSED', last_reason: null, updated_at: null } };
    expect(find(paused, 'P04')).toMatchObject({ level: 'blocked', reason: '通道自动暂停' });
    expect(find({ ...healthy, access: { ...healthy.access, active_tokens: 0 } }, 'P03')).toMatchObject({ level: 'attention', reason: '没有有效令牌' });
    const banned = { ...healthy, disposition: { tasks: [], active_bans: [{ id: 'b', operation: 'RESPONSES' as const, expires_at: '' }] } };
    expect(find(banned, 'P08').level).toBe('attention');
  });

  it('marks sections hidden from a project member as idle', () => {
    const member = { ...healthy, gateway: null, detection: null, disposition: null, audit: null };
    expect(['P05', 'P06', 'P08'].map(code => find(member, code).reason)).toEqual(Array(3).fill('当前角色无权查看'));
  });
});
