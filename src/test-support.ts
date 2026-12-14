import Database from "better-sqlite3";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { contractRegistry } from "./contract.ts";

const migrationsDirectory = fileURLToPath(new URL("../migrations/", import.meta.url));

/** Every migration in `migrations/`, applied in name order. */
const migrations = readdirSync(migrationsDirectory)
  .filter((fileName) => fileName.endsWith(".sql"))
  .sort()
  .map((fileName) => ({ fileName, sql: readFileSync(`${migrationsDirectory}${fileName}`, "utf8") }));

/** An in-memory database with every migration applied, or only those before `before` (a file name prefix). */
export function makeTestDb(before?: string): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  for (const { fileName, sql } of migrations) {
    if (before !== undefined && fileName >= before) break;
    db.exec(sql);
  }
  return db;
}

/** Applies the one migration whose file name starts with `prefix`. */
export function applyMigration(db: Database.Database, prefix: string): void {
  const migration = migrations.find(({ fileName }) => fileName.startsWith(prefix));
  if (!migration) throw new Error(`no migration ${prefix}`);
  db.exec(migration.sql);
}

/** The contract's one-type registry (`note` under `notes`), kept under its older name for existing tests. */
export const testRegistry = contractRegistry;
