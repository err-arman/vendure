import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Aligns the constraint and index names on the delivery-area tables with the
 * names TypeORM derives from the current entity metadata.
 *
 * `1765070000000-AddDynamicDeliveryAreas` created these objects with readable
 * names (`FK_delivery_area_translation_base`, ...), while the entities
 * (`@Index()`, `@Unique(['area', 'currencyCode'])`, `@ManyToOne`) make TypeORM
 * generate hash-based names (`FK_6a051d89c42672e63ea26a9bda8`, ...). The
 * objects are identical in every other respect -- same columns, same targets,
 * same ON DELETE/ON UPDATE actions -- only the identifiers differ.
 *
 * This matters because the deployment migration check compares the database
 * against the entity metadata and reports the generated `ADD CONSTRAINT` /
 * `CREATE INDEX` names as blocking differences. Renaming in place is a
 * metadata-only operation in PostgreSQL: no table rewrite, no drop/recreate
 * window in which referential integrity is not enforced.
 *
 * The old names are the ones created by the original migration, so the guards
 * make this a no-op on databases that already use the generated names.
 */
export class ReconcileDeliveryAreaConstraintNames1797500000000
  implements MigrationInterface
{
  name = 'ReconcileDeliveryAreaConstraintNames1797500000000';

  private readonly constraintRenames: Array<{
    table: string;
    from: string;
    to: string;
  }> = [
    {
      table: 'delivery_area_translation',
      from: 'FK_delivery_area_translation_base',
      to: 'FK_6a051d89c42672e63ea26a9bda8',
    },
    {
      table: 'delivery_area_price',
      from: 'FK_delivery_area_price_area',
      to: 'FK_fc04c77a2fc1b7bb79c558cb5f9',
    },
    {
      // Renaming a UNIQUE constraint also renames its backing index.
      table: 'delivery_area_price',
      from: 'UQ_delivery_area_price',
      to: 'UQ_364b43e41b9f6e98eb1ad56b7e6',
    },
    {
      table: 'order_delivery',
      from: 'FK_order_delivery_order',
      to: 'FK_74fc1d70a81d6e95ba3d71ffa19',
    },
    {
      table: 'order_delivery',
      from: 'FK_order_delivery_area',
      to: 'FK_5ab511d0b731cb476abaa84b004',
    },
    {
      table: 'delivery_area_channels_channel',
      from: 'FK_delivery_area_channels_channel',
      to: 'FK_dea399f572ba74275f4406df740',
    },
    {
      table: 'delivery_area_channels_channel',
      from: 'FK_delivery_area_channels_area',
      to: 'FK_f6ed0f1d41b06d7195f5747d2d1',
    },
  ];

  private readonly indexRenames: Array<{ from: string; to: string }> = [
    {
      from: 'IDX_delivery_area_translation_base',
      to: 'IDX_6a051d89c42672e63ea26a9bda',
    },
    {
      from: 'IDX_delivery_area_price_area',
      to: 'IDX_fc04c77a2fc1b7bb79c558cb5f',
    },
    {
      from: 'IDX_order_delivery_area',
      to: 'IDX_5ab511d0b731cb476abaa84b00',
    },
    {
      from: 'IDX_delivery_area_channels_area',
      to: 'IDX_f6ed0f1d41b06d7195f5747d2d',
    },
    {
      from: 'IDX_delivery_area_channels_channel',
      to: 'IDX_dea399f572ba74275f4406df74',
    },
  ];

  private renameConstraintSql(rename: {
    table: string;
    from: string;
    to: string;
  }): string {
    const { table, from, to } = rename;
    return `
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = '${from}' AND conrelid = to_regclass('"${table}"')
        ) AND NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = '${to}' AND conrelid = to_regclass('"${table}"')
        ) THEN
          ALTER TABLE "${table}" RENAME CONSTRAINT "${from}" TO "${to}";
        ELSIF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = '${to}' AND conrelid = to_regclass('"${table}"')
        ) THEN
          RAISE EXCEPTION
            'Cannot rename constraint % on %: neither the old nor the new name exists',
            '${from}', '${table}';
        END IF;
      END $$;
    `;
  }

  private renameIndexSql(rename: { from: string; to: string }): string {
    const { from, to } = rename;
    return `
      DO $$
      BEGIN
        IF to_regclass('"${from}"') IS NOT NULL
           AND to_regclass('"${to}"') IS NULL THEN
          ALTER INDEX "${from}" RENAME TO "${to}";
        ELSIF to_regclass('"${to}"') IS NULL THEN
          RAISE EXCEPTION
            'Cannot rename index %: neither the old nor the new name exists',
            '${from}';
        END IF;
      END $$;
    `;
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const rename of this.constraintRenames) {
      await queryRunner.query(this.renameConstraintSql(rename));
    }
    for (const rename of this.indexRenames) {
      await queryRunner.query(this.renameIndexSql(rename));
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const rename of this.indexRenames) {
      await queryRunner.query(
        this.renameIndexSql({ from: rename.to, to: rename.from }),
      );
    }
    for (const rename of this.constraintRenames) {
      await queryRunner.query(
        this.renameConstraintSql({
          table: rename.table,
          from: rename.to,
          to: rename.from,
        }),
      );
    }
  }
}
