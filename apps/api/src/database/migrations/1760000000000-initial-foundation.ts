import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialFoundation1760000000000 implements MigrationInterface {
  name = 'InitialFoundation1760000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE system_nodes (
        id uuid PRIMARY KEY,
        instance_id varchar(128) NOT NULL UNIQUE,
        role varchar(32) NOT NULL,
        last_seen_at timestamptz NOT NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS system_nodes');
  }
}
