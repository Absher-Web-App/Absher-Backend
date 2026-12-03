import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddChatTables1764200000004 implements MigrationInterface {
  name = 'AddChatTables1764200000004';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE conversations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        offer_id uuid NOT NULL UNIQUE REFERENCES offers(id) ON DELETE RESTRICT,
        post_id uuid NOT NULL REFERENCES job_posts(id) ON DELETE RESTRICT,
        client_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        provider_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        status text NOT NULL DEFAULT 'active'
          CHECK (status IN ('active', 'closed')),
        closed_reason text
          CHECK (closed_reason IS NULL OR closed_reason IN ('completed', 'cancelled')),
        last_activity_at timestamptz NOT NULL DEFAULT now(),
        last_message_preview text,
        client_last_read_at timestamptz,
        provider_last_read_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        closed_at timestamptz,
        CONSTRAINT chk_conversations_distinct_parties CHECK (client_id <> provider_id),
        CONSTRAINT chk_conversations_closed_state CHECK (
          (status = 'active' AND closed_at IS NULL AND closed_reason IS NULL)
          OR (status = 'closed' AND closed_at IS NOT NULL AND closed_reason IS NOT NULL)
        )
      );
    `);

    await queryRunner.query(`
      CREATE INDEX idx_conversations_client_activity
        ON conversations (client_id, last_activity_at DESC, id DESC);
    `);
    await queryRunner.query(`
      CREATE INDEX idx_conversations_provider_activity
        ON conversations (provider_id, last_activity_at DESC, id DESC);
    `);
    await queryRunner.query(`
      CREATE INDEX idx_conversations_post_id
        ON conversations (post_id);
    `);

    await queryRunner.query(`
      CREATE TABLE messages (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT,
        sender_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 2000),
        client_message_id uuid,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    await queryRunner.query(`
      CREATE INDEX idx_messages_conversation_cursor
        ON messages (conversation_id, created_at DESC, id DESC);
    `);
    await queryRunner.query(`
      CREATE INDEX idx_messages_sender_id
        ON messages (sender_id);
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_messages_client_idempotency
        ON messages (conversation_id, sender_id, client_message_id)
        WHERE client_message_id IS NOT NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS messages;`);
    await queryRunner.query(`DROP TABLE IF EXISTS conversations;`);
  }
}
