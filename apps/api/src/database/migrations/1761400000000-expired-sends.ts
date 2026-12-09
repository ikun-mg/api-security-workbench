import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ExpiredSends1761400000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE INDEX idx_gateway_sending_age ON gateway_requests(created_at,id) WHERE state='SENDING'`);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX idx_gateway_sending_age');
  }
}
