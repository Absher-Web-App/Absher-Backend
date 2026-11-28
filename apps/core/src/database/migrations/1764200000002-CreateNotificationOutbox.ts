import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateNotificationOutbox1764200000002 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE notification_outbox (
        event_id uuid PRIMARY KEY,
        payload jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT NOW(),
        next_attempt_at timestamptz NOT NULL DEFAULT NOW(),
        attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX idx_notification_outbox_pending
      ON notification_outbox (next_attempt_at, created_at, event_id)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE notification_outbox');
  }
}
