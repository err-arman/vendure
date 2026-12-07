import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPathaoChannelCredentials1780000000000 implements MigrationInterface {
  name = 'AddPathaoChannelCredentials1780000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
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
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'FK_pathao_credentials_channel'
        ) THEN
          ALTER TABLE "pathao_channel_credentials"
          ADD CONSTRAINT "FK_pathao_credentials_channel"
          FOREIGN KEY ("channelId") REFERENCES "channel"("id")
          ON DELETE CASCADE ON UPDATE NO ACTION;
        END IF;
      END $$;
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
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'FK_pathao_booking_attempt_channel'
        ) THEN
          ALTER TABLE "pathao_booking_attempt"
          ADD CONSTRAINT "FK_pathao_booking_attempt_channel"
          FOREIGN KEY ("channelId") REFERENCES "channel"("id")
          ON DELETE CASCADE ON UPDATE NO ACTION;
        END IF;
      END $$;
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'FK_pathao_booking_attempt_order'
        ) THEN
          ALTER TABLE "pathao_booking_attempt"
          ADD CONSTRAINT "FK_pathao_booking_attempt_order"
          FOREIGN KEY ("orderId") REFERENCES "order"("id")
          ON DELETE CASCADE ON UPDATE NO ACTION;
        END IF;
      END $$;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS "pathao_booking_attempt"');
    await queryRunner.query('DROP TABLE IF EXISTS "pathao_channel_credentials"');
  }
}
