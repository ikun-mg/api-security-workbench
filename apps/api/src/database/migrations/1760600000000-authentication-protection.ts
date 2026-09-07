import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AuthenticationProtection1760600000000 implements MigrationInterface {
  name = 'AuthenticationProtection1760600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE authentication_throttles (
        subject_digest bytea PRIMARY KEY,
        failure_count integer NOT NULL CHECK (failure_count > 0),
        window_started_at timestamptz NOT NULL,
        blocked_until timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query('CREATE INDEX authentication_throttles_blocked_until_idx ON authentication_throttles(blocked_until)');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE authentication_throttles');
  }
}
