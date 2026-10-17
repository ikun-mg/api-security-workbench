import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Add an audit-backed, policy-scoped source for gateway denials. */
export class OnlineRuleProjectDenials1761000000000 implements MigrationInterface {
  name = 'OnlineRuleProjectDenials1761000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE online_rule_events DROP CONSTRAINT online_rule_events_kind_check;
      ALTER TABLE online_rule_events DROP CONSTRAINT online_rule_events_gateway_request_id_fkey;
      ALTER TABLE online_rule_events ALTER COLUMN gateway_request_id DROP NOT NULL;
      ALTER TABLE online_rule_events ADD COLUMN audit_event_id uuid REFERENCES audit_events(id);
      CREATE UNIQUE INDEX online_rule_events_audit_event_idx
        ON online_rule_events(audit_event_id) WHERE audit_event_id IS NOT NULL;
      ALTER TABLE online_rule_events ADD CONSTRAINT online_rule_events_kind_check
        CHECK (kind IN ('ADMITTED','IDEMPOTENCY_REPLAY','PROJECT_DENIED'));
      ALTER TABLE online_rule_events ADD CONSTRAINT online_rule_events_source_check CHECK (
        (kind IN ('ADMITTED','IDEMPOTENCY_REPLAY') AND gateway_request_id IS NOT NULL AND audit_event_id IS NULL)
        OR (kind = 'PROJECT_DENIED' AND gateway_request_id IS NULL AND audit_event_id IS NOT NULL)
      );
      ALTER TABLE online_rule_events ADD CONSTRAINT online_rule_events_gateway_request_id_fkey
        FOREIGN KEY (gateway_request_id) REFERENCES gateway_requests(id);
      -- Historical windows cannot prove that all policy-scoped denials were captured.
      UPDATE online_rule_windows SET status='LATE_REVISION',
        quality_codes=CASE WHEN quality_codes ? 'PRE_DENIAL_CAPTURE_UNVERIFIED' THEN quality_codes
          ELSE quality_codes || '["PRE_DENIAL_CAPTURE_UNVERIFIED"]'::jsonb END
        WHERE status IN ('OPEN','COMPLETE','INSUFFICIENT_EVIDENCE');
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS online_rule_events_audit_event_idx;
      ALTER TABLE online_rule_events DROP CONSTRAINT IF EXISTS online_rule_events_source_check;
      ALTER TABLE online_rule_events DROP CONSTRAINT IF EXISTS online_rule_events_kind_check;
      DELETE FROM online_rule_events WHERE kind = 'PROJECT_DENIED';
      ALTER TABLE online_rule_events ADD CONSTRAINT online_rule_events_kind_check
        CHECK (kind IN ('ADMITTED','IDEMPOTENCY_REPLAY'));
      ALTER TABLE online_rule_events DROP COLUMN IF EXISTS audit_event_id;
      ALTER TABLE online_rule_events ALTER COLUMN gateway_request_id SET NOT NULL;
    `);
  }
}
