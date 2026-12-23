import type { Flow } from './flow';

export function sampleFlow(overrides: Partial<Flow> = {}): Flow {
  return { project: { id: 'p', name: '安全验证项目', status: 'ACTIVE' }, generated_at: '2026-12-23T00:00:00.000Z', recent_window_minutes: 10,
    traffic: [{ minute: '2026-12-23T00:00:00.000Z', admitted: 3, denied: 1 }],
    system: { database: 'CONNECTED', migrations: 19, harness: 'READY', upstream_mode: 'harness', answered_by: 'api-1', nodes: [] },
    access: { members: 1, active_tokens: 1, policy_version: 1, upstream_configured: true },
    calls: [{ key: 'EXECUTION_CONFIRMED', total: 3, recent: 1 }],
    channel: { status: 'ACTIVE', last_reason: null, updated_at: null },
    gateway: { policy: { version: 1, max_requests_per_minute: 60, max_concurrency: 4, max_input_chars: 100 }, denials: [{ key: 'POLICY_DENIED', total: 2, recent: 0 }], replays: { total: 1, recent: 0 } },
    detection: { mode: 'OBSERVE', auto_pause: false, windows: 2, matched: 0, latest_window: null },
    disposition: { tasks: [], active_bans: [] }, audit: { total: 5, events: [] }, restricted_sections: [], ...overrides };
}
