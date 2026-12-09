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
export type GatewayState =
  | 'RECEIVED'
  | 'VALIDATION_REJECTED'
  | 'READY_TO_SEND'
  | 'SENDING'
  | 'EXECUTION_CONFIRMED'
  | 'EXECUTION_UNKNOWN'
  | 'CONFIRMED_NOT_EXECUTED'
  | 'MANUAL_REVIEW'
  | 'CLOSED';
export type AutomationTaskStatus = 'PENDING' | 'RUNNING' | 'RETRY_WAIT' | 'SUCCEEDED' | 'FAILED' | 'MANUAL_REQUIRED' | 'CANCELLED';
export type ChannelStatus = 'ACTIVE' | 'AUTO_PAUSED' | 'PROBING' | 'RECOVERING' | 'MANUAL_HOLD' | 'DISABLED';
export type GatewayOperation = 'RESPONSES' | 'HARNESS_ECHO';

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

@Entity('authentication_throttles')
export class AuthenticationThrottleEntity {
  @PrimaryColumn({ name: 'subject_digest', type: 'bytea' }) subjectDigest!: Buffer;
  @Column({ name: 'failure_count', type: 'integer' }) failureCount!: number;
  @Column({ name: 'window_started_at', type: 'timestamptz' }) windowStartedAt!: Date;
  @Column({ name: 'blocked_until', type: 'timestamptz', nullable: true }) blockedUntil!: Date | null;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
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
@Index('uq_upstream_credentials_active', ['projectId', 'upstreamServiceId'], { unique: true, where: 'superseded_at IS NULL' })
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

@Entity('gateway_requests')
export class GatewayRequestEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index({ unique: true }) @Column({ name: 'request_id', type: 'varchar', length: 128 }) requestId!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Column({ name: 'project_token_id', type: 'uuid' }) projectTokenId!: string;
  @Column({ name: 'idempotency_key', type: 'varchar', length: 128 }) idempotencyKey!: string;
  @Column({ name: 'request_digest', type: 'varchar', length: 64 }) requestDigest!: string;
  @Column({ type: 'varchar', length: 128 }) model!: string;
  @Column({ name: 'max_output_tokens', type: 'integer' }) maxOutputTokens!: number;
  @Column({ name: 'client_request_id', type: 'varchar', length: 128, nullable: true }) clientRequestId!: string | null;
  @Column({ name: 'policy_version_id', type: 'uuid' }) policyVersionId!: string;
  @Column({ name: 'policy_version', type: 'integer' }) policyVersion!: number;
  @Column({ type: 'varchar', length: 32 }) state!: GatewayState;
  @Column({ name: 'upstream_response_id', type: 'varchar', length: 128, nullable: true }) upstreamResponseId!: string | null;
  @Column({ name: 'output_text', type: 'text', nullable: true }) outputText!: string | null;
  @Column({ type: 'jsonb', nullable: true }) usage!: Record<string, number> | null;
  @Column({ name: 'error_code', type: 'varchar', length: 64, nullable: true }) errorCode!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('project_api_bans')
export class ProjectApiBanEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Column({ type: 'varchar', length: 32 }) operation!: GatewayOperation;
  @Column({ type: 'varchar', length: 500 }) reason!: string;
  @Column({ name: 'created_by', type: 'uuid' }) createdBy!: string;
  @Column({ name: 'request_id', type: 'varchar', length: 128 }) requestId!: string;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt!: Date;
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true }) revokedAt!: Date | null;
  @Column({ name: 'revoked_by', type: 'uuid', nullable: true }) revokedBy!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

export type OnlineRuleEventKind = 'ADMITTED' | 'IDEMPOTENCY_REPLAY' | 'PROJECT_DENIED';
export type OnlineRuleWindowStatus = 'OPEN' | 'COMPLETE' | 'INSUFFICIENT_EVIDENCE' | 'LATE_REVISION';

@Entity('online_rule_events')
export class OnlineRuleEventEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index({ unique: true }) @Column({ name: 'operation_key', type: 'varchar', length: 180 }) operationKey!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
    @Index() @Column({ name: 'gateway_request_id', type: 'uuid', nullable: true }) gatewayRequestId!: string | null;
    @Index({ unique: true }) @Column({ name: 'audit_event_id', type: 'uuid', nullable: true }) auditEventId!: string | null;
  @Column({ name: 'entry_request_id', type: 'varchar', length: 128 }) entryRequestId!: string;
  @Column({ name: 'policy_version_id', type: 'uuid' }) policyVersionId!: string;
  @Column({ name: 'policy_version', type: 'integer' }) policyVersion!: number;
  @Column({ type: 'varchar', length: 32 }) kind!: OnlineRuleEventKind;
  @Column({ name: 'gateway_inflight', type: 'integer', nullable: true }) gatewayInflight!: number | null;
  @Column({ name: 'window_start', type: 'timestamptz', default: () => "date_trunc('minute', now())" }) windowStart!: Date;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('online_rule_windows')
@Unique(['projectId', 'policyVersionId', 'windowStart', 'ruleVersion'])
export class OnlineRuleWindowEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Column({ name: 'policy_version_id', type: 'uuid' }) policyVersionId!: string;
  @Column({ name: 'window_start', type: 'timestamptz' }) windowStart!: Date;
  @Column({ name: 'rule_version', type: 'varchar', length: 64 }) ruleVersion!: 'online-observer-v0';
  @Index() @Column({ type: 'varchar', length: 32, default: 'OPEN' }) status!: OnlineRuleWindowStatus;
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) summary!: Record<string, unknown>;
  @Column({ name: 'quality_codes', type: 'jsonb', default: () => "'[]'::jsonb" }) qualityCodes!: string[];
  @Column({ name: 'source_hash', type: 'varchar', length: 64, nullable: true }) sourceHash!: string | null;
  @Column({ name: 'assessed_at', type: 'timestamptz', nullable: true }) assessedAt!: Date | null;
  @Column({ name: 'last_verified_at', type: 'timestamptz', nullable: true }) lastVerifiedAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('online_observation_gaps')
@Unique(['olderWindowId', 'newerWindowId'])
export class OnlineObservationGapEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Column({ name: 'policy_version_id', type: 'uuid' }) policyVersionId!: string;
  @Column({ name: 'rule_version', type: 'varchar', length: 64 }) ruleVersion!: 'online-observer-v0';
  @Column({ name: 'older_window_id', type: 'uuid' }) olderWindowId!: string;
  @Column({ name: 'newer_window_id', type: 'uuid' }) newerWindowId!: string;
  @Column({ name: 'from_inclusive', type: 'timestamptz' }) fromInclusive!: Date;
  @Column({ name: 'until_exclusive', type: 'timestamptz' }) untilExclusive!: Date;
  @Column({ type: 'varchar', length: 16, default: 'RECORDED' }) status!: 'RECORDED' | 'SUPERSEDED';
  @CreateDateColumn({ name: 'detected_at', type: 'timestamptz' }) detectedAt!: Date;
  @Column({ name: 'last_verified_at', type: 'timestamptz', nullable: true }) lastVerifiedAt!: Date | null;
}

@Entity('online_rule_actions')
export class OnlineRuleActionEntity {
  @PrimaryColumn('uuid') id!: string;
  @Column({ name: 'operation_key', type: 'varchar', length: 200, unique: true }) operationKey!: string;
  @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Column({ name: 'policy_version_id', type: 'uuid', nullable: true }) policyVersionId!: string | null;
  @Column({ name: 'action_type', type: 'varchar', length: 32 }) actionType!: 'RULE_AUTO_PAUSE' | 'MANUAL_RESUME';
  @Column({ type: 'varchar', length: 16 }) outcome!: 'APPLIED';
  @Column({ name: 'first_window_id', type: 'uuid', nullable: true }) firstWindowId!: string | null;
  @Column({ name: 'second_window_id', type: 'uuid', nullable: true }) secondWindowId!: string | null;
  @Column({ name: 'first_source_hash', type: 'varchar', length: 64, nullable: true }) firstSourceHash!: string | null;
  @Column({ name: 'second_source_hash', type: 'varchar', length: 64, nullable: true }) secondSourceHash!: string | null;
  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true }) actorUserId!: string | null;
  @Column({ name: 'request_id', type: 'varchar', length: 128 }) requestId!: string;
  @Column({ type: 'varchar', length: 500 }) reason!: string;
  @Column({ name: 'evidence_reference', type: 'varchar', length: 160, nullable: true }) evidenceReference!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('idempotency_records')
@Unique(['projectId', 'key'])
export class IdempotencyRecordEntity {
  @PrimaryColumn('uuid') id!: string;
  @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Column({ type: 'varchar', length: 128 }) key!: string;
  @Column({ name: 'request_digest', type: 'varchar', length: 64 }) requestDigest!: string;
  @Column({ name: 'gateway_request_id', type: 'uuid' }) gatewayRequestId!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('call_transitions')
export class CallTransitionEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'gateway_request_id', type: 'uuid' }) gatewayRequestId!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Column({ name: 'from_state', type: 'varchar', length: 32, nullable: true }) fromState!: GatewayState | null;
  @Column({ name: 'to_state', type: 'varchar', length: 32 }) toState!: GatewayState;
  @Index({ unique: true }) @Column({ name: 'operation_id', type: 'varchar', length: 160 }) operationId!: string;
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) metadata!: Record<string, unknown>;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('automation_tasks')
export class AutomationTaskEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Index() @Column({ name: 'gateway_request_id', type: 'uuid', nullable: true }) gatewayRequestId!: string | null;
  @Column({ type: 'varchar', length: 32 }) type!: 'RECONCILE_CALL' | 'PROBE_UPSTREAM' | 'EVALUATE_RECOVERY';
  @Index() @Column({ type: 'varchar', length: 32 }) status!: AutomationTaskStatus;
  @Column({ name: 'rule_id', type: 'varchar', length: 32 }) ruleId!: string;
  @Column({ name: 'operation_key', type: 'varchar', length: 160, unique: true }) operationKey!: string;
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) payload!: Record<string, unknown>;
  @Column({ name: 'attempt_count', type: 'integer', default: 0 }) attemptCount!: number;
  @Column({ name: 'max_attempts', type: 'integer', default: 3 }) maxAttempts!: number;
  @Column({ name: 'available_at', type: 'timestamptz' }) availableAt!: Date;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt!: Date;
  @Column({ name: 'lease_owner', type: 'varchar', length: 128, nullable: true }) leaseOwner!: string | null;
  @Column({ name: 'lease_expires_at', type: 'timestamptz', nullable: true }) leaseExpiresAt!: Date | null;
  @Column({ name: 'current_attempt_id', type: 'uuid', nullable: true }) currentAttemptId!: string | null;
  @Column({ name: 'last_error_code', type: 'varchar', length: 64, nullable: true }) lastErrorCode!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('automation_attempts')
export class AutomationAttemptEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index() @Column({ name: 'task_id', type: 'uuid' }) taskId!: string;
  @Column({ name: 'attempt_number', type: 'integer' }) attemptNumber!: number;
  @Column({ name: 'worker_id', type: 'varchar', length: 128 }) workerId!: string;
  @Column({ type: 'varchar', length: 32 }) outcome!: 'RUNNING' | 'SUCCEEDED' | 'RETRY' | 'MANUAL_REQUIRED' | 'STALE';
  @Column({ name: 'error_code', type: 'varchar', length: 64, nullable: true }) errorCode!: string | null;
  @CreateDateColumn({ name: 'started_at', type: 'timestamptz' }) startedAt!: Date;
  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true }) finishedAt!: Date | null;
}

@Entity('automation_actions')
export class AutomationActionEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index({ unique: true }) @Column({ name: 'operation_key', type: 'varchar', length: 160 }) operationKey!: string;
  @Column({ name: 'task_id', type: 'uuid' }) taskId!: string;
  @Column({ name: 'action_type', type: 'varchar', length: 64 }) actionType!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

export type ManualDispositionDecision = 'CONFIRM_EXECUTED' | 'CONFIRM_NOT_EXECUTED' | 'CANCEL';

@Entity('manual_dispositions')
export class ManualDispositionEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index({ unique: true }) @Column({ name: 'task_id', type: 'uuid' }) taskId!: string;
  @Index() @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Column({ name: 'actor_user_id', type: 'uuid' }) actorUserId!: string;
  @Column({ name: 'request_id', type: 'varchar', length: 128 }) requestId!: string;
  @Column({ type: 'varchar', length: 32 }) decision!: ManualDispositionDecision;
  @Column({ type: 'varchar', length: 500 }) reason!: string;
  @Column({ name: 'evidence_reference', type: 'varchar', length: 160, nullable: true }) evidenceReference!: string | null;
  @Column({ name: 'previous_task_status', type: 'varchar', length: 32 }) previousTaskStatus!: AutomationTaskStatus;
  @Column({ name: 'resulting_task_status', type: 'varchar', length: 32 }) resultingTaskStatus!: AutomationTaskStatus;
  @Column({ name: 'previous_call_state', type: 'varchar', length: 32, nullable: true }) previousCallState!: GatewayState | null;
  @Column({ name: 'resulting_call_state', type: 'varchar', length: 32, nullable: true }) resultingCallState!: GatewayState | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('channel_states')
export class ChannelStateEntity {
  @PrimaryColumn('uuid') id!: string;
  @Index({ unique: true }) @Column({ name: 'project_id', type: 'uuid' }) projectId!: string;
  @Column({ type: 'varchar', length: 32, default: 'ACTIVE' }) status!: ChannelStatus;
  @Column({ name: 'consecutive_failures', type: 'integer', default: 0 }) consecutiveFailures!: number;
  @Column({ name: 'probe_attempts', type: 'integer', default: 0 }) probeAttempts!: number;
  @Column({ name: 'last_reason', type: 'varchar', length: 64, nullable: true }) lastReason!: string | null;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('node_heartbeats')
export class NodeHeartbeatEntity {
  @PrimaryColumn({ name: 'instance_id', type: 'varchar', length: 128 }) instanceId!: string;
  @Column({ type: 'varchar', length: 16 }) role!: 'api' | 'worker';
  @Column({ name: 'started_at', type: 'timestamptz' }) startedAt!: Date;
  @Column({ name: 'last_seen_at', type: 'timestamptz' }) lastSeenAt!: Date;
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
  @Column({ name: 'chain_sequence', type: 'bigint' }) chainSequence!: string;
  @Column({ name: 'previous_hash', type: 'bytea', nullable: true }) previousHash!: Buffer | null;
  @Column({ name: 'event_hash', type: 'bytea' }) eventHash!: Buffer;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

export const ACCESS_ENTITIES = [
  UserEntity,
  UserSessionEntity,
  AuthenticationThrottleEntity,
  ProjectEntity,
  MembershipEntity,
  ProjectTokenEntity,
  UpstreamServiceEntity,
  UpstreamCredentialEntity,
  UpstreamProbeEntity,
  PolicyVersionEntity,
  GatewayRequestEntity,
  ProjectApiBanEntity,
  OnlineRuleEventEntity,
  OnlineRuleWindowEntity,
  OnlineObservationGapEntity,
  OnlineRuleActionEntity,
  IdempotencyRecordEntity,
  CallTransitionEntity,
  AutomationTaskEntity,
  AutomationAttemptEntity,
  AutomationActionEntity,
  ManualDispositionEntity,
  ChannelStateEntity,
  NodeHeartbeatEntity,
  AuditEventEntity,
];
