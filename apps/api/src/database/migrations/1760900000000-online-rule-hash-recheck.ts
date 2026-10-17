import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Independent observation maintenance: never runs inside a gateway result transaction. */
export class OnlineRuleHashRecheck1760900000000 implements MigrationInterface {
  name = 'OnlineRuleHashRecheck1760900000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE online_rule_windows ADD COLUMN last_verified_at timestamptz;
      CREATE INDEX online_rule_windows_recheck_idx
        ON online_rule_windows(last_verified_at ASC NULLS FIRST, assessed_at, id)
        WHERE status IN ('COMPLETE','INSUFFICIENT_EVIDENCE');

      -- Old timestamp-based checks cannot prove that a prior result did not
      -- commit after assessment. Keep the evidence snapshot, not its claim of freshness.
      UPDATE online_rule_windows
      SET status = 'LATE_REVISION',
        quality_codes = CASE WHEN quality_codes ? 'PRE_HASH_RECHECK_UNVERIFIED' THEN quality_codes
          ELSE quality_codes || '["PRE_HASH_RECHECK_UNVERIFIED"]'::jsonb END
      WHERE status IN ('COMPLETE', 'INSUFFICIENT_EVIDENCE')
        AND assessed_at IS NOT NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS online_rule_windows_recheck_idx;
      ALTER TABLE online_rule_windows DROP COLUMN IF EXISTS last_verified_at;
    `);
  }
}
