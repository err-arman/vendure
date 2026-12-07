import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDynamicDeliveryAreas1765070000000 implements MigrationInterface {
  name = 'AddDynamicDeliveryAreas1765070000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "delivery_area" (
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "enabled" boolean NOT NULL DEFAULT true,
        "sortOrder" integer NOT NULL DEFAULT '0',
        "deletedAt" TIMESTAMP,
        "id" SERIAL NOT NULL,
        "price" integer NOT NULL,
        CONSTRAINT "PK_delivery_area" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "delivery_area_translation" (
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "languageCode" character varying NOT NULL,
        "name" character varying NOT NULL DEFAULT '',
        "description" character varying NOT NULL DEFAULT '',
        "id" SERIAL NOT NULL,
        "baseId" integer,
        CONSTRAINT "PK_delivery_area_translation" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_delivery_area_translation_base" ON "delivery_area_translation" ("baseId")`);
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_delivery_area_translation_base') THEN
          ALTER TABLE "delivery_area_translation"
          ADD CONSTRAINT "FK_delivery_area_translation_base"
          FOREIGN KEY ("baseId") REFERENCES "delivery_area"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
        END IF;
      END $$;
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "delivery_area_price" (
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "currencyCode" character varying NOT NULL,
        "id" SERIAL NOT NULL,
        "price" integer NOT NULL,
        "areaId" integer,
        CONSTRAINT "UQ_delivery_area_price" UNIQUE ("areaId", "currencyCode"),
        CONSTRAINT "PK_delivery_area_price" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_delivery_area_price_area" ON "delivery_area_price" ("areaId")`);
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_delivery_area_price_area') THEN
          ALTER TABLE "delivery_area_price"
          ADD CONSTRAINT "FK_delivery_area_price_area"
          FOREIGN KEY ("areaId") REFERENCES "delivery_area"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
        END IF;
      END $$;
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "order_delivery" (
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "name" character varying NOT NULL,
        "listPriceIncludesTax" boolean NOT NULL,
        "taxRate" double precision NOT NULL,
        "selectedAt" TIMESTAMP NOT NULL,
        "frozenAt" TIMESTAMP,
        "id" SERIAL NOT NULL,
        "orderId" integer NOT NULL,
        "deliveryAreaId" integer,
        "channelId" integer NOT NULL,
        "listPrice" integer NOT NULL,
        "priceWithTax" integer NOT NULL,
        CONSTRAINT "UQ_order_delivery_order" UNIQUE ("orderId"),
        CONSTRAINT "PK_order_delivery" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_order_delivery_area" ON "order_delivery" ("deliveryAreaId")`);
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_order_delivery_order') THEN
          ALTER TABLE "order_delivery"
          ADD CONSTRAINT "FK_order_delivery_order"
          FOREIGN KEY ("orderId") REFERENCES "order"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
        END IF;
      END $$;
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_order_delivery_area') THEN
          ALTER TABLE "order_delivery"
          ADD CONSTRAINT "FK_order_delivery_area"
          FOREIGN KEY ("deliveryAreaId") REFERENCES "delivery_area"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
        END IF;
      END $$;
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "delivery_area_channels_channel" (
        "deliveryAreaId" integer NOT NULL,
        "channelId" integer NOT NULL,
        CONSTRAINT "PK_delivery_area_channels_channel" PRIMARY KEY ("deliveryAreaId", "channelId")
      )
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_delivery_area_channels_area" ON "delivery_area_channels_channel" ("deliveryAreaId")`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_delivery_area_channels_channel" ON "delivery_area_channels_channel" ("channelId")`);
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_delivery_area_channels_area') THEN
          ALTER TABLE "delivery_area_channels_channel"
          ADD CONSTRAINT "FK_delivery_area_channels_area"
          FOREIGN KEY ("deliveryAreaId") REFERENCES "delivery_area"("id") ON DELETE CASCADE ON UPDATE CASCADE;
        END IF;
      END $$;
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_delivery_area_channels_channel') THEN
          ALTER TABLE "delivery_area_channels_channel"
          ADD CONSTRAINT "FK_delivery_area_channels_channel"
          FOREIGN KEY ("channelId") REFERENCES "channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
        END IF;
      END $$;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "delivery_area_channels_channel"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "order_delivery"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "delivery_area_price"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "delivery_area_translation"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "delivery_area"`);
  }
}
