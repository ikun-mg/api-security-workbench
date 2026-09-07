import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AuditIntegrity1760500000000 implements MigrationInterface {
  name = 'AuditIntegrity1760500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE EXTENSION IF NOT EXISTS pgcrypto;

      ALTER TABLE audit_events
        ADD COLUMN chain_sequence bigint,
        ADD COLUMN previous_hash bytea,
        ADD COLUMN event_hash bytea;

      CREATE TABLE audit_chain_heads (
        scope_key varchar(64) PRIMARY KEY,
        last_sequence bigint NOT NULL CHECK (last_sequence >= 0),
        last_hash bytea,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE OR REPLACE FUNCTION audit_event_digest(
        p_previous bytea,
        p_sequence bigint,
        p_id uuid,
        p_project_id uuid,
        p_actor_user_id uuid,
        p_request_id varchar,
        p_action varchar,
        p_outcome varchar,
        p_resource_type varchar,
        p_resource_id varchar,
        p_metadata jsonb,
        p_created_at timestamptz
      ) RETURNS bytea
      LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
        SELECT digest(
          COALESCE(p_previous, ''::bytea) || convert_to(jsonb_build_array(
            p_sequence,
            p_id::text,
            p_project_id::text,
            p_actor_user_id::text,
            p_request_id,
            p_action,
            p_outcome,
            p_resource_type,
            p_resource_id,
            p_metadata,
            to_char(p_created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
          )::text, 'UTF8'),
          'sha256'
        );
      $$;

      DO $$
      DECLARE
        scope_record record;
        event_record audit_events%ROWTYPE;
        sequence_value bigint;
        previous_value bytea;
        digest_value bytea;
        scope_value varchar(64);
      BEGIN
        FOR scope_record IN SELECT DISTINCT project_id FROM audit_events LOOP
          sequence_value := 0;
          previous_value := NULL;
          scope_value := COALESCE(scope_record.project_id::text, '__global__');
          FOR event_record IN
            SELECT * FROM audit_events
            WHERE project_id IS NOT DISTINCT FROM scope_record.project_id
            ORDER BY created_at, id
          LOOP
            sequence_value := sequence_value + 1;
            digest_value := audit_event_digest(
              previous_value, sequence_value, event_record.id, event_record.project_id,
              event_record.actor_user_id, event_record.request_id, event_record.action,
              event_record.outcome, event_record.resource_type, event_record.resource_id,
              event_record.metadata, event_record.created_at
            );
            UPDATE audit_events SET chain_sequence = sequence_value,
              previous_hash = previous_value, event_hash = digest_value
            WHERE id = event_record.id;
            previous_value := digest_value;
          END LOOP;
          INSERT INTO audit_chain_heads(scope_key, last_sequence, last_hash)
          VALUES (scope_value, sequence_value, previous_value);
        END LOOP;
      END $$;

      ALTER TABLE audit_events
        ALTER COLUMN chain_sequence SET NOT NULL,
        ALTER COLUMN event_hash SET NOT NULL;
      CREATE UNIQUE INDEX uq_audit_scope_sequence
        ON audit_events((COALESCE(project_id, '00000000-0000-0000-0000-000000000000'::uuid)), chain_sequence);

      CREATE OR REPLACE FUNCTION assign_audit_event_chain() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        scope_value varchar(64);
        head_sequence bigint;
        head_hash bytea;
      BEGIN
        scope_value := COALESCE(NEW.project_id::text, '__global__');
        PERFORM pg_advisory_xact_lock(hashtext('audit-chain:' || scope_value));
        INSERT INTO audit_chain_heads(scope_key, last_sequence, last_hash)
          VALUES (scope_value, 0, NULL) ON CONFLICT (scope_key) DO NOTHING;
        SELECT last_sequence, last_hash INTO head_sequence, head_hash
          FROM audit_chain_heads WHERE scope_key = scope_value FOR UPDATE;
        NEW.chain_sequence := head_sequence + 1;
        NEW.previous_hash := head_hash;
        NEW.event_hash := audit_event_digest(
          NEW.previous_hash, NEW.chain_sequence, NEW.id, NEW.project_id,
          NEW.actor_user_id, NEW.request_id, NEW.action, NEW.outcome,
          NEW.resource_type, NEW.resource_id, NEW.metadata, NEW.created_at
        );
        UPDATE audit_chain_heads SET last_sequence = NEW.chain_sequence,
          last_hash = NEW.event_hash, updated_at = now() WHERE scope_key = scope_value;
        RETURN NEW;
      END $$;

      CREATE OR REPLACE FUNCTION reject_audit_event_mutation() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'audit_events are append-only' USING ERRCODE = '55000';
      END $$;

      CREATE TRIGGER trg_audit_event_chain BEFORE INSERT ON audit_events
        FOR EACH ROW EXECUTE FUNCTION assign_audit_event_chain();
      CREATE TRIGGER trg_audit_event_append_only BEFORE UPDATE OR DELETE ON audit_events
        FOR EACH ROW EXECUTE FUNCTION reject_audit_event_mutation();

      CREATE OR REPLACE FUNCTION verify_audit_chain(p_project_id uuid) RETURNS boolean
      LANGUAGE plpgsql STABLE AS $$
      DECLARE
        event_record audit_events%ROWTYPE;
        expected_sequence bigint := 0;
        expected_previous bytea := NULL;
        expected_digest bytea;
        scope_value varchar(64) := COALESCE(p_project_id::text, '__global__');
        head_record audit_chain_heads%ROWTYPE;
      BEGIN
        FOR event_record IN
          SELECT * FROM audit_events
          WHERE project_id IS NOT DISTINCT FROM p_project_id
          ORDER BY chain_sequence
        LOOP
          expected_sequence := expected_sequence + 1;
          expected_digest := audit_event_digest(
            expected_previous, expected_sequence, event_record.id, event_record.project_id,
            event_record.actor_user_id, event_record.request_id, event_record.action,
            event_record.outcome, event_record.resource_type, event_record.resource_id,
            event_record.metadata, event_record.created_at
          );
          IF event_record.chain_sequence <> expected_sequence
            OR event_record.previous_hash IS DISTINCT FROM expected_previous
            OR event_record.event_hash IS DISTINCT FROM expected_digest THEN
            RETURN false;
          END IF;
          expected_previous := event_record.event_hash;
        END LOOP;
        SELECT * INTO head_record FROM audit_chain_heads WHERE scope_key = scope_value;
        IF expected_sequence = 0 THEN RETURN head_record.scope_key IS NULL; END IF;
        RETURN head_record.last_sequence = expected_sequence
          AND head_record.last_hash IS NOT DISTINCT FROM expected_previous;
      END $$;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP FUNCTION IF EXISTS verify_audit_chain(uuid);
      DROP TRIGGER IF EXISTS trg_audit_event_append_only ON audit_events;
      DROP TRIGGER IF EXISTS trg_audit_event_chain ON audit_events;
      DROP FUNCTION IF EXISTS reject_audit_event_mutation();
      DROP FUNCTION IF EXISTS assign_audit_event_chain();
      DROP INDEX IF EXISTS uq_audit_scope_sequence;
      DROP FUNCTION IF EXISTS audit_event_digest(bytea,bigint,uuid,uuid,uuid,varchar,varchar,varchar,varchar,varchar,jsonb,timestamptz);
      DROP TABLE IF EXISTS audit_chain_heads;
      ALTER TABLE audit_events DROP COLUMN IF EXISTS event_hash,
        DROP COLUMN IF EXISTS previous_hash, DROP COLUMN IF EXISTS chain_sequence;
    `);
  }
}
