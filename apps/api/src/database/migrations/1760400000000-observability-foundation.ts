import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ObservabilityFoundation1760400000000 implements MigrationInterface {
  name = 'ObservabilityFoundation1760400000000';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE node_heartbeats (
      instance_id varchar(128) PRIMARY KEY,
      role varchar(16) NOT NULL CHECK (role IN ('api','worker')),
      started_at timestamptz NOT NULL,
      last_seen_at timestamptz NOT NULL
    ); CREATE INDEX idx_node_heartbeats_last_seen ON node_heartbeats(last_seen_at DESC);`);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS node_heartbeats;');
  }
}
