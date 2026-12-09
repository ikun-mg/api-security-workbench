import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, IsNull, Repository } from 'typeorm';
import {
  AuditEventEntity,
  MembershipEntity,
  PolicyVersionEntity,
  ProjectEntity,
  ProjectTokenEntity,
  UpstreamCredentialEntity,
  UpstreamProbeEntity,
  UpstreamServiceEntity,
  UserEntity,
} from '../access/access.entities.js';
import type { AuthContext } from '../auth/auth.context.js';
import { AuthService } from '../auth/auth.service.js';
import { getEnvironment } from '../config/environment.js';
import { encryptValue, issueOpaqueToken, tokenDigest } from '../security/secrets.js';
import type {
  AddMemberDto,
  CreatePolicyDto,
  CreateProjectDto,
  CreateProjectTokenDto,
  TransferOwnerDto,
  UpdateProjectStatusDto,
  UpdateProjectTokenStatusDto,
  UpsertUpstreamDto,
} from './projects.dto.js';

@Injectable()
export class ProjectsService {
  constructor(
    @InjectRepository(ProjectEntity) private readonly projects: Repository<ProjectEntity>,
    @InjectRepository(MembershipEntity) private readonly memberships: Repository<MembershipEntity>,
    @InjectRepository(UserEntity) private readonly users: Repository<UserEntity>,
    @InjectRepository(ProjectTokenEntity) private readonly projectTokens: Repository<ProjectTokenEntity>,
    @InjectRepository(UpstreamServiceEntity) private readonly upstreams: Repository<UpstreamServiceEntity>,
    @InjectRepository(UpstreamCredentialEntity) private readonly credentials: Repository<UpstreamCredentialEntity>,
    @InjectRepository(UpstreamProbeEntity) private readonly probes: Repository<UpstreamProbeEntity>,
    @InjectRepository(PolicyVersionEntity) private readonly policies: Repository<PolicyVersionEntity>,
    @InjectRepository(AuditEventEntity) private readonly auditEvents: Repository<AuditEventEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authService: AuthService,
  ) {}

  async createProject(context: AuthContext, input: CreateProjectDto, requestId: string) {
    this.requireSystemAdmin(context);
    this.authService.requireRecentReauthentication(context);
    const owner = await this.users.findOneBy({ id: input.owner_user_id, status: 'ACTIVE' });
    if (!owner) throw new NotFoundException('Resource not found');
    return this.dataSource.transaction(async (manager) => {
      const project = manager.create(ProjectEntity, {
        id: randomUUID(),
        slug: input.slug,
        name: input.name,
        status: 'ACTIVE',
        createdBy: context.user.id,
      });
      await manager.save(project);
      await manager.save(
        manager.create(MembershipEntity, {
          id: randomUUID(),
          projectId: project.id,
          userId: owner.id,
          role: 'PROJECT_OWNER',
          createdBy: context.user.id,
        }),
      );
      await this.audit(manager.getRepository(AuditEventEntity), context, requestId, 'PROJECT_CREATE', 'PROJECT', project.id, project.id);
      return publicProject(project);
    });
  }

  async listProjects(context: AuthContext, requestId: string) {
    if (context.user.systemRole === 'SYSTEM_ADMIN') {
      const rows = (await this.projects.find({ order: { createdAt: 'DESC' } })).map(publicProject);
      await this.audit(this.auditEvents, context, requestId, 'PROJECT_LIST_ALL', 'PROJECT_COLLECTION', null, null);
      return rows;
    }
    const rows = await this.projects
      .createQueryBuilder('project')
      .innerJoin(MembershipEntity, 'membership', 'membership.project_id = project.id')
      .where('membership.user_id = :userId', { userId: context.user.id })
      .orderBy('project.created_at', 'DESC')
      .getMany();
    return rows.map(publicProject);
  }

  async getProject(context: AuthContext, projectId: string, requestId: string) {
    const project = await this.projects.findOneBy({ id: projectId });
    if (!project) throw new NotFoundException('Resource not found');
    if (context.user.systemRole !== 'SYSTEM_ADMIN') {
      const membership = await this.memberships.findOneBy({ projectId, userId: context.user.id });
      if (!membership) {
        await this.auditDenied(context, requestId, 'PROJECT_READ', 'PROJECT', project.id, project.id);
        throw new NotFoundException('Resource not found');
      }
    }
    return publicProject(project);
  }

  async updateProjectStatus(
    context: AuthContext,
    projectId: string,
    input: UpdateProjectStatusDto,
    requestId: string,
  ) {
    this.requireSystemAdmin(context);
    this.authService.requireRecentReauthentication(context);
    const project = await this.projects.findOneBy({ id: projectId });
    if (!project) throw new NotFoundException('Resource not found');
    if (project.status !== input.status) {
      await this.dataSource.transaction(async (manager) => {
        await this.lockGatewayAdmission(manager, projectId);
        const current = await manager.findOneBy(ProjectEntity, { id: projectId });
        if (!current) throw new NotFoundException('Resource not found');
        current.status = input.status;
        await manager.save(current);
        await this.audit(manager.getRepository(AuditEventEntity), context, requestId, 'PROJECT_STATUS_UPDATE', 'PROJECT', current.id, current.id);
        Object.assign(project, current);
      });
    }
    return publicProject(project);
  }

  async listMembers(context: AuthContext, projectId: string) {
    await this.requireProjectReader(context, projectId);
    const rows = await this.memberships.find({ where: { projectId }, order: { createdAt: 'ASC' } });
    return rows.map(publicMembership);
  }

  async addMember(context: AuthContext, projectId: string, input: AddMemberDto, requestId: string) {
    await this.requireProjectManager(context, projectId, requestId, 'MEMBERSHIP_UPSERT');
    this.authService.requireRecentReauthentication(context);
    const user = await this.users.findOneBy({ id: input.user_id, status: 'ACTIVE' });
    if (!user) throw new NotFoundException('Resource not found');
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(MembershipEntity);
      await this.lockMembershipChange(manager, context, projectId);
      const existing = await repository.findOne({ where: { projectId, userId: user.id }, lock: { mode: 'pessimistic_write' } });
      if (existing?.role === 'PROJECT_OWNER') throw new ForbiddenException('Use transferOwner to change project ownership');
      const membership = existing ?? repository.create({
        id: randomUUID(),
        projectId,
        userId: user.id,
        createdBy: context.user.id,
      });
      membership.role = input.role;
      await manager.save(membership);
      await this.audit(manager.getRepository(AuditEventEntity), context, requestId, 'MEMBERSHIP_UPSERT', 'MEMBERSHIP', membership.id, projectId);
      return { id: membership.id, project_id: projectId, user_id: user.id, role: membership.role };
    });
  }

  async removeMember(context: AuthContext, projectId: string, userId: string, requestId: string) {
    await this.requireProjectManager(context, projectId, requestId, 'MEMBERSHIP_REMOVE');
    this.authService.requireRecentReauthentication(context);
    return this.dataSource.transaction(async (manager) => {
      await this.lockMembershipChange(manager, context, projectId);
      const membership = await manager.findOne(MembershipEntity, { where: { projectId, userId }, lock: { mode: 'pessimistic_write' } });
      if (!membership) throw new NotFoundException('Resource not found');
      if (membership.role === 'PROJECT_OWNER') throw new ForbiddenException('Use transferOwner before removing the owner');
      await manager.delete(MembershipEntity, { id: membership.id });
      await this.audit(manager.getRepository(AuditEventEntity), context, requestId, 'MEMBERSHIP_REMOVE', 'MEMBERSHIP', membership.id, projectId);
      return { id: membership.id, removed: true };
    });
  }

  private async lockMembershipChange(manager: EntityManager, context: AuthContext, projectId: string) {
    const project = await manager.findOne(ProjectEntity, { where: { id: projectId, status: 'ACTIVE' }, lock: { mode: 'pessimistic_write' } });
    if (!project) throw new NotFoundException('Resource not found');
    await this.requireProjectManagerInTransaction(manager, context, projectId);
  }

  async transferOwner(context: AuthContext, projectId: string, input: TransferOwnerDto, requestId: string) {
    await this.requireProjectManager(context, projectId, requestId, 'PROJECT_OWNER_TRANSFER');
    this.authService.requireRecentReauthentication(context);
    return this.dataSource.transaction(async (manager) => {
      await this.lockMembershipChange(manager, context, projectId);
      const targetUser = await manager.findOneBy(UserEntity, { id: input.new_owner_user_id, status: 'ACTIVE' });
      if (!targetUser) throw new NotFoundException('Resource not found');
      const currentOwner = await manager.findOneBy(MembershipEntity, { projectId, role: 'PROJECT_OWNER' });
      if (!currentOwner) throw new NotFoundException('Resource not found');
      if (currentOwner.userId === targetUser.id) return publicMembership(currentOwner);
      let target = await manager.findOneBy(MembershipEntity, { projectId, userId: targetUser.id });
      target ??= manager.create(MembershipEntity, {
        id: randomUUID(),
        projectId,
        userId: targetUser.id,
        createdBy: context.user.id,
      });
      currentOwner.role = 'PROJECT_MEMBER';
      target.role = 'PROJECT_OWNER';
      await manager.save([currentOwner, target]);
      await this.audit(manager.getRepository(AuditEventEntity), context, requestId, 'PROJECT_OWNER_TRANSFER', 'MEMBERSHIP', target.id, projectId);
      return publicMembership(target);
    });
  }

  async listAuditEvents(context: AuthContext, projectId: string, requestId: string) {
    await this.assertActiveProject(projectId);
    if (context.user.systemRole !== 'SYSTEM_ADMIN') {
      const membership = await this.memberships.findOneBy({ projectId, userId: context.user.id });
      if (!membership || !['PROJECT_OWNER', 'AUDITOR'].includes(membership.role)) {
        await this.auditDenied(context, requestId, 'AUDIT_READ', 'PROJECT', projectId, projectId);
        throw new NotFoundException('Resource not found');
      }
    }
    const events = await this.auditEvents.find({
      where: { projectId },
      order: { createdAt: 'DESC' },
      take: 100,
    });
    await this.audit(this.auditEvents, context, requestId, 'AUDIT_READ', 'PROJECT', projectId, projectId);
    return events.map((event) => ({
      id: event.id,
      project_id: event.projectId,
      actor_user_id: event.actorUserId,
      request_id: event.requestId,
      action: event.action,
      outcome: event.outcome,
      resource_type: event.resourceType,
      resource_id: event.resourceId,
      chain_sequence: event.chainSequence,
      previous_hash: event.previousHash?.toString('hex') ?? null,
      event_hash: event.eventHash.toString('hex'),
      created_at: event.createdAt,
    }));
  }

  async issueProjectToken(
    context: AuthContext,
    projectId: string,
    input: CreateProjectTokenDto,
    requestId: string,
  ) {
    await this.requireProjectManager(context, projectId, requestId, 'PROJECT_TOKEN_ISSUE');
    this.authService.requireRecentReauthentication(context);
    const expiresAt = new Date(input.expires_at);
    if (expiresAt.getTime() <= Date.now() || expiresAt.getTime() > Date.now() + 366 * 86_400_000) {
      throw new ForbiddenException('Token expiry is outside the allowed range');
    }
    const token = issueOpaqueToken('prj');
    return this.dataSource.transaction(async (manager) => {
      const entity = manager.create(ProjectTokenEntity, {
        id: randomUUID(), projectId, name: input.name, status: 'ACTIVE',
        tokenDigest: tokenDigest(token, getEnvironment().tokenPepper),
        displayPrefix: token.slice(0, 12), displaySuffix: token.slice(-6),
        expiresAt, revokedAt: null, createdBy: context.user.id,
      });
      await manager.save(entity);
      await this.audit(manager.getRepository(AuditEventEntity), context, requestId, 'PROJECT_TOKEN_ISSUE', 'PROJECT_TOKEN', entity.id, projectId);
      return { id: entity.id, project_id: projectId, name: entity.name, token, expires_at: expiresAt.toISOString() };
    });
  }

  async listProjectTokens(context: AuthContext, projectId: string) {
    await this.requireProjectSecurityReader(context, projectId);
    return (await this.projectTokens.find({ where: { projectId }, order: { createdAt: 'DESC' } })).map(publicProjectToken);
  }

  async updateProjectTokenStatus(
    context: AuthContext,
    projectId: string,
    tokenId: string,
    input: UpdateProjectTokenStatusDto,
    requestId: string,
  ) {
    await this.requireProjectManager(context, projectId, requestId, 'PROJECT_TOKEN_STATUS_UPDATE');
    this.authService.requireRecentReauthentication(context);
    return this.dataSource.transaction(async (manager) => {
      await this.lockGatewayAdmission(manager, projectId);
      await this.requireProjectManagerInTransaction(manager, context, projectId);
      const entity = await manager.findOneBy(ProjectTokenEntity, { id: tokenId, projectId });
      if (!entity || entity.revokedAt) throw new NotFoundException('Resource not found');
      if (entity.status !== input.status) {
        entity.status = input.status;
        await manager.save(entity);
        await this.audit(manager.getRepository(AuditEventEntity), context, requestId, 'PROJECT_TOKEN_STATUS_UPDATE', 'PROJECT_TOKEN', entity.id, projectId);
      }
      return publicProjectToken(entity);
    });
  }

  async rotateProjectToken(
    context: AuthContext,
    projectId: string,
    tokenId: string,
    input: CreateProjectTokenDto,
    requestId: string,
  ) {
    await this.requireProjectManager(context, projectId, requestId, 'PROJECT_TOKEN_ROTATE');
    this.authService.requireRecentReauthentication(context);
    const expiresAt = this.parseTokenExpiry(input.expires_at);
    return this.dataSource.transaction(async (manager) => {
      await this.lockGatewayAdmission(manager, projectId);
      await this.requireProjectManagerInTransaction(manager, context, projectId);
      const current = await manager.findOneBy(ProjectTokenEntity, { id: tokenId, projectId });
      if (!current || current.revokedAt) throw new NotFoundException('Resource not found');
      current.revokedAt = new Date();
      await manager.save(current);
      const token = issueOpaqueToken('prj');
      const replacement = manager.create(ProjectTokenEntity, {
        id: randomUUID(),
        projectId,
        name: input.name,
        status: 'ACTIVE',
        tokenDigest: tokenDigest(token, getEnvironment().tokenPepper),
        displayPrefix: token.slice(0, 12),
        displaySuffix: token.slice(-6),
        expiresAt,
        revokedAt: null,
        createdBy: context.user.id,
      });
      await manager.save(replacement);
      await this.audit(manager.getRepository(AuditEventEntity), context, requestId, 'PROJECT_TOKEN_ROTATE', 'PROJECT_TOKEN', replacement.id, projectId);
      return { ...publicProjectToken(replacement), token, replaced_token_id: current.id };
    });
  }

  async revokeProjectToken(context: AuthContext, projectId: string, tokenId: string, requestId: string) {
    await this.requireProjectManager(context, projectId, requestId, 'PROJECT_TOKEN_REVOKE');
    return this.dataSource.transaction(async (manager) => {
      await this.lockGatewayAdmission(manager, projectId);
      await this.requireProjectManagerInTransaction(manager, context, projectId);
      const entity = await manager.findOneBy(ProjectTokenEntity, { id: tokenId, projectId });
      if (!entity) throw new NotFoundException('Resource not found');
      if (!entity.revokedAt) {
        entity.revokedAt = new Date();
        entity.status = 'DISABLED';
        await manager.save(entity);
        await this.audit(manager.getRepository(AuditEventEntity), context, requestId, 'PROJECT_TOKEN_REVOKE', 'PROJECT_TOKEN', entity.id, projectId);
      }
      return { id: entity.id, revoked_at: entity.revokedAt.toISOString() };
    });
  }

  async upsertUpstream(context: AuthContext, projectId: string, input: UpsertUpstreamDto, requestId: string) {
    this.requireSystemAdmin(context);
    this.authService.requireRecentReauthentication(context);
    if (normalizeBaseUrl(input.base_url) !== 'https://api.openai.com/v1') {
      throw new ForbiddenException('Upstream destination is not allowed');
    }
    const encrypted = encryptValue(input.api_key, getEnvironment().credentialMasterKey);
    return this.dataSource.transaction(async (manager) => {
      const project = await manager.findOne(ProjectEntity, {
        where: { id: projectId, status: 'ACTIVE' }, lock: { mode: 'pessimistic_write' },
      });
      if (!project) throw new NotFoundException('Resource not found');
      let service = await manager.findOneBy(UpstreamServiceEntity, { projectId, kind: input.kind });
      service ??= manager.create(UpstreamServiceEntity, { id: randomUUID(), projectId, kind: input.kind });
      Object.assign(service, {
        baseUrl: normalizeBaseUrl(input.base_url),
        allowedModel: input.allowed_model,
        status: 'ACTIVE',
        updatedBy: context.user.id,
      });
      await manager.save(service);
      await manager.update(
        UpstreamCredentialEntity,
        { projectId, upstreamServiceId: service.id, supersededAt: IsNull() },
        { supersededAt: new Date() },
      );
      await manager.save(
        manager.create(UpstreamCredentialEntity, {
          id: randomUUID(),
          projectId,
          upstreamServiceId: service.id,
          ...encrypted,
          keyVersion: 1,
          rotatedBy: context.user.id,
          supersededAt: null,
        }),
      );
      await this.audit(manager.getRepository(AuditEventEntity), context, requestId, 'UPSTREAM_ROTATE', 'UPSTREAM_SERVICE', service.id, projectId);
      return {
        id: service.id,
        project_id: projectId,
        kind: service.kind,
        base_url: service.baseUrl,
        allowed_model: service.allowedModel,
        credential_configured: true,
      };
    });
  }

  async getUpstream(context: AuthContext, projectId: string) {
    await this.requireProjectSecurityReader(context, projectId);
    const upstream = await this.upstreams.findOneBy({ projectId, kind: 'OPENAI_RESPONSES' });
    if (!upstream) throw new NotFoundException('Resource not found');
    const active = await this.credentials.countBy({ projectId, upstreamServiceId: upstream.id, supersededAt: IsNull() });
    return publicUpstream(upstream, active > 0);
  }

  async probeUpstream(context: AuthContext, projectId: string, requestId: string) {
    await this.requireProjectManager(context, projectId, requestId, 'UPSTREAM_PROBE');
    this.authService.requireRecentReauthentication(context);
    const upstream = await this.upstreams.findOneBy({ projectId, kind: 'OPENAI_RESPONSES', status: 'ACTIVE' });
    if (!upstream) throw new NotFoundException('Resource not found');
    const environment = getEnvironment();
    if (environment.upstreamMode !== 'harness' || !environment.harnessBaseUrl) {
      throw new ForbiddenException('Real upstream probes require WF-08 authorization');
    }

    const startedAt = Date.now();
    let outcome: 'SUCCEEDED' | 'FAILED' = 'FAILED';
    let httpStatus: number | null = null;
    let errorCode: string | null = null;
    try {
      const response = await fetch(`${environment.harnessBaseUrl.replace(/\/$/, '')}/health/live`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(3_000),
      });
      httpStatus = response.status;
      outcome = response.ok ? 'SUCCEEDED' : 'FAILED';
      errorCode = response.ok ? null : `HTTP_${response.status}`;
      await response.body?.cancel();
    } catch (error) {
      errorCode = error instanceof DOMException && error.name === 'TimeoutError' ? 'TIMEOUT' : 'CONNECTION_FAILED';
    }

    return this.dataSource.transaction(async (manager) => {
      const probe = manager.create(UpstreamProbeEntity, {
        id: randomUUID(),
        projectId,
        upstreamServiceId: upstream.id,
        requestId,
        mode: 'HARNESS',
        outcome,
        httpStatus,
        latencyMs: Date.now() - startedAt,
        errorCode,
        createdBy: context.user.id,
      });
      await manager.save(probe);
      await manager.save(
        manager.create(AuditEventEntity, {
          id: randomUUID(),
          projectId,
          actorUserId: context.user.id,
          requestId,
          action: 'UPSTREAM_PROBE',
          outcome,
          resourceType: 'UPSTREAM_PROBE',
          resourceId: probe.id,
          metadata: { mode: 'HARNESS', http_status: httpStatus, error_code: errorCode },
        }),
      );
      return publicUpstreamProbe(probe);
    });
  }

  async listUpstreamProbes(context: AuthContext, projectId: string) {
    await this.requireProjectSecurityReader(context, projectId);
    return (await this.probes.find({ where: { projectId }, order: { createdAt: 'DESC' }, take: 100 })).map(publicUpstreamProbe);
  }

  async createPolicy(context: AuthContext, projectId: string, input: CreatePolicyDto, requestId: string) {
    await this.requireProjectManager(context, projectId, requestId, 'POLICY_CREATE');
    this.authService.requireRecentReauthentication(context);
    return this.dataSource.transaction('SERIALIZABLE', async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [projectId]);
      const latest = await manager.findOne(PolicyVersionEntity, {
        where: { projectId },
        order: { version: 'DESC' },
      });
      const policy = manager.create(PolicyVersionEntity, {
        id: randomUUID(),
        projectId,
        version: (latest?.version ?? 0) + 1,
        allowedEndpoint: input.allowed_endpoint,
        allowedModel: input.allowed_model,
        maxRequestsPerMinute: input.max_requests_per_minute,
        maxConcurrency: input.max_concurrency,
        maxInputChars: input.max_input_chars,
        effectiveAt: new Date(),
        createdBy: context.user.id,
      });
      await manager.save(policy);
      await this.audit(manager.getRepository(AuditEventEntity), context, requestId, 'POLICY_CREATE', 'POLICY_VERSION', policy.id, projectId);
      return publicPolicy(policy);
    });
  }

  async listPolicies(context: AuthContext, projectId: string) {
    await this.requireProjectSecurityReader(context, projectId);
    return (await this.policies.find({ where: { projectId }, order: { version: 'ASC' } })).map(publicPolicy);
  }

  private requireSystemAdmin(context: AuthContext): void {
    if (context.user.systemRole !== 'SYSTEM_ADMIN') {
      throw new ForbiddenException('Operation is not permitted');
    }
  }

  private async lockGatewayAdmission(manager: EntityManager, projectId: string): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`gateway-admission:${projectId}`]);
  }

  private async requireProjectManagerInTransaction(manager: EntityManager, context: AuthContext, projectId: string): Promise<void> {
    if (context.user.systemRole === 'SYSTEM_ADMIN') return;
    const membership = await manager.findOneBy(MembershipEntity, { projectId, userId: context.user.id });
    if (membership?.role !== 'PROJECT_OWNER') throw new NotFoundException('Resource not found');
  }

  private async requireProjectManager(
    context: AuthContext,
    projectId: string,
    requestId: string,
    action: string,
  ): Promise<void> {
    await this.assertActiveProject(projectId);
    if (context.user.systemRole === 'SYSTEM_ADMIN') return;
    const membership = await this.memberships.findOneBy({ projectId, userId: context.user.id });
    if (membership?.role !== 'PROJECT_OWNER') {
      await this.auditDenied(context, requestId, action, 'PROJECT', projectId, projectId);
      throw new NotFoundException('Resource not found');
    }
  }

  private async requireProjectReader(context: AuthContext, projectId: string): Promise<void> {
    await this.assertActiveProject(projectId);
    if (context.user.systemRole === 'SYSTEM_ADMIN') return;
    const membership = await this.memberships.findOneBy({ projectId, userId: context.user.id });
    if (!membership) throw new NotFoundException('Resource not found');
  }

  private async requireProjectSecurityReader(context: AuthContext, projectId: string): Promise<void> {
    await this.assertActiveProject(projectId);
    if (context.user.systemRole === 'SYSTEM_ADMIN') return;
    const membership = await this.memberships.findOneBy({ projectId, userId: context.user.id });
    if (!membership || !['PROJECT_OWNER', 'AUDITOR'].includes(membership.role)) {
      throw new NotFoundException('Resource not found');
    }
  }

  private parseTokenExpiry(value: string): Date {
    const expiresAt = new Date(value);
    if (expiresAt.getTime() <= Date.now() || expiresAt.getTime() > Date.now() + 366 * 86_400_000) {
      throw new ForbiddenException('Token expiry is outside the allowed range');
    }
    return expiresAt;
  }

  private async assertActiveProject(projectId: string): Promise<void> {
    const project = await this.projects.findOneBy({ id: projectId, status: 'ACTIVE' });
    if (!project) throw new NotFoundException('Resource not found');
  }

  private async audit(
    repository: Repository<AuditEventEntity>,
    context: AuthContext,
    requestId: string,
    action: string,
    resourceType: string,
    resourceId: string | null,
    projectId: string | null,
  ): Promise<void> {
    await repository.save(
      repository.create({
        id: randomUUID(),
        projectId,
        actorUserId: context.user.id,
        requestId,
        action,
        outcome: 'SUCCESS',
        resourceType,
        resourceId,
        metadata: {},
      }),
    );
  }

  private async auditDenied(
    context: AuthContext,
    requestId: string,
    action: string,
    resourceType: string,
    resourceId: string,
    projectId: string | null,
  ): Promise<void> {
    await this.auditEvents.save(
      this.auditEvents.create({
        id: randomUUID(),
        projectId,
        actorUserId: context.user.id,
        requestId,
        action,
        outcome: 'DENIED',
        resourceType,
        resourceId,
        metadata: {},
      }),
    );
  }
}

function publicProject(project: ProjectEntity) {
  return {
    id: project.id,
    slug: project.slug,
    name: project.name,
    status: project.status,
    created_at: project.createdAt,
  };
}

function publicPolicy(policy: PolicyVersionEntity) {
  return {
    id: policy.id,
    project_id: policy.projectId,
    version: policy.version,
    allowed_endpoint: policy.allowedEndpoint,
    allowed_model: policy.allowedModel,
    max_requests_per_minute: policy.maxRequestsPerMinute,
    max_concurrency: policy.maxConcurrency,
    max_input_chars: policy.maxInputChars,
    effective_at: policy.effectiveAt,
  };
}

function publicUpstream(upstream: UpstreamServiceEntity, credentialConfigured: boolean) {
  return {
    id: upstream.id,
    project_id: upstream.projectId,
    kind: upstream.kind,
    base_url: upstream.baseUrl,
    allowed_model: upstream.allowedModel,
    status: upstream.status,
    credential_configured: credentialConfigured,
    updated_at: upstream.updatedAt,
  };
}

function publicMembership(membership: MembershipEntity) {
  return {
    id: membership.id,
    project_id: membership.projectId,
    user_id: membership.userId,
    role: membership.role,
    created_at: membership.createdAt,
  };
}

function publicProjectToken(token: ProjectTokenEntity) {
  return {
    id: token.id,
    project_id: token.projectId,
    name: token.name,
    status: token.status,
    display_prefix: token.displayPrefix,
    display_suffix: token.displaySuffix,
    expires_at: token.expiresAt,
    revoked_at: token.revokedAt,
    created_at: token.createdAt,
  };
}

function publicUpstreamProbe(probe: UpstreamProbeEntity) {
  return {
    id: probe.id,
    project_id: probe.projectId,
    upstream_service_id: probe.upstreamServiceId,
    request_id: probe.requestId,
    mode: probe.mode,
    outcome: probe.outcome,
    http_status: probe.httpStatus,
    latency_ms: probe.latencyMs,
    error_code: probe.errorCode,
    created_at: probe.createdAt,
  };
}

function normalizeBaseUrl(value: string): string {
  return new URL(value).toString().replace(/\/$/, '');
}
