import type { MigrationInterface, QueryRunner } from 'typeorm';

export class UniqueActiveCredential1761500000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    // Build first: if historical actives conflict, PostgreSQL aborts without retiring an arbitrary key.
    await queryRunner.query(`CREATE UNIQUE INDEX uq_upstream_credentials_active
      ON upstream_credentials(project_id, upstream_service_id) WHERE superseded_at IS NULL`);
    await queryRunner.query('DROP INDEX idx_upstream_credentials_active');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE INDEX idx_upstream_credentials_active
      ON upstream_credentials(project_id, upstream_service_id) WHERE superseded_at IS NULL`);
    await queryRunner.query('DROP INDEX uq_upstream_credentials_active');
  }
}
