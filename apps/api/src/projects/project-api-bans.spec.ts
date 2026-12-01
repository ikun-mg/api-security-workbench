import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { AuditEventEntity, ProjectApiBanEntity } from '../access/access.entities.js';
import type { AuthContext } from '../auth/auth.context.js';
import { validateSync } from 'class-validator';
import { CreateProjectApiBanDto } from './project-api-bans.dto.js';
import { ProjectApiBansService } from './project-api-bans.service.js';

const projectId = '11111111-1111-4111-8111-111111111111';
const actorId = '22222222-2222-4222-8222-222222222222';
const now = new Date('2026-12-01T00:00:00Z');
const context = (role: string) => ({ user: { id: actorId, systemRole: role }, session: {} }) as AuthContext;

function setup() {
  const bans: ProjectApiBanEntity[] = [];
  const audits: AuditEventEntity[] = [];
  const auth = { requireRecentReauthentication: vi.fn() };
  let projectExists = true;
  const manager = {
    async query(sql: string, args: string[]) {
      if (sql.includes('pg_advisory_xact_lock')) return [];
      if (sql.includes('FROM projects')) return projectExists ? [{ id: projectId }] : [];
      if (sql.includes('clock_timestamp() AS now')) return [{ now }];
      if (sql.includes('FROM project_api_bans')) return bans.filter(b => b.projectId === args[0] && b.operation === args[1] && !b.revokedAt && b.expiresAt > now);
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    create<T extends object>(entity: new () => T, value: object): T { return Object.assign(new entity(), value); },
    async save<T>(value: T): Promise<T> {
      if (value instanceof ProjectApiBanEntity) {
        if (!value.createdAt) value.createdAt = now;
        if (!bans.includes(value)) bans.push(value);
      }
      if (value instanceof AuditEventEntity) audits.push(value);
      return value;
    },
    async find(entity: unknown) { if (entity !== ProjectApiBanEntity) throw new Error('Unexpected entity'); return bans; },
    async findOneBy(entity: unknown, where: { id: string; projectId: string }) {
      if (entity !== ProjectApiBanEntity) throw new Error('Unexpected entity');
      return bans.find(b => b.id === where.id && b.projectId === where.projectId) ?? null;
    },
  };
  const dataSource = { transaction: async (work: (m: typeof manager) => Promise<unknown>) => work(manager) } as unknown as DataSource;
  const service = new ProjectApiBansService(dataSource, auth as never);
  return { service, auth, bans, audits, setProjectExists(value: boolean) { projectExists = value; } };
}

describe('administrator project API bans', () => {
  it('rejects arbitrary operation names and timezone-free expiry at DTO boundary', () => {
    const input = Object.assign(new CreateProjectApiBanDto(), {
      operation: '/internal/admin', expires_at: '2026-12-01T12:00:00',
      reason: '受控项目需要单个接口的临时封禁验证，记录明确的测试原因',
    });
    expect(validateSync(input).map(error => error.property).sort()).toEqual(['expires_at', 'operation']);
  });
  it('rejects non-admin and missing recent reauthentication without writing', async () => {
    const f = setup();
    const input = { operation: 'RESPONSES' as const, expires_at: new Date(now.getTime() + 60_000).toISOString(), reason: '受控项目需要单个接口的临时封禁验证，记录明确的测试原因' };
    await expect(f.service.create(context('PROJECT_OWNER'), projectId, input, 'req-1')).rejects.toMatchObject({ status: 403 });
    f.auth.requireRecentReauthentication.mockImplementationOnce(() => { throw new Error('reauth required'); });
    await expect(f.service.create(context('SYSTEM_ADMIN'), projectId, input, 'req-2')).rejects.toThrow('reauth required');
    expect(f.bans).toHaveLength(0); expect(f.audits).toHaveLength(0);
  });

  it('persists exact scope and audit, rejects duplicate, then revokes without deleting history', async () => {
    const f = setup();
    const input = { operation: 'RESPONSES' as const, expires_at: new Date(now.getTime() + 60_000).toISOString(), reason: '受控项目需要单个接口的临时封禁验证，记录明确的测试原因' };
    const first = await f.service.create(context('SYSTEM_ADMIN'), projectId, input, 'req-create');
    expect(first).toMatchObject({ project_id: projectId, operation: 'RESPONSES', active: true });
    expect(f.audits.map(a => a.action)).toEqual(['PROJECT_API_BAN_CREATE']);
    await expect(f.service.create(context('SYSTEM_ADMIN'), projectId, input, 'req-duplicate')).rejects.toMatchObject({ status: 409 });
    const revoked = await f.service.revoke(context('SYSTEM_ADMIN'), projectId, first.id, 'req-revoke');
    expect(revoked.active).toBe(false);
    expect(f.bans).toHaveLength(1);
    expect(f.audits.map(a => a.action)).toEqual(['PROJECT_API_BAN_CREATE', 'PROJECT_API_BAN_REVOKE']);
    await f.service.revoke(context('SYSTEM_ADMIN'), projectId, first.id, 'req-replay');
    expect(f.audits).toHaveLength(2);
  });

  it('rejects missing project, past expiry and duration beyond 24 hours', async () => {
    const f = setup();
    const admin = context('SYSTEM_ADMIN');
    const input = { operation: 'RESPONSES' as const, expires_at: new Date(now.getTime() + 60_000).toISOString(), reason: '受控项目需要单个接口的临时封禁验证，记录明确的测试原因' };
    f.setProjectExists(false);
    await expect(f.service.create(admin, projectId, input, 'req-missing')).rejects.toMatchObject({ status: 404 });
    f.setProjectExists(true);
    await expect(f.service.create(admin, projectId, { ...input, expires_at: now.toISOString() }, 'req-past')).rejects.toMatchObject({ status: 400 });
    await expect(f.service.create(admin, projectId, { ...input, expires_at: new Date(now.getTime() + 25 * 60 * 60 * 1000).toISOString() }, 'req-long')).rejects.toMatchObject({ status: 400 });
    expect(f.bans).toHaveLength(0); expect(f.audits).toHaveLength(0);
  });
});
