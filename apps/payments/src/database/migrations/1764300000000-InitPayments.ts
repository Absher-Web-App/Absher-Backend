import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitPayments1764300000000 implements MigrationInterface {
  name = 'InitPayments1764300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto";`);

    await queryRunner.query(`
      CREATE TABLE payments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        post_id uuid NOT NULL,
        offer_id uuid NOT NULL UNIQUE,
        client_id uuid NOT NULL,
        provider_id uuid NOT NULL,
        idempotency_key text NOT NULL UNIQUE,
        total_amount numeric(12,2) NOT NULL,
        provider_payout_amount numeric(12,2) NOT NULL DEFAULT 0.00,
        client_refund_amount numeric(12,2) NOT NULL DEFAULT 0.00,
        platform_fee_amount numeric(12,2) NOT NULL DEFAULT 0.00,
        status text NOT NULL DEFAULT 'held'
          CHECK (status IN ('held', 'released', 'refunded_full', 'split_50_50')),
        held_at timestamptz NOT NULL DEFAULT now(),
        settled_at timestamptz,
        CONSTRAINT chk_payments_conservation CHECK (
          total_amount > 0
          AND provider_payout_amount >= 0
          AND client_refund_amount >= 0
          AND platform_fee_amount >= 0
          AND (
            status = 'held'
            OR provider_payout_amount + client_refund_amount + platform_fee_amount = total_amount
          )
        )
      );
    `);

    await queryRunner.query(`
      CREATE INDEX idx_payments_post_id ON payments (post_id);
    `);
    await queryRunner.query(`
      CREATE INDEX idx_payments_client_held ON payments (client_id, held_at DESC, id DESC);
    `);
    await queryRunner.query(`
      CREATE INDEX idx_payments_provider_held ON payments (provider_id, held_at DESC, id DESC);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_payments_provider_held;`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_payments_client_held;`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_payments_post_id;`);
    await queryRunner.query(`DROP TABLE IF EXISTS payments;`);
  }
}
