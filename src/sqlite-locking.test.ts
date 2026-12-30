import Database from "better-sqlite3";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { contractRegistry } from "./contract.ts";
import { createSqliteContentStore } from "./sqlite-store.ts";
import { makeTestDb } from "./test-support.ts";
import { ConflictError, type ContentStore } from "./types.ts";

// The store reads the clock between its read and its write, so a clock that writes through a second connection lands
// exactly there, with no timing involved. The second connection never waits: a refusal is immediate.
let interleave: (() => void) | undefined;
const clock = () => {
  const run = interleave;
  interleave = undefined;
  run?.();
  return new Date();
};

let directory: string;
let db: Database.Database;
let other: Database.Database;
let store: ContentStore;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "yl-editor-locking-"));
  const file = join(directory, "content.db");
  writeFileSync(file, makeTestDb().serialize());
  db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE other_writes (id INTEGER PRIMARY KEY)");
  other = new Database(file, { timeout: 0 });
  store = createSqliteContentStore(db, contractRegistry, { clock });
  interleave = undefined;
});

afterEach(() => {
  other.close();
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

const otherWrite = () => other.prepare("INSERT INTO other_writes DEFAULT VALUES").run();

/** Has the second connection write at the store's next clock reading; returns what became of that write. */
function writeMidway(): { outcome?: string } {
  const result: { outcome?: string } = {};
  interleave = () => {
    try {
      otherWrite();
      result.outcome = "committed";
    } catch (error) {
      result.outcome = (error as { code: string }).code;
    }
  };
  return result;
}

describe("a store write takes the write lock before it reads (#109)", () => {
  test("a draft write", async () => {
    await store.create("note", "first", { title: "A", tags: [] });
    const midway = writeMidway();
    const written = await store.writeField("notes/first", "title", "B");
    expect(written.payload).toEqual({ title: "B", tags: [] });
    expect(midway.outcome).toBe("SQLITE_BUSY");
    expect(otherWrite).not.toThrow();
  });

  test("create", async () => {
    const midway = writeMidway();
    const created = await store.create("note", "first", { title: "A", tags: [] });
    expect(created.version).toBe(1);
    expect(midway.outcome).toBe("SQLITE_BUSY");
    expect(otherWrite).not.toThrow();
  });

  test("a due publish", async () => {
    await store.create("note", "first", { title: "A", tags: [] });
    await store.publish("notes/first", { at: "2026-10-14T12:00:00.000Z" });
    const midway = writeMidway();
    const failures: unknown[] = [];
    const published = await store.publishDue("2026-10-14T12:00:00.000Z", {
      onFailure: (_key, error) => failures.push(error),
    });
    expect(failures).toEqual([]);
    expect(published.map((document) => document.key)).toEqual(["notes/first"]);
    expect(midway.outcome).toBe("SQLITE_BUSY");
    expect(otherWrite).not.toThrow();
  });
});

describe("a store call inside the host's own transaction (#109)", () => {
  test("commits with an immediate outer transaction, which keeps other writers out", async () => {
    await store.create("note", "first", { title: "A", tags: [] });
    const midway = writeMidway();
    let pending: Promise<unknown> | undefined;
    db.transaction(() => {
      pending = store.writeField("notes/first", "title", "B");
    }).immediate();
    await pending;
    expect(midway.outcome).toBe("SQLITE_BUSY");
    expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "B", tags: [] });
  });

  test("is undone when the host's transaction rolls back", async () => {
    await store.create("note", "first", { title: "A", tags: [] });
    let pending: Promise<unknown> | undefined;
    const outer = db.transaction(() => {
      pending = store.writeField("notes/first", "title", "B");
      throw new Error("host gives up");
    });
    expect(() => outer.immediate()).toThrow("host gives up");
    await pending;
    expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "A", tags: [] });
  });

  test("keeps the host's own writes when the store refuses the call", async () => {
    await store.create("note", "first", { title: "A", tags: [] });
    let pending: Promise<unknown> | undefined;
    db.transaction(() => {
      db.prepare("INSERT INTO other_writes DEFAULT VALUES").run();
      pending = store.writeField("notes/first", "title", "B", { expectedVersion: 99 });
    }).immediate();
    await expect(pending).rejects.toBeInstanceOf(ConflictError);
    expect(db.prepare("SELECT count(*) AS n FROM other_writes").get()).toEqual({ n: 1 });
    expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "A", tags: [] });
  });
});
