// List keys are the content's (ruling on #28, 2026-11-18): the schema requires a `_key` on every item, and existing
// content gets its keys once, from `addListKeys` in the registry entry's `migrate`. The chrome never invents a key for
// a stored item. See docs/chrome.md → Lists and docs/paths.md.
import { z } from "zod";
import { isKeyId as isKey, parsePath } from "./path.js";
/**
 * A document slug: lower-case letters and digits, in words joined by single hyphens. Internal (not exported from the
 * package): the SQLite store refuses any other slug, and the `create` route checks it before asking for a verdict.
 */
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** What the store says when an item has no usable `_key`. */
export const MISSING_KEY_MESSAGE = "Each item needs a _key: a short id of letters, digits, _ or -. Give new items one, and key existing content with addListKeys in the schema's migrate.";
/**
 * An array of `item`s that each carry a `_key`, unique within the array. An item without one, or with one the paths
 * can't carry, fails validation with {@link MISSING_KEY_MESSAGE}, so the store refuses it: a write never creates an
 * unkeyed item, and a draft read of unkeyed content fails until the entry's `migrate` keys it (see `addListKeys`).
 */
export function keyedItems(item) {
    return z
        .array(item.extend({ _key: z.custom(isKey, { error: MISSING_KEY_MESSAGE }) }))
        .superRefine((items, ctx) => {
        const seen = new Set();
        items.forEach((item, index) => {
            // zod's generics lose `_key` here; the schema above guarantees it.
            const entry = item;
            if (!seen.has(entry._key)) {
                seen.add(entry._key);
                return;
            }
            ctx.addIssue({
                code: "custom",
                path: [index, "_key"],
                message: `Each item's _key must be unique in its list: ${entry._key} is used twice.`,
            });
        });
    });
}
/**
 * An array of unique, non-empty strings (`uniqueItems(z.string())`), for a value list (`keyBy: "value"`, docs/chrome.md
 * → Lists → Value lists). A value used twice, or an empty one, fails validation with a message naming it, so the store
 * refuses it, and a draft read of stored duplicates fails until the entry's `migrate` removes them. Optional: the
 * chrome works without it (duplicates resolve to the first match).
 */
export function uniqueItems(item) {
    return z.array(item).superRefine((values, ctx) => {
        const seen = new Set();
        values.forEach((value, index) => {
            if (value === "") {
                ctx.addIssue({ code: "custom", path: [index], message: "Each value must be a non-empty string." });
            }
            else if (seen.has(value)) {
                ctx.addIssue({
                    code: "custom",
                    path: [index],
                    message: `Each value must be unique in its list: ${value} is used twice.`,
                });
            }
            seen.add(value);
        });
    });
}
/**
 * Gives every item of the arrays at `paths` a `_key` where it has none, for a registry entry's `migrate`: bump the
 * entry's `version` and return `addListKeys(payload, [...])` for older versions. It is pure, as `migrate` must be:
 * the keys come from the item's place (`k0`, `k1`, …, skipping any already used), so every read before the first save
 * sees the same keys, and that save stores them. Items that already have a key, and items that aren't objects, are left
 * as they are. Paths are plain dotted paths to one array (`artists`, `sections.menu`): a list
 * inside each item of another gets no list chrome (ruled on #28), so it needs no keys of its own.
 */
export function addListKeys(payload, paths) {
    let result = payload;
    for (const path of paths) {
        const segments = parsePath(path);
        if (segments.some((segment) => typeof segment === "object")) {
            throw new Error(`addListKeys: ${path} must be a plain dotted path`);
        }
        result = keyAt(result, segments);
    }
    return result;
}
function keyAt(node, segments) {
    if (node === null || typeof node !== "object")
        return node;
    const [head, ...rest] = segments;
    if (head === undefined)
        return keyItems(node);
    const container = node;
    if (!Object.hasOwn(container, head))
        return node;
    const child = keyAt(container[head], rest);
    if (child === container[head])
        return node;
    return Array.isArray(node)
        ? node.map((entry, index) => (index === head ? child : entry))
        : { ...node, [head]: child };
}
function keyItems(list) {
    if (!Array.isArray(list))
        return list;
    const isItem = (entry) => entry !== null && typeof entry === "object" && !Array.isArray(entry);
    // The first item with a usable key keeps it; a later one with the same key gets a new one, as an unkeyed item does.
    // By place, not by object: the same object twice in the array is two items.
    const keep = new Set();
    const used = new Set();
    list.forEach((entry, index) => {
        if (!isItem(entry) || !isKey(entry["_key"]) || used.has(entry["_key"]))
            return;
        used.add(entry["_key"]);
        keep.add(index);
    });
    if (list.every((entry, index) => !isItem(entry) || keep.has(index)))
        return list;
    let next = 0;
    return list.map((entry, index) => {
        if (!isItem(entry) || keep.has(index))
            return entry;
        while (used.has(`k${next}`))
            next += 1;
        const key = `k${next}`;
        used.add(key);
        next += 1;
        return { ...entry, _key: key };
    });
}
//# sourceMappingURL=keys.js.map