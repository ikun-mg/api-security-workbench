import type { MigrationInterface, QueryRunner } from 'typeorm';

export class OnlineRuleObservation1760800000000 implements MigrationInterface {
  name = 'OnlineRuleObservation1760800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE online_rule_events (
        id uuid PRIMARY KEY,
        operation_key varchar(180) NOT NULL UNIQUE,
        project_id uuid NOT NULL REFERENCES projects(id),
        gateway_request_id uuid NOT NULL REFERENCES gateway_requests(id),
        entry_request_id varchar(128) NOT NULL,
        policy_version_id uuid NOT NULL REFERENCES policy_versions(id),
        policy_version integer NOT NULL CHECK (policy_version > 0),
        kind varchar(32) NOT NULL CHECK (kind IN ('ADMITTED','IDEMPOTENCY_REPLAY')),
        gateway_inflight integer CHECK (gateway_inflight IS NULL OR gateway_inflight > 0),
        window_start timestamptz NOT NULL DEFAULT date_trunc('minute', now()),
        created_at timestamptz NOT NULL DEFAULT now(),
        CHECK (date_trunc('minute', window_start) = window_start)
      );
      CREATE INDEX online_rule_events_window_idx
        ON online_rule_events(project_id, policy_version_id, window_start, created_at, id);
      CREATE INDEX online_rule_events_due_idx
        ON online_rule_events(window_start, project_id, policy_version_id);
      CREATE INDEX online_rule_events_request_idx ON online_rule_events(gateway_request_id, kind);

      CREATE TABLE online_rule_windows (
        id uuid PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects(id),
        policy_version_id uuid NOT NULL REFERENCES policy_versions(id),
        window_start timestamptz NOT NULL,
        rule_version varchar(64) NOT NULL CHECK (rule_version = 'online-observer-v0'),
        status varchar(32) NOT NULL DEFAULT 'OPEN'
          CHECK (status IN ('OPEN','COMPLETE','INSUFFICIENT_EVIDENCE','LATE_REVISION')),
        summary jsonb NOT NULL DEFAULT '{}'::jsonb,
        quality_codes jsonb NOT NULL DEFAULT '[]'::jsonb,
        source_hash varchar(64) CHECK (source_hash IS NULL OR source_hash ~ '^[0-9a-f]{64}$'),
        assessed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT online_rule_windows_unique UNIQUE(project_id, policy_version_id, window_start, rule_version),
        CHECK (date_trunc('minute', window_start) = window_start)
      );
      CREATE INDEX online_rule_windows_open_idx ON online_rule_windows(status, window_start);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS online_rule_windows; DROP TABLE IF EXISTS online_rule_events;');
  }
}
