import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Moves the Pathao-only tables into provider-agnostic tables so RedX and
 * Steadfast can be added without new entities or migrations.
 *
 * Safe on both fresh databases (Pathao tables are absent) and databases that
 * already ran `AddPathaoChannelCredentials1780000000000` (rows are copied).
 */
export class MigrateCourierProviderTables1780100000000
  implements MigrationInterface
{
  name = 'MigrateCourierProviderTables1780100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "courier_credentials" (
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "id" SERIAL NOT NULL,
        "channelId" integer NOT NULL,
        "providerCode" character varying NOT NULL,
        "metadata" jsonb NOT NULL DEFAULT '{}',
        "encryptedCredentials" text NOT NULL,
        CONSTRAINT "PK_courier_credentials" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_courier_credentials_channel_provider"
          UNIQUE ("channelId", "providerCode")
      )
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'FK_courier_credentials_channel'
        ) THEN
          ALTER TABLE "courier_credentials"
          ADD CONSTRAINT "FK_courier_credentials_channel"
          FOREIGN KEY ("channelId") REFERENCES "channel"("id")
          ON DELETE CASCADE ON UPDATE NO ACTION;
        END IF;
      END $$;
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "courier_booking_attempt" (
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "id" SERIAL NOT NULL,
        "channelId" integer NOT NULL,
        "providerCode" character varying NOT NULL,
        "orderId" integer NOT NULL,
        "attemptToken" character varying NOT NULL,
        "state" character varying NOT NULL,
        "trackingCode" character varying,
        CONSTRAINT "PK_courier_booking_attempt" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_courier_booking_channel_provider_order"
          UNIQUE ("channelId", "providerCode", "orderId")
      )
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'FK_courier_booking_attempt_channel'
        ) THEN
          ALTER TABLE "courier_booking_attempt"
          ADD CONSTRAINT "FK_courier_booking_attempt_channel"
          FOREIGN KEY ("channelId") REFERENCES "channel"("id")
          ON DELETE CASCADE ON UPDATE NO ACTION;
        END IF;
      END $$;
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'FK_courier_booking_attempt_order'
        ) THEN
          ALTER TABLE "courier_booking_attempt"
          ADD CONSTRAINT "FK_courier_booking_attempt_order"
          FOREIGN KEY ("orderId") REFERENCES "order"("id")
          ON DELETE CASCADE ON UPDATE NO ACTION;
        END IF;
      END $$;
    `);

    // Copy existing Pathao connections.
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema()
            AND table_name = 'pathao_channel_credentials'
        ) THEN
          INSERT INTO "courier_credentials" (
            "createdAt", "updatedAt", "channelId", "providerCode",
            "metadata", "encryptedCredentials"
          )
          SELECT
            "createdAt", "updatedAt", "channelId", 'pathao',
            jsonb_build_object('storeId', "storeId"),
            "encryptedCredentials"
          FROM "pathao_channel_credentials"
          ON CONFLICT ("channelId", "providerCode") DO NOTHING;
        END IF;
      END $$;
    `);

    // Copy existing Pathao booking attempts.
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema()
            AND table_name = 'pathao_booking_attempt'
        ) THEN
          INSERT INTO "courier_booking_attempt" (
            "createdAt", "updatedAt", "channelId", "providerCode",
            "orderId", "attemptToken", "state", "trackingCode"
          )
          SELECT
            "createdAt", "updatedAt", "channelId", 'pathao',
            "orderId", "attemptToken", "state", "trackingCode"
          FROM "pathao_booking_attempt"
          ON CONFLICT ("channelId", "providerCode", "orderId") DO NOTHING;
        END IF;
      END $$;
    `);

    await queryRunner.query('DROP TABLE IF EXISTS "pathao_booking_attempt"');
    await queryRunner.query(
      'DROP TABLE IF EXISTS "pathao_channel_credentials"',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const nonPathaoCredentials = await queryRunner.query(`
      SELECT 1
      FROM "courier_credentials"
      WHERE "providerCode" != 'pathao'
      LIMIT 1
    `);
    const nonPathaoAttempts = await queryRunner.query(`
      SELECT 1
      FROM "courier_booking_attempt"
      WHERE "providerCode" != 'pathao'
      LIMIT 1
    `);
    if (nonPathaoCredentials.length > 0 || nonPathaoAttempts.length > 0) {
      throw new Error(
        'Cannot roll back courier provider tables while non-Pathao data exists',
      );
    }

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pathao_channel_credentials" (
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "id" SERIAL NOT NULL,
        "channelId" integer NOT NULL,
        "storeId" character varying NOT NULL,
        "encryptedCredentials" text NOT NULL,
        CONSTRAINT "PK_pathao_channel_credentials" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_pathao_credentials_channel" UNIQUE ("channelId")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "pathao_booking_attempt" (
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "id" SERIAL NOT NULL,
        "channelId" integer NOT NULL,
        "orderId" integer NOT NULL,
        "attemptToken" character varying NOT NULL,
        "state" character varying NOT NULL,
        "trackingCode" character varying,
        CONSTRAINT "PK_pathao_booking_attempt" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_pathao_booking_channel_order" UNIQUE ("channelId", "orderId")
      )
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema()
            AND table_name = 'courier_credentials'
        ) THEN
          INSERT INTO "pathao_channel_credentials" (
            "createdAt", "updatedAt", "channelId", "storeId",
            "encryptedCredentials"
          )
          SELECT
            "createdAt", "updatedAt", "channelId",
            COALESCE("metadata"->>'storeId', ''),
            "encryptedCredentials"
          FROM "courier_credentials"
          WHERE "providerCode" = 'pathao'
          ON CONFLICT ("channelId") DO NOTHING;
        END IF;
      END $$;
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema()
            AND table_name = 'courier_booking_attempt'
        ) THEN
          INSERT INTO "pathao_booking_attempt" (
            "createdAt", "updatedAt", "channelId", "orderId",
            "attemptToken", "state", "trackingCode"
          )
          SELECT
            "createdAt", "updatedAt", "channelId", "orderId",
            "attemptToken", "state", "trackingCode"
          FROM "courier_booking_attempt"
          WHERE "providerCode" = 'pathao'
          ON CONFLICT ("channelId", "orderId") DO NOTHING;
        END IF;
      END $$;
    `);
    await queryRunner.query('DROP TABLE IF EXISTS "courier_booking_attempt"');
    await queryRunner.query('DROP TABLE IF EXISTS "courier_credentials"');
  }
}
