import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

export type UserStatus = 'ACTIVE' | 'DISABLED';
export type SystemRole = 'SYSTEM_ADMIN' | 'NONE';
export type ProjectStatus = 'ACTIVE' | 'DISABLED';
export type ProjectRole = 'PROJECT_OWNER' | 'PROJECT_MEMBER' | 'AUDITOR';

@Entity('users')
export class UserEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index({ unique: true }) @Column({ type: 'varchar', length: 320 }) email!: string;
  @Column({ name: 'password_hash', type: 'text' }) passwordHash!: string;
  @Column({ type: 'varchar', length: 32, default: 'ACTIVE' }) status!: UserStatus;
  @Column({ name: 'system_role', type: 'varchar', length: 32, default: 'NONE' }) systemRole!: SystemRole;
  @Column({ name: 'mfa_ciphertext', type: 'text', nullable: true }) mfaCiphertext!: string | null;
  @Column({ name: 'mfa_nonce', type: 'varchar', length: 64, nullable: true }) mfaNonce!: string | null;
  @Column({ name: 'mfa_auth_tag', type: 'varchar', length: 64, nullable: true }) mfaAuthTag!: string | null;
  @Column({ name: 'mfa_confirmed_at', type: 'timestamptz', nullable: true }) mfaConfirmedAt!: Date | null;
  @Column({ name: 'mfa_last_step', type: 'bigint', nullable: true }) mfaLastStep!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('user_sessions')
export class UserSessionEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'user_id', type: 'uuid' }) userId!: string;
  @Index({ unique: true }) @Column({ name: 'token_digest', type: 'bytea' }) tokenDigest!: Buffer;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt!: Date;
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true }) revokedAt!: Date | null;
  @Column({ name: 'reauthenticated_at', type: 'timestamptz', nullable: true }) reauthenticatedAt!: Date | null;
  @Column({ name: 'last_seen_at', type: 'timestamptz' }) lastSeenAt!: Date;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('projects')
export class ProjectEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index({ unique: true }) @Column({ type: 'varchar', length: 64 }) slug!: string;
  @Column({ type: 'varchar', length: 160 }) name!: string;
  @Column({ type: 'varchar', length: 32, default: 'ACTIVE' }) status!: ProjectStatus;
  @Column({ name: 'created_by', type: 'uuid' }) createdBy!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('memberships')
@Unique(['projectId', 'userId'])
export class MembershipEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Index() @Column({ name: 'user_id', type: 'uuid' }) userId!: string;
  @Column({ type: 'varchar', length: 32 }) role!: ProjectRole;
  @Column({ name: 'created_by', type: 'uuid' }) createdBy!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('project_tokens')
export class ProjectTokenEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Column({ type: 'varchar', length: 128 }) name!: string;
  @Column({ type: 'varchar', length: 32, default: 'ACTIVE' }) status!: 'ACTIVE' | 'DISABLED';
  @Index({ unique: true }) @Column({ name: 'token_digest', type: 'bytea' }) tokenDigest!: Buffer;
  @Column({ name: 'display_prefix', type: 'varchar', length: 12 }) displayPrefix!: string;
  @Column({ name: 'display_suffix', type: 'varchar', length: 8 }) displaySuffix!: string;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt!: Date;
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true }) revokedAt!: Date | null;
  @Column({ name: 'created_by', type: 'uuid' }) createdBy!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('upstream_services')
@Unique(['projectId', 'kind'])
export class UpstreamServiceEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Column({ type: 'varchar', length: 32 }) kind!: 'OPENAI_RESPONSES';
  @Column({ name: 'base_url', type: 'varchar', length: 512 }) baseUrl!: string;
  @Column({ name: 'allowed_model', type: 'varchar', length: 128 }) allowedModel!: string;
  @Column({ type: 'varchar', length: 32, default: 'ACTIVE' }) status!: 'ACTIVE' | 'DISABLED';
  @Column({ name: 'updated_by', type: 'uuid' }) updatedBy!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('upstream_credentials')
export class UpstreamCredentialEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Index() @Column({ name: 'upstream_service_id', type: 'uuid' }) upstreamServiceId!: string;
  @Column({ type: 'text' }) ciphertext!: string;
  @Column({ type: 'varchar', length: 64 }) nonce!: string;
  @Column({ name: 'auth_tag', type: 'varchar', length: 64 }) authTag!: string;
  @Column({ name: 'key_version', type: 'integer', default: 1 }) keyVersion!: number;
  @Column({ name: 'rotated_by', type: 'uuid' }) rotatedBy!: string;
  @Column({ name: 'superseded_at', type: 'timestamptz', nullable: true }) supersededAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('upstream_probes')
export class UpstreamProbeEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Index() @Column({ name: 'upstream_service_id', type: 'uuid' }) upstreamServiceId!: string;
  @Column({ name: 'request_id', type: 'varchar', length: 128 }) requestId!: string;
  @Column({ type: 'varchar', length: 32 }) mode!: 'HARNESS';
  @Column({ type: 'varchar', length: 32 }) outcome!: 'SUCCEEDED' | 'FAILED';
  @Column({ name: 'http_status', type: 'integer', nullable: true }) httpStatus!: number | null;
  @Column({ name: 'latency_ms', type: 'integer' }) latencyMs!: number;
  @Column({ name: 'error_code', type: 'varchar', length: 64, nullable: true }) errorCode!: string | null;
  @Column({ name: 'created_by', type: 'uuid' }) createdBy!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('policy_versions')
@Unique(['projectId', 'version'])
export class PolicyVersionEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Column({ type: 'integer' }) version!: number;
  @Column({ name: 'allowed_endpoint', type: 'varchar', length: 128 }) allowedEndpoint!: '/v1/responses';
  @Column({ name: 'allowed_model', type: 'varchar', length: 128 }) allowedModel!: string;
  @Column({ name: 'max_requests_per_minute', type: 'integer' }) maxRequestsPerMinute!: number;
  @Column({ name: 'max_concurrency', type: 'integer' }) maxConcurrency!: number;
  @Column({ name: 'max_input_chars', type: 'integer' }) maxInputChars!: number;
  @Column({ name: 'effective_at', type: 'timestamptz' }) effectiveAt!: Date;
  @Column({ name: 'created_by', type: 'uuid' }) createdBy!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('audit_events')
export class AuditEventEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid', nullable: true }) projectId!: string | null;
  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true }) actorUserId!: string | null;
  @Column({ name: 'request_id', type: 'varchar', length: 128 }) requestId!: string;
  @Column({ type: 'varchar', length: 128 }) action!: string;
  @Column({ type: 'varchar', length: 64 }) outcome!: string;
  @Column({ name: 'resource_type', type: 'varchar', length: 64 }) resourceType!: string;
  @Column({ name: 'resource_id', type: 'varchar', length: 128, nullable: true }) resourceId!: string | null;
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) metadata!: Record<string, unknown>;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

export const ACCESS_ENTITIES = [
  UserEntity,
  UserSessionEntity,
  ProjectEntity,
  MembershipEntity,
  ProjectTokenEntity,
  UpstreamServiceEntity,
  UpstreamCredentialEntity,
  UpstreamProbeEntity,
  PolicyVersionEntity,
  AuditEventEntity,
];
