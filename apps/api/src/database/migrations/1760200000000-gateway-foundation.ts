import type { MigrationInterface, QueryRunner } from 'typeorm';

export class GatewayFoundation1760200000000 implements MigrationInterface {
  name = 'GatewayFoundation1760200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE gateway_requests (
        id uuid PRIMARY KEY,
        request_id varchar(128) NOT NULL UNIQUE,
        project_id uuid NOT NULL REFERENCES projects(id),
        project_token_id uuid NOT NULL REFERENCES project_tokens(id),
        idempotency_key varchar(128) NOT NULL,
        request_digest varchar(64) NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
        model varchar(128) NOT NULL,
        max_output_tokens integer NOT NULL CHECK (max_output_tokens BETWEEN 1 AND 4096),
        client_request_id varchar(128),
        policy_version_id uuid NOT NULL REFERENCES policy_versions(id),
        policy_version integer NOT NULL CHECK (policy_version > 0),
        state varchar(32) NOT NULL CHECK (state IN ('RECEIVED','VALIDATION_REJECTED','READY_TO_SEND','SENDING','EXECUTION_CONFIRMED','EXECUTION_UNKNOWN','CONFIRMED_NOT_EXECUTED','MANUAL_REVIEW','CLOSED')),
        upstream_response_id varchar(128),
        output_text text,
        usage jsonb,
        error_code varchar(64),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_gateway_requests_project_time ON gateway_requests(project_id, created_at DESC);
      CREATE INDEX idx_gateway_requests_project_state ON gateway_requests(project_id, state);

      CREATE TABLE idempotency_records (
        id uuid PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects(id),
        key varchar(128) NOT NULL,
        request_digest varchar(64) NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
        gateway_request_id uuid NOT NULL UNIQUE REFERENCES gateway_requests(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_idempotency_project_key UNIQUE(project_id, key)
      );

      CREATE TABLE call_transitions (
        id uuid PRIMARY KEY,
        gateway_request_id uuid NOT NULL REFERENCES gateway_requests(id),
        project_id uuid NOT NULL REFERENCES projects(id),
        from_state varchar(32),
        to_state varchar(32) NOT NULL,
        operation_id varchar(160) NOT NULL UNIQUE,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_call_transitions_request_time ON call_transitions(gateway_request_id, created_at ASC);
      CREATE INDEX idx_call_transitions_project_time ON call_transitions(project_id, created_at DESC);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS call_transitions; DROP TABLE IF EXISTS idempotency_records; DROP TABLE IF EXISTS gateway_requests;');
  }
}
