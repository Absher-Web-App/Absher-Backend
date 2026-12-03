import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddChatNotificationType1764200000002
  implements MigrationInterface
{
  name = 'AddChatNotificationType1764200000002';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE notifications
        DROP CONSTRAINT IF EXISTS notifications_type_check,
        ADD CONSTRAINT notifications_type_check CHECK (
          type IN (
            'offer.created',
            'offer.accepted',
            'provider.departed',
            'post.cancelled',
            'job.completed',
            'provider.verification_updated',
            'chat.message_received'
          )
        );
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(
      `DELETE FROM notifications WHERE type = 'chat.message_received';`,
    );
    await runner.query(`
      ALTER TABLE notifications
        DROP CONSTRAINT IF EXISTS notifications_type_check,
        ADD CONSTRAINT notifications_type_check CHECK (
          type IN (
            'offer.created',
            'offer.accepted',
            'provider.departed',
            'post.cancelled',
            'job.completed',
            'provider.verification_updated'
          )
        );
    `);
  }
}
