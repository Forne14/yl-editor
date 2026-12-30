import { z } from "zod";
import { type ContentStore, type MaybePromise, type MediaStore, type SchemaRegistry } from "./types.ts";
/**
 * The one-type registry the contract assumes: `note` under the `notes` collection, `{ title: string (min 1),
 * tags: string[] }`, whose `publishSchema` refuses a `wip` tag (path `["tags"]`). Seed the host's schema registry with it (or merge its entry) when running the contract.
 */
export declare const contractRegistry: SchemaRegistry;
/** Builds a store over the same storage as the one under test, with a different registry. */
export type ReopenStore = (registry: SchemaRegistry, hooks: {
    onReadIssue: (key: string, issues: z.core.$ZodIssue[]) => void;
}) => Promise<ContentStore> | ContentStore;
/** Options of `runContentStoreContract`. */
export interface ContentStoreContractOptions {
    /** The registry the store under test was built with. Defaults to `contractRegistry`. */
    registry?: SchemaRegistry;
    /**
     * Reopens the store under test's storage with another registry and an `onReadIssue` hook. Enables the schema
     * evolution tests; without it they are skipped.
     */
    reopen?: ReopenStore;
    /**
     * Marks every revision in the store under test's storage as written under an unknown payload version (`NULL`), as
     * rows from before the store recorded it. Required alongside `reopen`: the unknown-version restore case needs it.
     */
    forgetRevisionVersions?: () => MaybePromise<void>;
}
/**
 * Registers the full ContentStore lifecycle as vitest `describe`/`test` blocks. `makeStore` runs before every test
 * and must return a store over empty storage whose registry carries the contract's `note` type.
 *
 * Call it from a vitest file next to your store. It needs a `note` type in the registry, which `contractRegistry` has.
 *
 * @example
 * ```ts
 * import { contractRegistry, runContentStoreContract } from "@yl/editor/contract";
 *
 * runContentStoreContract(
 *   "postgres",
 *   async () => createPostgresContentStore(await freshTestDatabase(), contractRegistry),
 *   { registry: contractRegistry },
 * );
 * ```
 * @see docs/store.md → Running the contract against your own store
 */
export declare function runContentStoreContract(name: string, makeStore: () => Promise<ContentStore> | ContentStore, options?: ContentStoreContractOptions): void;
/** A file the media store under test takes, for `runMediaStoreContract`. */
export interface MediaContractSample {
    bytes: Uint8Array;
    type: string;
    filename: string;
}
/** Options of `runMediaStoreContract`. `sample` is required, the rest switch on more checks. */
export interface MediaStoreContractOptions {
    /** A file the store accepts and stores, such as a small PNG. */
    sample: MediaContractSample;
    /**
     * The store answers `processing` for the sample, so the contract polls `job` until it settles. Without it the
     * contract expects `ready` straight from `upload`, and the job tests are skipped.
     */
    processesAsync?: boolean;
    /** The largest body the store takes, in bytes, when it enforces a limit of its own. Enables the limit tests. */
    maxBytes?: number;
    /** How many media items the storage holds. Enables the "stores nothing" checks. */
    count?: () => MaybePromise<number>;
    /** Wait between two `job` polls. Default 20 ms. */
    pollIntervalMs?: number;
    /** Most `job` polls before a job counts as stuck. Default 250. */
    maxPolls?: number;
}
/**
 * Registers the `MediaStore` contract as vitest tests. `makeStore` runs before every test and must return a store over
 * empty storage. The contract never reads `variants`.
 *
 * Call it from a vitest file next to your store. `sample` is a small file your store accepts.
 *
 * @example
 * ```ts
 * import { runMediaStoreContract } from "@yl/editor/contract";
 *
 * runMediaStoreContract("s3 media", () => createS3MediaStore(testBucket()), {
 *   sample: { bytes: readFileSync("fixtures/dot.png"), type: "image/png", filename: "dot.png" },
 * });
 * ```
 * @see docs/store.md → Running the media contract
 */
export declare function runMediaStoreContract<V>(name: string, makeStore: () => MaybePromise<MediaStore<V>>, options: MediaStoreContractOptions): void;
//# sourceMappingURL=contract.d.ts.map