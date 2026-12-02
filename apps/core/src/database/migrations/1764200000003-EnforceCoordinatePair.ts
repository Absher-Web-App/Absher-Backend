import type { MigrationInterface, QueryRunner } from 'typeorm';

export class EnforceCoordinatePair1764200000003 implements MigrationInterface {
  name = 'EnforceCoordinatePair1764200000003';

  async up(queryRunner: QueryRunner): Promise<void> {
    // Fail rather than silently changing location data. The constraint itself
    // also validates existing rows, including writes racing with this preflight.
    const [result] = await queryRunner.query(`
      SELECT EXISTS (
        SELECT 1 FROM job_posts WHERE
          (latitude IS NULL) <> (longitude IS NULL)
          OR latitude NOT BETWEEN -90 AND 90
          OR longitude NOT BETWEEN -180 AND 180
      ) AS invalid
    `);
    if (result.invalid)
      throw new Error(
        'Cannot enforce coordinate pairs: remediate invalid job_posts locations before retrying',
      );
    await queryRunner.query(`ALTER TABLE job_posts
      DROP CONSTRAINT chk_job_posts_pin,
      ADD CONSTRAINT chk_job_posts_pin CHECK (
        (latitude IS NULL AND longitude IS NULL)
        OR (latitude IS NOT NULL AND longitude IS NOT NULL
          AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
      )`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE job_posts
      DROP CONSTRAINT chk_job_posts_pin,
      ADD CONSTRAINT chk_job_posts_pin CHECK (
        (latitude IS NULL AND longitude IS NULL)
        OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
      )`);
  }
}
