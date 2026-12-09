import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { logger } from "../logger.js";
import { pool } from "./pool.js";

const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../migrations",
);

const ADVISORY_LOCK_ID = 727_001;

const FILE_PATTERN = /^\d{3,}_[a-z0-9_]+\.sql$/;

const listMigrationFiles = async (): Promise<string[]> => {
  const entries = await readdir(MIGRATIONS_DIR);

  const files = entries.filter((name) => name.endsWith(".sql")).sort();
  if (files.length === 0) {
    throw new Error(`no migration files found in ${MIGRATIONS_DIR}`);
  }

  for (const file of files) {
    if (!FILE_PATTERN.test(file)) {
      throw new Error(
        `bad migration file name: ${file} (expected 001_name.sql`,
      );
    }
  }

  return files;
};

const runMigrations = async (): Promise<void> => {
  const files = await listMigrationFiles();
  const client = await pool.connect();

  try {
    await client.query("SELECT pg_advisory_lock($1)", [ADVISORY_LOCK_ID]);

    await client.query(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version text PRIMARY KEY,
            applied_at timestamptz NOT NULL DEFAULT now()
        )
    `);

    const { rows } = await client.query<{ version: string }>(
      "SELECT version  FROM schema_migrations",
    );

    const applied = new Set(rows.map((row) => row.version));

    for (const file of files) {
      if (applied.has(file)) continue;

      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf-8");

      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (version) VALUES ($1)",
          [file],
        );
        await client.query("COMMIT");
        logger.info("migrations applied", { file });
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    logger.info("migrations is up to date");
  } finally {
    await client
      .query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK_ID])
      .catch(() => undefined);
    client.release();
  }
};

try {
  await runMigrations();
} catch (err) {
  logger.error("migration failed", { err });
  process.exitCode = 1;
} finally {
  await pool.end();
}
