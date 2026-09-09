import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ManualDispositions1760700000000 implements MigrationInterface {
  name = 'ManualDispositions1760700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE manual_dispositions (
        id uuid PRIMARY KEY,
        task_id uuid NOT NULL UNIQUE REFERENCES automation_tasks(id),
        project_id uuid NOT NULL REFERENCES projects(id),
        actor_user_id uuid NOT NULL REFERENCES users(id),
        request_id varchar(128) NOT NULL,
        decision varchar(32) NOT NULL CHECK (decision IN ('CONFIRM_EXECUTED','CONFIRM_NOT_EXECUTED','CANCEL')),
        reason varchar(500) NOT NULL CHECK (char_length(reason) BETWEEN 20 AND 500),
        evidence_reference varchar(160),
        previous_task_status varchar(32) NOT NULL,
        resulting_task_status varchar(32) NOT NULL,
        previous_call_state varchar(32),
        resulting_call_state varchar(32),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX manual_dispositions_project_created_idx ON manual_dispositions(project_id, created_at DESC);
      CREATE OR REPLACE FUNCTION reject_manual_disposition_mutation() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'manual_dispositions are append-only'; END $$;
      CREATE TRIGGER manual_dispositions_append_only
      BEFORE UPDATE OR DELETE ON manual_dispositions
      FOR EACH ROW EXECUTE FUNCTION reject_manual_disposition_mutation();
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TRIGGER IF EXISTS manual_dispositions_append_only ON manual_dispositions;
      DROP FUNCTION IF EXISTS reject_manual_disposition_mutation();
      DROP TABLE manual_dispositions;
    `);
  }
}
