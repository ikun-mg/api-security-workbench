import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AutomationFoundation1760300000000 implements MigrationInterface {
  name = 'AutomationFoundation1760300000000';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE channel_states (
        id uuid PRIMARY KEY, project_id uuid NOT NULL UNIQUE REFERENCES projects(id),
        status varchar(32) NOT NULL CHECK (status IN ('ACTIVE','AUTO_PAUSED','PROBING','RECOVERING','MANUAL_HOLD','DISABLED')),
        consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
        probe_attempts integer NOT NULL DEFAULT 0 CHECK (probe_attempts >= 0),
        last_reason varchar(64), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE automation_tasks (
        id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projects(id),
        gateway_request_id uuid REFERENCES gateway_requests(id),
        type varchar(32) NOT NULL CHECK (type IN ('RECONCILE_CALL','PROBE_UPSTREAM','EVALUATE_RECOVERY')),
        status varchar(32) NOT NULL CHECK (status IN ('PENDING','RUNNING','RETRY_WAIT','SUCCEEDED','FAILED','MANUAL_REQUIRED','CANCELLED')),
        rule_id varchar(32) NOT NULL, operation_key varchar(160) NOT NULL UNIQUE,
        payload jsonb NOT NULL DEFAULT '{}'::jsonb, attempt_count integer NOT NULL DEFAULT 0,
        max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
        available_at timestamptz NOT NULL, lease_owner varchar(128), lease_expires_at timestamptz,
        current_attempt_id uuid, last_error_code varchar(64),
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_automation_tasks_claim ON automation_tasks(status, available_at, lease_expires_at);
      CREATE TABLE automation_attempts (
        id uuid PRIMARY KEY, task_id uuid NOT NULL REFERENCES automation_tasks(id), attempt_number integer NOT NULL,
        worker_id varchar(128) NOT NULL, outcome varchar(32) NOT NULL CHECK (outcome IN ('RUNNING','SUCCEEDED','RETRY','MANUAL_REQUIRED','STALE')),
        error_code varchar(64), started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
        UNIQUE(task_id, attempt_number)
      );
      CREATE TABLE automation_actions (
        id uuid PRIMARY KEY, operation_key varchar(160) NOT NULL UNIQUE,
        task_id uuid NOT NULL REFERENCES automation_tasks(id), action_type varchar(64) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS automation_actions; DROP TABLE IF EXISTS automation_attempts; DROP TABLE IF EXISTS automation_tasks; DROP TABLE IF EXISTS channel_states;');
  }
}
