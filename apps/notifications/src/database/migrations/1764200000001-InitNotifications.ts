import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitNotifications1764200000001 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE notifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id text NOT NULL UNIQUE,
      user_id uuid NOT NULL,
      type text NOT NULL CHECK (type IN ('offer.created','offer.accepted','provider.departed','post.cancelled','job.completed','provider.verification_updated')),
      title text NOT NULL,
      body text NOT NULL,
      post_id uuid,
      is_read boolean NOT NULL DEFAULT false,
      read_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT NOW()
    )`);
    await runner.query(
      'CREATE INDEX idx_notifications_user_created ON notifications (user_id, created_at DESC, id DESC)',
    );
    await runner.query(
      'CREATE INDEX idx_notifications_user_unread ON notifications (user_id) WHERE is_read = false',
    );
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE notifications');
  }
}
