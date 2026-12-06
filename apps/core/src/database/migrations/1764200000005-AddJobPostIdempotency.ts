import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddJobPostIdempotency1764200000005 implements MigrationInterface {
  name = 'AddJobPostIdempotency1764200000005';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE job_posts
        ADD COLUMN idempotency_key text,
        ADD COLUMN idempotency_payload_hash text,
        ADD CONSTRAINT chk_job_posts_idempotency CHECK (
          (idempotency_key IS NULL AND idempotency_payload_hash IS NULL)
          OR (idempotency_key IS NOT NULL AND idempotency_payload_hash IS NOT NULL)
        );
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_job_posts_client_idempotency_key
        ON job_posts (client_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS uq_job_posts_client_idempotency_key;`,
    );

    await queryRunner.query(`
      ALTER TABLE job_posts
        DROP CONSTRAINT IF EXISTS chk_job_posts_idempotency,
        DROP COLUMN IF EXISTS idempotency_payload_hash,
        DROP COLUMN IF EXISTS idempotency_key;
    `);
  }
}
