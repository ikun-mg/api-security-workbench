import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Independent, expiry-bound gateway-operation bans; never changes channel_states. */
export class ProjectApiBans1761300000000 implements MigrationInterface {
  name = 'ProjectApiBans1761300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE project_api_bans (
        id uuid PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects(id),
        operation varchar(32) NOT NULL CHECK (operation IN ('RESPONSES','HARNESS_ECHO')),
        reason varchar(500) NOT NULL CHECK (length(btrim(reason)) >= 20),
        created_by uuid NOT NULL REFERENCES users(id),
        request_id varchar(128) NOT NULL,
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        revoked_by uuid REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        CHECK (expires_at > created_at),
        CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
      );
      CREATE INDEX project_api_bans_active_lookup ON project_api_bans(project_id, operation, expires_at)
        WHERE revoked_at IS NULL;
      CREATE INDEX project_api_bans_history ON project_api_bans(project_id, created_at DESC);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS project_api_bans');
  }
}
