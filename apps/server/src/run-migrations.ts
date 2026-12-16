import "dotenv/config";
import { preBootstrapConfig, runMigrations } from "@vendure/core";
import { DataSource, type DataSourceOptions } from "typeorm";
import { config } from "./vendure-config";

const PENDING_MIGRATIONS_EXIT_CODE = 2;
const MAX_SCHEMA_DIFF_LINES = 20;

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

async function openInspectionDataSource(): Promise<{
  dataSource: DataSource;
  schema: string;
}> {
  const runtimeConfig = await preBootstrapConfig(config);
  const baseOptions = runtimeConfig.dbConnectionOptions as DataSourceOptions & {
    schema?: string;
  };
  const schema = baseOptions.schema || "public";
  const dataSource = new DataSource({
    ...baseOptions,
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    logging: false,
  });

  await dataSource.initialize();
  return { dataSource, schema };
}

async function inspectDatabase(): Promise<void> {
  const { dataSource, schema } = await openInspectionDataSource();
  try {
    const databaseRows: Array<{ database: string }> = await dataSource.query(
      "SELECT current_database() AS database",
    );
    console.log(
      `Migration check target: database=${databaseRows[0]?.database}, schema=${schema}`,
    );

    const sourceMigrations = dataSource.migrations.map(
      (migration) => migration.name || migration.constructor.name,
    );

    const tableRows: Array<{ exists: boolean }> = await dataSource.query(
      `SELECT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = $1 AND table_name = 'migrations'
      ) AS exists`,
      [schema],
    );
    const migrationsTableExists = Boolean(tableRows[0]?.exists);

    if (!migrationsTableExists) {
      console.error(
        'Migration preflight failed: the "migrations" history table does not exist. ' +
          "Reconcile migration history manually before deploying or migrating.",
      );
      process.exitCode = 1;
      return;
    }

    const rows: Array<{ name: string }> = await dataSource.query(
      `SELECT name FROM ${quoteIdentifier(schema)}.${quoteIdentifier("migrations")}`,
    );
    const recordedMigrations = rows.map((row) => row.name);

    const pending = sourceMigrations.filter(
      (name) => !recordedMigrations.includes(name),
    );
    const unknown = recordedMigrations.filter(
      (name) => !sourceMigrations.includes(name),
    );

    console.log(
      `Migration check: ${sourceMigrations.length} in source, ${recordedMigrations.length} recorded, ${pending.length} pending.`,
    );

    if (unknown.length > 0) {
      console.error(
        `Migration preflight failed: recorded migrations missing from this release: ${unknown.join(", ")}`,
      );
      process.exitCode = 1;
      return;
    }

    if (pending.length > 0) {
      console.log(`Pending migrations: ${pending.join(", ")}`);
      process.exitCode = PENDING_MIGRATIONS_EXIT_CODE;
      return;
    }

    const schemaLog = await dataSource.driver.createSchemaBuilder().log();
    if (schemaLog.upQueries.length > 0) {
      // TypeORM treats extra constraints/indexes created by custom migration
      // SQL as drop candidates because their names differ from generated
      // names. Those extra constraints/indexes are harmless for runtime
      // (synchronize is off), but any other difference -- especially a
      // CREATE/ADD, DROP TABLE, DROP COLUMN, or DROP TYPE -- means the
      // database schema does not match this release and must be reconciled.
      const queries = schemaLog.upQueries.map((query) => query.query);
      const safeExtraObjectQuery = (query: string) =>
        /^\s*(?:ALTER\s+TABLE\s+[^;]*\bDROP\s+CONSTRAINT\b|DROP\s+INDEX\b)/i.test(
          query,
        ) &&
        !/\b(?:ADD|CREATE|DROP\s+(?:COLUMN|TABLE|TYPE|SCHEMA))\b/i.test(
          query,
        );
      const blockingSchemaQueries = queries.filter(
        (query) => !safeExtraObjectQuery(query),
      );
      const report =
        blockingSchemaQueries.length > 0
          ? console.error.bind(console)
          : console.warn.bind(console);
      report(
        `Schema diagnostic: TypeORM reported ${queries.length} difference(s) ` +
          `(${blockingSchemaQueries.length} potentially missing/changed).`,
      );
      for (const query of queries.slice(0, MAX_SCHEMA_DIFF_LINES)) {
        report(` - ${query}`);
      }
      if (blockingSchemaQueries.length > 0) {
        console.error(
          "Database schema is missing or differs from schema required by the configured entities. Reconcile before deploying.",
        );
        process.exitCode = 1;
        return;
      }
      console.warn(
        "Schema diagnostic only contains extra constraints/indexes that TypeORM would drop; synchronize is disabled and this does not block deployment.",
      );
    }

    if (process.exitCode && process.exitCode !== 0) {
      return;
    }
    console.log(
      "Migration history matches this release; no migrations pending.",
    );
  } finally {
    await dataSource.destroy();
  }
}

async function main(): Promise<void> {
  if (process.argv.slice(2).includes("--check")) {
    await inspectDatabase();
    return;
  }

  const applied = await runMigrations(config);
  if (process.exitCode && process.exitCode !== 0) {
    console.error("Migration command failed; no application services should start.");
    return;
  }

  if (applied.length > 0) {
    console.log(`Applied migrations: ${applied.join(", ")}`);
  } else {
    console.log("No pending migrations.");
  }

  await inspectDatabase();
  if (process.exitCode && process.exitCode !== 0) {
    console.error("Post-migration verification failed.");
  }
}

main().catch((error) => {
  console.error("Migration command failed:", error);
  process.exitCode = 1;
});
