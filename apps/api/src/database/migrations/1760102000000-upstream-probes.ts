import type { MigrationInterface, QueryRunner } from 'typeorm';

export class UpstreamProbes1760102000000 implements MigrationInterface {
  name = 'UpstreamProbes1760102000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE upstream_probes (
        id uuid PRIMARY KEY,
        project_id uuid NOT NULL REFERENCES projects(id),
        upstream_service_id uuid NOT NULL REFERENCES upstream_services(id),
        request_id varchar(128) NOT NULL,
        mode varchar(32) NOT NULL CHECK (mode = 'HARNESS'),
        outcome varchar(32) NOT NULL CHECK (outcome IN ('SUCCEEDED', 'FAILED')),
        http_status integer,
        latency_ms integer NOT NULL CHECK (latency_ms >= 0),
        error_code varchar(64),
        created_by uuid NOT NULL REFERENCES users(id),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_upstream_probes_project_time ON upstream_probes(project_id, created_at DESC);
      CREATE INDEX idx_upstream_probes_service ON upstream_probes(upstream_service_id);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS upstream_probes;');
  }
}
