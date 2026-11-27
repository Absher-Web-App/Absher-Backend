import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitCore1764200000000 implements MigrationInterface {
  name = 'InitCore1764200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto";`);

    await queryRunner.query(`
      CREATE TABLE users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        full_name text NOT NULL,
        email text NOT NULL UNIQUE,
        phone text NOT NULL UNIQUE,
        password_hash text NOT NULL,
        refresh_token_hash text,
        refresh_token_expires_at timestamptz,
        role text NOT NULL CHECK (role IN ('client', 'provider', 'admin')),
        city text NOT NULL,
        avatar_url text,
        is_suspended boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    await queryRunner.query(`
      CREATE TABLE service_categories (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name_ar text NOT NULL,
        name_en text NOT NULL,
        slug text NOT NULL UNIQUE,
        icon_name text NOT NULL,
        is_active boolean NOT NULL DEFAULT true
      );
    `);

    await queryRunner.query(`
      CREATE TABLE provider_profiles (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
        bio text,
        verification_status text NOT NULL DEFAULT 'unverified'
          CHECK (verification_status IN ('unverified', 'pending', 'verified', 'rejected')),
        id_document_url text,
        verification_rejection_reason text,
        avg_rating numeric(3,2) NOT NULL DEFAULT 0.00
          CHECK (avg_rating >= 0 AND avg_rating <= 5),
        completed_jobs_count int NOT NULL DEFAULT 0
          CHECK (completed_jobs_count >= 0),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    await queryRunner.query(`
      CREATE TABLE job_posts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        client_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        category_id uuid NOT NULL REFERENCES service_categories(id) ON DELETE RESTRICT,
        assigned_provider_id uuid REFERENCES users(id) ON DELETE RESTRICT,
        description text NOT NULL,
        city text NOT NULL,
        area text NOT NULL,
        exact_address text,
        latitude numeric(9,6),
        longitude numeric(9,6),
        max_price numeric(12,2) NOT NULL CHECK (max_price > 0),
        timing_type text NOT NULL CHECK (timing_type IN ('asap', 'scheduled')),
        scheduled_at timestamptz,
        expires_at timestamptz,
        status text NOT NULL DEFAULT 'open'
          CHECK (status IN ('open', 'assigned', 'on_the_way', 'in_progress', 'completed', 'cancelled')),
        assigned_at timestamptz,
        departed_at timestamptz,
        started_at timestamptz,
        completed_at timestamptz,
        cancelled_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_job_posts_timing CHECK (
          (timing_type = 'asap' AND expires_at IS NOT NULL AND scheduled_at IS NULL)
          OR (timing_type = 'scheduled' AND scheduled_at IS NOT NULL AND expires_at IS NULL)
        ),
        CONSTRAINT chk_job_posts_pin CHECK (
          (latitude IS NULL AND longitude IS NULL)
          OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
        )
      );
    `);

    await queryRunner.query(`
      CREATE TABLE offers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        post_id uuid NOT NULL REFERENCES job_posts(id) ON DELETE RESTRICT,
        provider_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        offered_price numeric(12,2) NOT NULL CHECK (offered_price > 0),
        note text,
        status text NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'accepted', 'rejected', 'cancelled')),
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    await queryRunner.query(`
      CREATE TABLE post_cancellations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        post_id uuid NOT NULL REFERENCES job_posts(id) ON DELETE RESTRICT,
        offer_id uuid NOT NULL UNIQUE REFERENCES offers(id) ON DELETE RESTRICT,
        client_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        provider_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        post_status_at_cancel text NOT NULL CHECK (post_status_at_cancel IN ('assigned', 'on_the_way')),
        reason text NOT NULL CHECK (length(trim(reason)) > 0),
        admin_status text NOT NULL DEFAULT 'unread'
          CHECK (admin_status IN ('unread', 'reviewed', 'action_taken')),
        admin_action_log text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    await queryRunner.query(`
      CREATE TABLE reviews (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        post_id uuid NOT NULL UNIQUE REFERENCES job_posts(id) ON DELETE RESTRICT,
        client_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        provider_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        rating int NOT NULL CHECK (rating BETWEEN 1 AND 5),
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    await queryRunner.query(`
      CREATE TABLE admin_notes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        post_id uuid NOT NULL UNIQUE REFERENCES job_posts(id) ON DELETE RESTRICT,
        client_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        provider_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        note_text text NOT NULL CHECK (length(trim(note_text)) > 0),
        admin_status text NOT NULL DEFAULT 'unread'
          CHECK (admin_status IN ('unread', 'reviewed', 'action_taken')),
        admin_action_log text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    // Partial unique concurrency guards (PG 23505 -> 409 Conflict via HttpErrorFilter)
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_one_accepted_offer_per_post
        ON offers (post_id) WHERE status = 'accepted';
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_one_active_offer_per_provider_post
        ON offers (post_id, provider_id) WHERE status IN ('pending', 'accepted');
    `);

    // Partial feed, moderation, verification & refresh-token indexes
    await queryRunner.query(`
      CREATE INDEX idx_job_posts_open_cat_city
        ON job_posts (category_id, city, created_at DESC, id DESC)
        WHERE status = 'open';
    `);
    await queryRunner.query(`
      CREATE INDEX idx_job_posts_open_city
        ON job_posts (city, created_at DESC, id DESC)
        WHERE status = 'open';
    `);
    await queryRunner.query(`
      CREATE INDEX idx_admin_notes_unread
        ON admin_notes (created_at DESC, id DESC)
        WHERE admin_status = 'unread';
    `);
    await queryRunner.query(`
      CREATE INDEX idx_post_cancellations_unread
        ON post_cancellations (created_at DESC, id DESC)
        WHERE admin_status = 'unread';
    `);
    await queryRunner.query(`
      CREATE INDEX idx_provider_profiles_verification_pending
        ON provider_profiles (updated_at DESC, id DESC)
        WHERE verification_status = 'pending';
    `);
    await queryRunner.query(`
      CREATE INDEX idx_users_refresh_token
        ON users (refresh_token_hash)
        WHERE refresh_token_hash IS NOT NULL;
    `);

    // Child FK B-tree indexes
    await queryRunner.query(
      `CREATE INDEX idx_job_posts_client_id ON job_posts (client_id);`,
    );
    await queryRunner.query(
      `CREATE INDEX idx_job_posts_category_id ON job_posts (category_id);`,
    );
    await queryRunner.query(
      `CREATE INDEX idx_job_posts_assigned_provider_id ON job_posts (assigned_provider_id);`,
    );
    await queryRunner.query(
      `CREATE INDEX idx_offers_post_id ON offers (post_id);`,
    );
    await queryRunner.query(
      `CREATE INDEX idx_offers_provider_id ON offers (provider_id);`,
    );
    await queryRunner.query(
      `CREATE INDEX idx_post_cancellations_post_id ON post_cancellations (post_id);`,
    );
    await queryRunner.query(
      `CREATE INDEX idx_post_cancellations_client_id ON post_cancellations (client_id);`,
    );
    await queryRunner.query(
      `CREATE INDEX idx_post_cancellations_provider_id ON post_cancellations (provider_id);`,
    );
    await queryRunner.query(
      `CREATE INDEX idx_reviews_client_id ON reviews (client_id);`,
    );
    await queryRunner.query(
      `CREATE INDEX idx_reviews_provider_id ON reviews (provider_id);`,
    );
    await queryRunner.query(
      `CREATE INDEX idx_admin_notes_client_id ON admin_notes (client_id);`,
    );
    await queryRunner.query(
      `CREATE INDEX idx_admin_notes_provider_id ON admin_notes (provider_id);`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS admin_notes;`);
    await queryRunner.query(`DROP TABLE IF EXISTS reviews;`);
    await queryRunner.query(`DROP TABLE IF EXISTS post_cancellations;`);
    await queryRunner.query(`DROP TABLE IF EXISTS offers;`);
    await queryRunner.query(`DROP TABLE IF EXISTS job_posts;`);
    await queryRunner.query(`DROP TABLE IF EXISTS provider_profiles;`);
    await queryRunner.query(`DROP TABLE IF EXISTS service_categories;`);
    await queryRunner.query(`DROP TABLE IF EXISTS users;`);
  }
}
