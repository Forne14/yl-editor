// Proves the contract's publish-rule cases catch a store that skips the check: the store here is the shipped SQLite
// store over a registry without `publishSchema`, so it never refuses. Run only by `publish-rule-contract.test.ts`,
// which spawns vitest with the switch below set; a normal run skips it.
import { describe } from "vitest";
import { contractRegistry, runContentStoreContract } from "./contract.ts";
import { createSqliteContentStore } from "./sqlite-store.ts";
import { makeTestDb } from "./test-support.ts";
import type { RegistryEntry, SchemaRegistry } from "./types.ts";

const { publishSchema: _rule, ...unruled } = contractRegistry.entry("note") as RegistryEntry;
void _rule;
const skipping: SchemaRegistry = {
  entry: (type) => (type === "note" ? unruled : undefined),
  byCollection: (collection) => (collection === "notes" ? unruled : undefined),
};
/** The same registry with every rule dropped, so a reopened store skips the check as well. */
const withoutRules = (registry: SchemaRegistry): SchemaRegistry => {
  const strip = (entry: RegistryEntry | undefined) => {
    if (!entry) return undefined;
    const { publishSchema: _ignored, ...rest } = entry;
    void _ignored;
    return rest;
  };
  return { entry: (type) => strip(registry.entry(type)), byCollection: (name) => strip(registry.byCollection(name)) };
};

describe.runIf(process.env["YL_SKIP_RULE_CHECK"] === "1")("a store that skips publishSchema", () => {
  let db = makeTestDb();
  runContentStoreContract("skipping sqlite", () => createSqliteContentStore((db = makeTestDb()), skipping), {
    registry: contractRegistry,
    reopen: (registry, hooks) => createSqliteContentStore(db, withoutRules(registry), hooks),
    forgetRevisionVersions: () => {
      db.prepare("UPDATE revisions SET payload_version = NULL").run();
    },
  });
});
