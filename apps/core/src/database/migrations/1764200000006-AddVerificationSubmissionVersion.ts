import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddVerificationSubmissionVersion1764200000006 implements MigrationInterface {
  name = 'AddVerificationSubmissionVersion1764200000006';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE provider_profiles
        ADD COLUMN IF NOT EXISTS submission_id uuid,
        ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
    `);

    // Backfill existing uploaded documents using updated_at as the initial
    // immutable submission timestamp before enforcing tuple consistency.
    await queryRunner.query(`
      UPDATE provider_profiles
      SET
        submission_id = COALESCE(submission_id, gen_random_uuid()),
        submitted_at = COALESCE(submitted_at, updated_at)
      WHERE id_document_url IS NOT NULL
        AND (submission_id IS NULL OR submitted_at IS NULL);
    `);

    await queryRunner.query(`
      ALTER TABLE provider_profiles
        DROP CONSTRAINT IF EXISTS chk_provider_profiles_submission_tuple,
        ADD CONSTRAINT chk_provider_profiles_submission_tuple CHECK (
          (id_document_url IS NULL AND submission_id IS NULL AND submitted_at IS NULL)
          OR (id_document_url IS NOT NULL AND submission_id IS NOT NULL AND submitted_at IS NOT NULL)
        );
    `);

    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_provider_profiles_verification_pending;`,
    );
    await queryRunner.query(`
      CREATE INDEX idx_provider_profiles_verification_pending
        ON provider_profiles (submitted_at ASC, id ASC)
        WHERE verification_status = 'pending';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_provider_profiles_verification_pending;`,
    );
    await queryRunner.query(`
      CREATE INDEX idx_provider_profiles_verification_pending
        ON provider_profiles (updated_at DESC, id DESC)
        WHERE verification_status = 'pending';
    `);
    await queryRunner.query(`
      ALTER TABLE provider_profiles
        DROP CONSTRAINT IF EXISTS chk_provider_profiles_submission_tuple,
        DROP COLUMN IF EXISTS submitted_at,
        DROP COLUMN IF EXISTS submission_id;
    `);
  }
}
