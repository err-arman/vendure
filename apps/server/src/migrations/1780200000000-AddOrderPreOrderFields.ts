import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the read-only order custom fields used to snapshot whether an order was
 * placed as a pre-order. Development uses `synchronize`, but production needs
 * this migration.
 */
export class AddOrderPreOrderFields1780200000000 implements MigrationInterface {
  name = 'AddOrderPreOrderFields1780200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "order" ADD COLUMN IF NOT EXISTS "customFieldsPreorder" boolean',
    );
    await queryRunner.query(
      'ALTER TABLE "order" ADD COLUMN IF NOT EXISTS "customFieldsPreorderreleasedate" timestamp without time zone',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "order" DROP COLUMN IF EXISTS "customFieldsPreorderreleasedate"',
    );
    await queryRunner.query(
      'ALTER TABLE "order" DROP COLUMN IF EXISTS "customFieldsPreorder"',
    );
  }
}
