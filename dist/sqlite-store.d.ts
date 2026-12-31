import type Database from "better-sqlite3";
import { z } from "zod";
import { type ContentStore, type SchemaRegistry } from "./types.ts";
/** Options of `createSqliteContentStore`. */
export interface SqliteContentStoreOptions {
    /** The store's clock: timestamps, and the default cutoff of `publishDue`. Defaults to `() => new Date()`. */
    clock?: () => Date;
    /**
     * Called when a public read (`draft: false`) finds a payload that fails the current schema. The stored payload is
     * served anyway. Defaults to a `console.warn` once per key per process.
     */
    onReadIssue?: (key: string, issues: z.core.$ZodIssue[]) => void;
}
/**
 * The shipped ContentStore on better-sqlite3. The interface is async; the SQLite calls stay synchronous underneath
 * and each method simply resolves. Every mutation reads, checks and writes inside one transaction, begun `IMMEDIATE`.
 *
 * You need to apply the SQL files in `migrations/` yourself and set `foreign_keys = ON` first. The package never runs
 * migrations.
 *
 * @example
 * ```ts
 * import Database from "better-sqlite3";
 * import { createSqliteContentStore } from "@yl/editor/sqlite";
 *
 * const db = new Database("content.db");
 * db.pragma("foreign_keys = ON");
 * // ...apply each file in migrations/ with db.exec(), in name order
 * export const store = createSqliteContentStore(db, registry);
 * ```
 * @see docs/adopting.md → The shipped SQLite store
 */
export declare function createSqliteContentStore(db: Database.Database, registry: SchemaRegistry, options?: SqliteContentStoreOptions, ...extra: never[]): ContentStore;
//# sourceMappingURL=sqlite-store.d.ts.map