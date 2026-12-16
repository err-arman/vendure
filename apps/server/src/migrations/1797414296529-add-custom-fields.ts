import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the Product custom fields that back the pre-order feature:
 * `isPreOrder`, `releaseDate`, `preOrderStartDate`, `preOrderEndDate`
 * (see the `customFields.Product` block in `vendure-config.ts`).
 *
 * This file originally contained a full-schema dump generated against an empty
 * database (98 `CREATE TABLE` statements). It could never run against an
 * existing installation: its first statement tried to create the already
 * existing `collection_asset` table, so it failed and rolled back. It is
 * replaced here by the additive change it was meant to express. The migration
 * has never been recorded in any database (it failed before writing its
 * history row), so replacing the body does not create a history gap.
 *
 * Column names, types and defaults match what TypeORM reports for the entities
 * in this release: a nullable `boolean` with a `false` default and three
 * nullable timestamps with microsecond precision.
 */
export class AddCustomFields1797414296529 implements MigrationInterface {
  name = 'AddCustomFields1797414296529';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "product" ADD COLUMN IF NOT EXISTS "customFieldsIspreorder" boolean DEFAULT false',
    );
    await queryRunner.query(
      'ALTER TABLE "product" ADD COLUMN IF NOT EXISTS "customFieldsReleasedate" TIMESTAMP(6)',
    );
    await queryRunner.query(
      'ALTER TABLE "product" ADD COLUMN IF NOT EXISTS "customFieldsPreorderstartdate" TIMESTAMP(6)',
    );
    await queryRunner.query(
      'ALTER TABLE "product" ADD COLUMN IF NOT EXISTS "customFieldsPreorderenddate" TIMESTAMP(6)',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "product" DROP COLUMN IF EXISTS "customFieldsPreorderenddate"',
    );
    await queryRunner.query(
      'ALTER TABLE "product" DROP COLUMN IF EXISTS "customFieldsPreorderstartdate"',
    );
    await queryRunner.query(
      'ALTER TABLE "product" DROP COLUMN IF EXISTS "customFieldsReleasedate"',
    );
    await queryRunner.query(
      'ALTER TABLE "product" DROP COLUMN IF EXISTS "customFieldsIspreorder"',
    );
  }
}
