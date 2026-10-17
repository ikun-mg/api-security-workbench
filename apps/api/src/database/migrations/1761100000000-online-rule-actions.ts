import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Durable idempotency ledger for the explicitly scoped Harness-only rule pause and its manual release. */
export class OnlineRuleActions1761100000000 implements MigrationInterface {
  name = 'OnlineRuleActions1761100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE online_rule_actions (
        id uuid PRIMARY KEY,
        operation_key varchar(200) NOT NULL UNIQUE,
        project_id uuid NOT NULL REFERENCES projects(id),
        policy_version_id uuid REFERENCES policy_versions(id),
        action_type varchar(32) NOT NULL CHECK (action_type IN ('RULE_AUTO_PAUSE','MANUAL_RESUME')),
        outcome varchar(16) NOT NULL CHECK (outcome='APPLIED'),
        first_window_id uuid REFERENCES online_rule_windows(id),
        second_window_id uuid REFERENCES online_rule_windows(id),
        first_source_hash varchar(64) CHECK (first_source_hash IS NULL OR first_source_hash ~ '^[0-9a-f]{64}$'),
        second_source_hash varchar(64) CHECK (second_source_hash IS NULL OR second_source_hash ~ '^[0-9a-f]{64}$'),
        actor_user_id uuid REFERENCES users(id),
        request_id varchar(128) NOT NULL,
        reason varchar(500) NOT NULL,
        evidence_reference varchar(160),
        created_at timestamptz NOT NULL DEFAULT now(),
        CHECK (
          (action_type='RULE_AUTO_PAUSE' AND policy_version_id IS NOT NULL AND first_window_id IS NOT NULL
            AND second_window_id IS NOT NULL AND first_source_hash IS NOT NULL AND second_source_hash IS NOT NULL
            AND actor_user_id IS NULL AND evidence_reference IS NULL)
          OR
          (action_type='MANUAL_RESUME' AND policy_version_id IS NULL AND first_window_id IS NULL
            AND second_window_id IS NULL AND first_source_hash IS NULL AND second_source_hash IS NULL
            AND actor_user_id IS NOT NULL AND evidence_reference IS NOT NULL)
        )
      );
      CREATE INDEX idx_online_rule_actions_project_time ON online_rule_actions(project_id, created_at DESC);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS online_rule_actions');
  }
}
