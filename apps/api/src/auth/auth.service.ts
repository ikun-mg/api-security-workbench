import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { DataSource, EntityManager, IsNull, Repository } from 'typeorm';
import {
  AuditEventEntity,
  AuthenticationThrottleEntity,
  MembershipEntity,
  UserEntity,
  UserSessionEntity,
} from '../access/access.entities.js';
import { getEnvironment } from '../config/environment.js';
import {
  decryptValue,
  encryptValue,
  hashPassword,
  issueOpaqueToken,
  tokenDigest,
  verifyPassword,
} from '../security/secrets.js';
import { buildTotpUri, issueTotpSecret, verifyTotp } from '../security/totp.js';
import type { AuthContext } from './auth.context.js';
import type {
  BootstrapDto,
  CreateUserDto,
  LoginDto,
  ReauthenticateDto,
  UpdateUserStatusDto,
} from './auth.dto.js';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(UserEntity) private readonly users: Repository<UserEntity>,
    @InjectRepository(UserSessionEntity) private readonly sessions: Repository<UserSessionEntity>,
    @InjectRepository(MembershipEntity) private readonly memberships: Repository<MembershipEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async bootstrap(input: BootstrapDto, presentedToken: string, requestId: string) {
    const environment = getEnvironment();
    if (!environment.bootstrapEnabled || !environment.bootstrapToken) {
      throw new ForbiddenException('Bootstrap is disabled');
    }
    const expected = tokenDigest(environment.bootstrapToken, environment.tokenPepper);
    const presented = tokenDigest(presentedToken, environment.tokenPepper);
    if (!timingSafeEqual(expected, presented)) {
      throw new ForbiddenException('Bootstrap is not permitted');
    }
    enforceStrongPassword(input.password);

    return this.dataSource.transaction('SERIALIZABLE', async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock($1)', [73003001]);
      if ((await manager.count(UserEntity)) !== 0) {
        throw new ConflictException('System is already initialized');
      }
      const user = manager.create(UserEntity, {
        id: randomUUID(),
        email: normalizeEmail(input.email),
        passwordHash: await hashPassword(input.password),
        status: 'ACTIVE',
        systemRole: 'SYSTEM_ADMIN',
        mfaCiphertext: null,
        mfaNonce: null,
        mfaAuthTag: null,
        mfaConfirmedAt: null,
        mfaLastStep: null,
      });
      await manager.save(user);
      await manager.save(
        manager.create(AuditEventEntity, {
          id: randomUUID(),
          projectId: null,
          actorUserId: user.id,
          requestId,
          action: 'SYSTEM_BOOTSTRAP',
          outcome: 'SUCCESS',
          resourceType: 'USER',
          resourceId: user.id,
          metadata: {},
        }),
      );
      return publicUser(user);
    });
  }

  async login(input: LoginDto, requestId: string) {
    const environment = getEnvironment();
    const email = normalizeEmail(input.email);
    const subjectDigest = tokenDigest(`login:${email}`, environment.tokenPepper);
    const lockKey = subjectDigest.toString('hex');

    const result = await this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockKey]);
      const throttles = manager.getRepository(AuthenticationThrottleEntity);
      const throttle = await throttles.findOneBy({ subjectDigest });
      const now = new Date();
      if (throttle?.blockedUntil && throttle.blockedUntil.getTime() > now.getTime()) {
        return { kind: 'blocked' as const };
      }

      const user = await manager.findOneBy(UserEntity, { email });
      const passwordValid = user
        ? await verifyPassword(input.password, user.passwordHash)
        : (await hashPassword(input.password), false);
      let credentialsValid = Boolean(user && user.status === 'ACTIVE' && passwordValid);

      if (credentialsValid && user!.mfaConfirmedAt) {
        const step = input.otp ? verifyTotp(this.readMfaSecret(user!), input.otp) : null;
        if (step === null) {
          credentialsValid = false;
        } else {
          const update = await manager
            .createQueryBuilder()
            .update(UserEntity)
            .set({ mfaLastStep: String(step) })
            .where('id = :id', { id: user!.id })
            .andWhere('(mfa_last_step IS NULL OR mfa_last_step < :step)', { step })
            .execute();
          credentialsValid = update.affected === 1;
        }
      }

      if (!credentialsValid) {
        const newlyBlocked = await this.recordFailure(manager, subjectDigest, throttle, now);
        if (newlyBlocked && user) {
          await manager.save(manager.create(AuditEventEntity, {
            id: randomUUID(), projectId: null, actorUserId: user.id, requestId,
            action: 'AUTH_LOGIN_THROTTLED', outcome: 'DENIED', resourceType: 'USER', resourceId: user.id,
            metadata: { failure_limit: environment.loginFailureLimit },
          }));
        }
        return { kind: newlyBlocked ? 'blocked' as const : 'invalid' as const };
      }

      await throttles.delete({ subjectDigest });
      const token = issueOpaqueToken('usr');
      const expiresAt = new Date(now.getTime() + environment.userSessionTtlMinutes * 60_000);
      await manager.save(manager.create(UserSessionEntity, {
        id: randomUUID(), userId: user!.id,
        tokenDigest: tokenDigest(token, environment.tokenPepper), expiresAt,
        revokedAt: null, reauthenticatedAt: null, lastSeenAt: now,
      }));
      return { kind: 'success' as const, token, expiresAt };
    });

    if (result.kind === 'blocked') {
      throw new HttpException({ code: 'AUTHENTICATION_THROTTLED', message: 'Too many authentication attempts' }, 429);
    }
    if (result.kind === 'invalid') throw new UnauthorizedException('Invalid credentials');
    if (result.kind === 'success') {
      return { token: result.token, token_type: 'Bearer', expires_at: result.expiresAt.toISOString() };
    }
    throw new UnauthorizedException('Invalid credentials');
  }

  async createUser(context: AuthContext, input: CreateUserDto, requestId: string) {
    this.requireSystemAdmin(context);
    this.requireRecentReauthentication(context);
    enforceStrongPassword(input.password);
    const passwordHash = await hashPassword(input.password);
    return this.dataSource.transaction(async (manager) => {
      const user = manager.create(UserEntity, {
        id: randomUUID(),
        email: normalizeEmail(input.email),
        passwordHash,
        status: 'ACTIVE',
        systemRole: 'NONE',
        mfaCiphertext: null,
        mfaNonce: null,
        mfaAuthTag: null,
        mfaConfirmedAt: null,
        mfaLastStep: null,
      });
      await manager.save(user);
      await manager.save(
        manager.create(AuditEventEntity, {
          id: randomUUID(),
          projectId: null,
          actorUserId: context.user.id,
          requestId,
          action: 'USER_CREATE',
          outcome: 'SUCCESS',
          resourceType: 'USER',
          resourceId: user.id,
          metadata: {},
        }),
      );
      return publicUser(user);
    });
  }

  async listUsers(context: AuthContext) {
    this.requireSystemAdmin(context);
    return (await this.users.find({ order: { createdAt: 'ASC' } })).map(publicUser);
  }

  async updateUserStatus(
    context: AuthContext,
    userId: string,
    input: UpdateUserStatusDto,
    requestId: string,
  ) {
    this.requireSystemAdmin(context);
    this.requireRecentReauthentication(context);
    if (context.user.id === userId && input.status === 'DISABLED') {
      throw new ForbiddenException('The current administrator cannot disable itself');
    }
    const user = await this.users.findOneBy({ id: userId });
    if (!user) throw new NotFoundException('Resource not found');
    if (user.status === input.status) return publicUser(user);
    return this.dataSource.transaction(async (manager) => {
      user.status = input.status;
      await manager.save(user);
      if (input.status === 'DISABLED') {
        await manager
          .createQueryBuilder()
          .update(UserSessionEntity)
          .set({ revokedAt: new Date() })
          .where('user_id = :userId', { userId })
          .andWhere('revoked_at IS NULL')
          .execute();
      }
      await manager.save(
        manager.create(AuditEventEntity, {
          id: randomUUID(),
          projectId: null,
          actorUserId: context.user.id,
          requestId,
          action: 'USER_STATUS_UPDATE',
          outcome: 'SUCCESS',
          resourceType: 'USER',
          resourceId: user.id,
          metadata: { status: input.status },
        }),
      );
      return publicUser(user);
    });
  }

  async authenticate(token: string): Promise<AuthContext> {
    const digest = tokenDigest(token, getEnvironment().tokenPepper);
    const session = await this.sessions.findOneBy({ tokenDigest: digest });
    if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Invalid session');
    }
    const user = await this.users.findOneBy({ id: session.userId });
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('Invalid session');
    const seenAt = new Date();
    await this.updateActiveSession(this.sessions, session, { lastSeenAt: seenAt });
    session.lastSeenAt = seenAt;
    return { user, session };
  }

  async me(context: AuthContext) {
    const memberships = await this.memberships.findBy({ userId: context.user.id });
    return {
      ...publicUser(context.user),
      memberships: memberships.map(({ projectId, role }) => ({ project_id: projectId, role })),
    };
  }

  async logout(context: AuthContext, requestId: string) {
    const revokedAt = new Date();
    await this.dataSource.transaction(async (manager) => {
      await manager
        .createQueryBuilder()
        .update(UserSessionEntity)
        .set({ revokedAt })
        .where('id = :id', { id: context.session.id })
        .andWhere('revoked_at IS NULL')
        .execute();
      await manager.save(
        manager.create(AuditEventEntity, {
          id: randomUUID(),
          projectId: null,
          actorUserId: context.user.id,
          requestId,
          action: 'USER_SESSION_REVOKE',
          outcome: 'SUCCESS',
          resourceType: 'USER_SESSION',
          resourceId: context.session.id,
          metadata: {},
        }),
      );
    });
    return { revoked: true };
  }

  async enrollMfa(context: AuthContext) {
    if (context.user.mfaConfirmedAt) {
      throw new ConflictException('MFA is already enabled');
    }
    const secret = issueTotpSecret();
    const encrypted = encryptValue(secret, getEnvironment().credentialMasterKey);
    const enrollment = {
      mfaCiphertext: encrypted.ciphertext,
      mfaNonce: encrypted.nonce,
      mfaAuthTag: encrypted.authTag,
      mfaConfirmedAt: null,
      mfaLastStep: null,
    };
    const updated = await this.users.update({ id: context.user.id, status: 'ACTIVE', mfaConfirmedAt: IsNull() }, enrollment);
    if (updated.affected !== 1) throw new ConflictException('MFA is already enabled');
    Object.assign(context.user, enrollment);
    return { secret, otpauth_uri: buildTotpUri(context.user.email, secret) };
  }

  private async recordFailure(manager: EntityManager, subjectDigest: Buffer, throttle: AuthenticationThrottleEntity | null, now: Date) {
    const environment = getEnvironment();
    const throttles = manager.getRepository(AuthenticationThrottleEntity);
    const windowExpired = !throttle ||
      now.getTime() - throttle.windowStartedAt.getTime() >= environment.loginFailureWindowSeconds * 1000;
    const failureCount = windowExpired ? 1 : throttle!.failureCount + 1;
    const newlyBlocked = failureCount >= environment.loginFailureLimit;
    await throttles.save(throttles.create({
      subjectDigest,
      failureCount,
      windowStartedAt: windowExpired ? now : throttle!.windowStartedAt,
      blockedUntil: newlyBlocked ? new Date(now.getTime() + environment.loginBlockSeconds * 1000) : null,
    }));
    return newlyBlocked;
  }

  async confirmMfa(context: AuthContext, code: string, requestId: string = randomUUID()) {
    const confirmedAt = await this.verifyMfaAction(context, 'MFA_CONFIRM', code, requestId);
    return { mfa_enabled: true, confirmed_at: confirmedAt.toISOString() };
  }

  async reauthenticate(context: AuthContext, input: ReauthenticateDto, requestId: string = randomUUID()) {
    const verifiedAt = await this.verifyMfaAction(context, 'SESSION_REAUTH', input.otp, requestId, input.password);
    context.session.reauthenticatedAt = verifiedAt;
    return { reauthenticated_until: new Date(verifiedAt.getTime() + getEnvironment().reauthWindowSeconds * 1000).toISOString() };
  }

  private async verifyMfaAction(context: AuthContext, action: 'MFA_CONFIRM' | 'SESSION_REAUTH', otp: string, requestId: string, password?: string) {
    const digest = tokenDigest(action + ':' + context.user.id, getEnvironment().tokenPepper);
    const result = await this.dataSource.transaction(async manager => {
      const user = await manager.findOne(UserEntity, { where: { id: context.user.id, status: 'ACTIVE' }, lock: { mode: 'pessimistic_write' } });
      if (!user) throw new UnauthorizedException('Invalid credentials');
      const now = new Date();
      const throttles = manager.getRepository(AuthenticationThrottleEntity);
      const throttle = await throttles.findOneBy({ subjectDigest: digest });
      if (throttle?.blockedUntil && throttle.blockedUntil > now) return 'blocked';
      const confirming = action === 'MFA_CONFIRM';
      const audit = (outcome: 'SUCCESS' | 'DENIED') => manager.insert(AuditEventEntity, {
        id: randomUUID(), projectId: null, actorUserId: user.id, requestId, action, outcome,
        resourceType: 'USER_SESSION', resourceId: context.session.id, metadata: {},
      });
      if (confirming && user.mfaConfirmedAt) {
        await audit('DENIED');
        return 'confirmed';
      }
      if (!confirming && !user.mfaConfirmedAt) throw new ForbiddenException('MFA is required');
      const step = verifyTotp(this.readMfaSecret(user), otp);
      if (step !== null && (confirming || await verifyPassword(password!, user.passwordHash))) {
        const update = manager.createQueryBuilder().update(UserEntity)
          .set(confirming ? { mfaConfirmedAt: now, mfaLastStep: String(step) } : { mfaLastStep: String(step) })
          .where('id = :id', { id: user.id })
          .andWhere('(mfa_last_step IS NULL OR mfa_last_step < :step)', { step });
        if (confirming) update.andWhere('mfa_confirmed_at IS NULL');
        if ((await update.execute()).affected === 1) {
          await this.updateActiveSession(manager.getRepository(UserSessionEntity), context.session,
            confirming ? { lastSeenAt: now } : { reauthenticatedAt: now });
          await throttles.delete({ subjectDigest: digest });
          await audit('SUCCESS');
          return now;
        }
      }
      const blocked = await this.recordFailure(manager, digest, throttle, now);
      await audit('DENIED');
      return blocked ? 'blocked' : 'invalid';
    });
    if (result === 'blocked') throw new HttpException({ code: 'AUTHENTICATION_THROTTLED', message: 'Too many authentication attempts' }, 429);
    if (result === 'confirmed') throw new ConflictException('MFA is already enabled');
    if (result === 'invalid') throw new UnauthorizedException('Invalid credentials');
    return result;
  }

  private async updateActiveSession(
    repository: Repository<UserSessionEntity>,
    session: UserSessionEntity,
    timestamp: { lastSeenAt: Date } | { reauthenticatedAt: Date },
  ): Promise<void> {
    const result = await repository.createQueryBuilder()
      .update(UserSessionEntity)
      .set(timestamp)
      .where('id = :id AND user_id = :userId', { id: session.id, userId: session.userId })
      .andWhere('revoked_at IS NULL AND expires_at > clock_timestamp()')
      .execute();
    if (result.affected !== 1) throw new UnauthorizedException('Invalid session');
  }

  requireRecentReauthentication(context: AuthContext): void {
    const timestamp = context.session.reauthenticatedAt?.getTime() ?? 0;
    if (Date.now() - timestamp > getEnvironment().reauthWindowSeconds * 1000) {
      throw new ForbiddenException('Recent reauthentication is required');
    }
  }

  private requireSystemAdmin(context: AuthContext): void {
    if (context.user.systemRole !== 'SYSTEM_ADMIN') {
      throw new ForbiddenException('Operation is not permitted');
    }
  }

  private readMfaSecret(user: UserEntity): string {
    if (!user.mfaCiphertext || !user.mfaNonce || !user.mfaAuthTag) {
      throw new ForbiddenException('MFA enrollment is required');
    }
    return decryptValue(
      { ciphertext: user.mfaCiphertext, nonce: user.mfaNonce, authTag: user.mfaAuthTag },
      getEnvironment().credentialMasterKey,
    );
  }
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function enforceStrongPassword(password: string): void {
  const categories = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(password));
  if (password.length < 14 || categories.length < 3) {
    throw new ForbiddenException('Password does not meet strength requirements');
  }
}

function publicUser(user: UserEntity) {
  return {
    id: user.id,
    email: user.email,
    status: user.status,
    system_role: user.systemRole,
    mfa_enabled: Boolean(user.mfaConfirmedAt),
  };
}
