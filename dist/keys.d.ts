import { z } from "zod";
/**
 * A document slug: lower-case letters and digits, in words joined by single hyphens. Internal (not exported from the
 * package): the SQLite store refuses any other slug, and the `create` route checks it before asking for a verdict.
 */
export declare const SLUG: RegExp;
/** What the store says when an item has no usable `_key`. */
export declare const MISSING_KEY_MESSAGE = "Each item needs a _key: a short id of letters, digits, _ or -. Give new items one, and key existing content with addListKeys in the schema's migrate.";
/**
 * An array of `item`s that each carry a `_key`, unique within the array. An item without one, or with one the paths
 * can't carry, fails validation with {@link MISSING_KEY_MESSAGE}, so the store refuses it: a write never creates an
 * unkeyed item, and a draft read of unkeyed content fails until the entry's `migrate` keys it (see `addListKeys`).
 */
export declare function keyedItems<Shape extends z.ZodRawShape>(item: z.ZodObject<Shape>): z.ZodArray<z.ZodObject<(keyof Shape & "_key" extends never ? Shape & {
    _key: z.ZodCustom<string, string>;
} : { [K in keyof Shape as K extends "_key" ? never : K]: Shape[K]; } & {
    _key: z.ZodCustom<string, string>;
}) extends infer T ? { [k in keyof T]: T[k]; } : never, z.core.$strip>>;
/**
 * An array of unique, non-empty strings (`uniqueItems(z.string())`), for a value list (`keyBy: "value"`, docs/chrome.md
 * → Lists → Value lists). A value used twice, or an empty one, fails validation with a message naming it, so the store
 * refuses it, and a draft read of stored duplicates fails until the entry's `migrate` removes them. Optional: the
 * chrome works without it (duplicates resolve to the first match).
 */
export declare function uniqueItems<Item extends z.ZodType<string>>(item: Item): z.ZodArray<Item>;
/**
 * Gives every item of the arrays at `paths` a `_key` where it has none, for a registry entry's `migrate`: bump the
 * entry's `version` and return `addListKeys(payload, [...])` for older versions. It is pure, as `migrate` must be:
 * the keys come from the item's place (`k0`, `k1`, …, skipping any already used), so every read before the first save
 * sees the same keys, and that save stores them. Items that already have a key, and items that aren't objects, are left
 * as they are. Paths are plain dotted paths to one array (`artists`, `sections.menu`): a list
 * inside each item of another gets no list chrome (ruled on #28), so it needs no keys of its own.
 */
export declare function addListKeys(payload: unknown, paths: readonly string[]): unknown;
//# sourceMappingURL=keys.d.ts.map