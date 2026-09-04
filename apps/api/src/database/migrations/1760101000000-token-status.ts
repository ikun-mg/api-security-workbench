import type { MigrationInterface, QueryRunner } from 'typeorm';

export class TokenStatus1760101000000 implements MigrationInterface {
  name = 'TokenStatus1760101000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE project_tokens
        ADD COLUMN status varchar(32) NOT NULL DEFAULT 'ACTIVE',
        ADD CONSTRAINT chk_project_tokens_status CHECK (status IN ('ACTIVE', 'DISABLED'));
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE project_tokens
        DROP CONSTRAINT chk_project_tokens_status,
        DROP COLUMN status;
    `);
  }
}
