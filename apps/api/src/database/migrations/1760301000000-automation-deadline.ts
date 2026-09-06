import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AutomationDeadline1760301000000 implements MigrationInterface {
  name = 'AutomationDeadline1760301000000';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query("ALTER TABLE automation_tasks ADD COLUMN expires_at timestamptz; UPDATE automation_tasks SET expires_at = created_at + interval '10 minutes'; ALTER TABLE automation_tasks ALTER COLUMN expires_at SET NOT NULL; CREATE INDEX idx_automation_tasks_deadline ON automation_tasks(status, expires_at);");
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_automation_tasks_deadline; ALTER TABLE automation_tasks DROP COLUMN expires_at;');
  }
}
