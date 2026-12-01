import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, IsNull, MoreThan } from 'typeorm';
import { AuditEventEntity, ProjectApiBanEntity } from '../access/access.entities.js';
import type { AuthContext } from '../auth/auth.context.js';
import { AuthService } from '../auth/auth.service.js';
import type { CreateProjectApiBanDto } from './project-api-bans.dto.js';

const MAX_DURATION_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ProjectApiBansService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource, private readonly auth: AuthService) {}

  private requireAdministrator(context: AuthContext): void {
    if (context.user.systemRole !== 'SYSTEM_ADMIN') throw new ForbiddenException('Operation is not permitted');
  }

  async create(context: AuthContext, projectId: string, input: CreateProjectApiBanDto, requestId: string) {
    this.requireAdministrator(context);
    this.auth.requireRecentReauthentication(context);
    const expiresAt = new Date(input.expires_at);
    if (!Number.isFinite(expiresAt.getTime())) throw new BadRequestException('Invalid expiry');
    const reason = input.reason.trim();
    if (reason.length < 20) throw new BadRequestException('A specific reason is required');
    return this.dataSource.transaction(async manager => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`gateway-admission:${projectId}`]);
      const projects = await manager.query<Array<{ id: string }>>('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
      if (!projects.length) throw new NotFoundException('Resource not found');
      const [clock] = await manager.query<Array<{ now: Date }>>('SELECT clock_timestamp() AS now');
      const until = expiresAt.getTime() - new Date(clock.now).getTime();
      if (until < 1_000 || until > MAX_DURATION_MS) throw new BadRequestException('Expiry must be within 1 second and 24 hours');
      const existing = await manager.query<Array<{ id: string }>>(`SELECT id FROM project_api_bans
        WHERE project_id=$1 AND operation=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp() LIMIT 1`,
      [projectId, input.operation]);
      if (existing.length) throw new ConflictException('An active ban already exists for this operation');
      const ban = await manager.save(manager.create(ProjectApiBanEntity, {
        id: randomUUID(), projectId, operation: input.operation, reason, createdBy: context.user.id,
        requestId, expiresAt, revokedAt: null, revokedBy: null,
      }));
      await manager.save(manager.create(AuditEventEntity, {
        id: randomUUID(), projectId, actorUserId: context.user.id, requestId,
        action: 'PROJECT_API_BAN_CREATE', outcome: 'SUCCESS', resourceType: 'PROJECT_API_BAN',
        resourceId: ban.id, metadata: { operation: ban.operation, expires_at: ban.expiresAt.toISOString() },
      }));
      return this.publicBan(ban, true);
    });
  }

  async list(context: AuthContext, projectId: string) {
    this.requireAdministrator(context);
    const bans = await this.dataSource.transaction(async manager => {
      const projects = await manager.query<Array<{ id: string }>>('SELECT id FROM projects WHERE id=$1', [projectId]);
      if (!projects.length) throw new NotFoundException('Resource not found');
      const [clock] = await manager.query<Array<{ now: Date }>>('SELECT clock_timestamp() AS now');
      const active = await manager.find(ProjectApiBanEntity, { where: { projectId, revokedAt: IsNull(), expiresAt: MoreThan(new Date(clock.now)) } });
      const recent = await manager.find(ProjectApiBanEntity, { where: { projectId }, order: { createdAt: 'DESC' }, take: 100 });
      const rows = [...new Map([...active, ...recent].map(row => [row.id, row])).values()]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return rows.map(row => this.publicBan(row, !row.revokedAt && row.expiresAt > new Date(clock.now)));
    });
    return bans;
  }

  async revoke(context: AuthContext, projectId: string, banId: string, requestId: string) {
    this.requireAdministrator(context);
    this.auth.requireRecentReauthentication(context);
    return this.dataSource.transaction(async manager => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`gateway-admission:${projectId}`]);
      const ban = await manager.findOneBy(ProjectApiBanEntity, { id: banId, projectId });
      if (!ban) throw new NotFoundException('Resource not found');
      if (ban.revokedAt) return this.publicBan(ban, false);
      const [clock] = await manager.query<Array<{ now: Date }>>('SELECT clock_timestamp() AS now');
      if (ban.expiresAt <= new Date(clock.now)) return this.publicBan(ban, false);
      ban.revokedAt = new Date(clock.now);
      ban.revokedBy = context.user.id;
      await manager.save(ban);
      await manager.save(manager.create(AuditEventEntity, {
        id: randomUUID(), projectId, actorUserId: context.user.id, requestId,
        action: 'PROJECT_API_BAN_REVOKE', outcome: 'SUCCESS', resourceType: 'PROJECT_API_BAN',
        resourceId: ban.id, metadata: { operation: ban.operation },
      }));
      return this.publicBan(ban, false);
    });
  }

  private publicBan(ban: ProjectApiBanEntity, active: boolean) {
    return { id: ban.id, project_id: ban.projectId, operation: ban.operation,
      reason: ban.reason, expires_at: ban.expiresAt.toISOString(), created_at: ban.createdAt.toISOString(),
      created_by: ban.createdBy, revoked_at: ban.revokedAt?.toISOString() ?? null, active };
  }
}
