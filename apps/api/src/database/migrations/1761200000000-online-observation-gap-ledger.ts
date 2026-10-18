import type { MigrationInterface, QueryRunner } from 'typeorm';

/** A gap record is evidence of absent window rows between two real anchors, never zero traffic. */
export class OnlineObservationGapLedger1761200000000 implements MigrationInterface {
  name = 'OnlineObservationGapLedger1761200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE online_observation_gaps (
        id uuid PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects(id),
        policy_version_id uuid NOT NULL REFERENCES policy_versions(id),
        rule_version varchar(64) NOT NULL CHECK (rule_version='online-observer-v0'),
        older_window_id uuid NOT NULL REFERENCES online_rule_windows(id),
        newer_window_id uuid NOT NULL REFERENCES online_rule_windows(id),
        from_inclusive timestamptz NOT NULL,
        until_exclusive timestamptz NOT NULL,
        status varchar(16) NOT NULL DEFAULT 'RECORDED' CHECK (status IN ('RECORDED','SUPERSEDED')),
        detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        last_verified_at timestamptz,
        CONSTRAINT online_observation_gaps_pair_unique UNIQUE(older_window_id,newer_window_id),
        CHECK (older_window_id <> newer_window_id),
        CHECK (from_inclusive < until_exclusive),
        CHECK (date_trunc('minute',from_inclusive)=from_inclusive),
        CHECK (date_trunc('minute',until_exclusive)=until_exclusive)
      );
      CREATE INDEX online_observation_gaps_project_idx
        ON online_observation_gaps(project_id,status,detected_at DESC);
      CREATE INDEX online_observation_gaps_open_range_idx
        ON online_observation_gaps(project_id,policy_version_id,from_inclusive,until_exclusive)
        WHERE status='RECORDED';
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS online_observation_gaps');
  }
}
