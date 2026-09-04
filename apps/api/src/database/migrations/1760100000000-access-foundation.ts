import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AccessFoundation1760100000000 implements MigrationInterface {
  name = 'AccessFoundation1760100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE users (
        id uuid PRIMARY KEY,
        email varchar(320) NOT NULL UNIQUE,
        password_hash text NOT NULL,
        status varchar(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
        system_role varchar(32) NOT NULL DEFAULT 'NONE' CHECK (system_role IN ('SYSTEM_ADMIN', 'NONE')),
        mfa_ciphertext text,
        mfa_nonce varchar(64),
        mfa_auth_tag varchar(64),
        mfa_confirmed_at timestamptz,
        mfa_last_step bigint,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CHECK ((mfa_ciphertext IS NULL AND mfa_nonce IS NULL AND mfa_auth_tag IS NULL) OR
               (mfa_ciphertext IS NOT NULL AND mfa_nonce IS NOT NULL AND mfa_auth_tag IS NOT NULL))
      );
      CREATE TABLE user_sessions (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users(id),
        token_digest bytea NOT NULL UNIQUE,
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        reauthenticated_at timestamptz,
        last_seen_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_user_sessions_user ON user_sessions(user_id);
      CREATE TABLE projects (
        id uuid PRIMARY KEY,
        slug varchar(64) NOT NULL UNIQUE,
        name varchar(160) NOT NULL,
        status varchar(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
        created_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE memberships (
        id uuid PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects(id),
        user_id uuid NOT NULL REFERENCES users(id),
        role varchar(32) NOT NULL CHECK (role IN ('PROJECT_OWNER', 'PROJECT_MEMBER', 'AUDITOR')),
        created_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(project_id, user_id)
      );
      CREATE INDEX idx_memberships_user ON memberships(user_id);
      CREATE TABLE project_tokens (
        id uuid PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects(id),
        name varchar(128) NOT NULL,
        token_digest bytea NOT NULL UNIQUE,
        display_prefix varchar(12) NOT NULL,
        display_suffix varchar(8) NOT NULL,
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        created_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_project_tokens_project ON project_tokens(project_id);
      CREATE TABLE upstream_services (
        id uuid PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects(id),
        kind varchar(32) NOT NULL CHECK (kind = 'OPENAI_RESPONSES'),
        base_url varchar(512) NOT NULL,
        allowed_model varchar(128) NOT NULL,
        status varchar(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
        updated_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(project_id, kind)
      );
      CREATE TABLE upstream_credentials (
        id uuid PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects(id),
        upstream_service_id uuid NOT NULL REFERENCES upstream_services(id),
        ciphertext text NOT NULL,
        nonce varchar(64) NOT NULL,
        auth_tag varchar(64) NOT NULL,
        key_version integer NOT NULL DEFAULT 1,
        rotated_by uuid NOT NULL REFERENCES users(id),
        superseded_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_upstream_credentials_active ON upstream_credentials(project_id, upstream_service_id) WHERE superseded_at IS NULL;
      CREATE TABLE policy_versions (
        id uuid PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects(id),
        version integer NOT NULL CHECK (version > 0),
        allowed_endpoint varchar(128) NOT NULL CHECK (allowed_endpoint = '/v1/responses'),
        allowed_model varchar(128) NOT NULL,
        max_requests_per_minute integer NOT NULL CHECK (max_requests_per_minute BETWEEN 1 AND 10000),
        max_concurrency integer NOT NULL CHECK (max_concurrency BETWEEN 1 AND 1000),
        max_input_chars integer NOT NULL CHECK (max_input_chars BETWEEN 1 AND 1000000),
        effective_at timestamptz NOT NULL,
        created_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(project_id, version)
      );
      CREATE TABLE audit_events (
        id uuid PRIMARY KEY,
        project_id uuid REFERENCES projects(id),
        actor_user_id uuid REFERENCES users(id),
        request_id varchar(128) NOT NULL,
        action varchar(128) NOT NULL,
        outcome varchar(64) NOT NULL,
        resource_type varchar(64) NOT NULL,
        resource_id varchar(128),
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_audit_project_time ON audit_events(project_id, created_at DESC);
      CREATE INDEX idx_audit_request ON audit_events(request_id);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS audit_events;
      DROP TABLE IF EXISTS policy_versions;
      DROP TABLE IF EXISTS upstream_credentials;
      DROP TABLE IF EXISTS upstream_services;
      DROP TABLE IF EXISTS project_tokens;
      DROP TABLE IF EXISTS memberships;
      DROP TABLE IF EXISTS projects;
      DROP TABLE IF EXISTS user_sessions;
      DROP TABLE IF EXISTS users;
    `);
  }
}
