import { beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { ConflictError, ContentValidationError, DocumentNotFoundError, DocumentStateError, PathError, PublishRuleError, MediaRefusal, SlugError, } from "./types.js";
const noteEntry = {
    type: "note",
    collection: "notes",
    schema: z.strictObject({ title: z.string().min(1), tags: z.array(z.string()) }),
    publishSchema: z.any().superRefine((payload, context) => {
        if (payload.tags instanceof Array && payload.tags.includes("wip"))
            context.addIssue({ code: "custom", path: ["tags"], message: "Remove the wip tag before publishing" });
    }),
};
/**
 * The one-type registry the contract assumes: `note` under the `notes` collection, `{ title: string (min 1),
 * tags: string[] }`, whose `publishSchema` refuses a `wip` tag (path `["tags"]`). Seed the host's schema registry with it (or merge its entry) when running the contract.
 */
export const contractRegistry = {
    entry: (type) => (type === noteEntry.type ? noteEntry : undefined),
    byCollection: (collection) => (collection === noteEntry.collection ? noteEntry : undefined),
};
// The `publish rule` cases run on every store; the ones that need a rule failing at fire time or on a live document
// also need `reopen`, because only a registry change can make a scheduled or live payload fail it.
const registryOf = (entry) => ({
    entry: (type) => (type === entry.type ? entry : undefined),
    byCollection: (collection) => (collection === entry.collection ? entry : undefined),
});
/** `note` at version 2: requires a `subtitle`, which `migrate` adds to version 1 payloads. */
const noteV2 = {
    ...noteEntry,
    version: 2,
    schema: z.strictObject({ title: z.string().min(1), tags: z.array(z.string()), subtitle: z.string() }),
    migrate: (from, payload) => (from < 2 ? { ...payload, subtitle: "" } : payload),
};
/** `note` still at version 1 but with a tighter schema: stored version 1 payloads fail it. */
const noteTightened = {
    ...noteEntry,
    schema: z.strictObject({ title: z.string().min(1), tags: z.array(z.string()).min(1) }),
};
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
export function runContentStoreContract(name, makeStore, options = {}) {
    const registry = options.registry ?? contractRegistry;
    describe(`ContentStore contract: ${name}`, () => {
        let store;
        beforeEach(async () => {
            store = await makeStore();
        });
        const createPublished = async (slug = "first", payload = { title: "A", tags: [] }) => {
            await store.create("note", slug, payload);
            return store.publish(`notes/${slug}`);
        };
        test("the registry carries the contract's note type", () => {
            expect(registry.entry("note")?.collection).toBe("notes");
            expect(registry.byCollection("notes")?.type).toBe("note");
        });
        describe("create and get", () => {
            test("create stores a draft keyed by collection/slug", async () => {
                const doc = await store.create("note", "first", { title: "A", tags: [] });
                expect(doc.key).toBe("notes/first");
                expect(doc.slug).toBe("first");
                expect(doc.type).toBe("note");
                expect(doc.isDraft).toBe(true);
                expect(doc.publishedAt).toBeNull();
                expect(doc.retiredAt).toBeNull();
                expect(doc.previousSlugs).toEqual([]);
            });
            test("a draft-only document is invisible to published reads", async () => {
                await store.create("note", "first", { title: "A", tags: [] });
                expect(await store.get("notes/first")).toBeNull();
                expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "A", tags: [] });
            });
            test("get of an unknown key is null", async () => {
                expect(await store.get("notes/none")).toBeNull();
                expect(await store.get("notes/none", { draft: true, includeRetired: true })).toBeNull();
            });
            test("create validates the payload", async () => {
                await expect(store.create("note", "bad", { title: "", tags: [] })).rejects.toThrow(ContentValidationError);
                expect(await store.get("notes/bad", { draft: true })).toBeNull();
            });
            test("create refuses an unknown type", async () => {
                await expect(store.create("poster", "x", {})).rejects.toThrow(/Unknown document type/);
            });
            test("create refuses a bad slug with SlugError", async () => {
                await expect(store.create("note", "Bad Slug", { title: "A", tags: [] })).rejects.toThrow(SlugError);
                await expect(store.create("note", "double--hyphen", { title: "A", tags: [] })).rejects.toThrow(/slug/);
                await expect(store.create("note", "", { title: "A", tags: [] })).rejects.toThrow(SlugError);
            });
            test("create refuses a duplicate key", async () => {
                await store.create("note", "first", { title: "A", tags: [] });
                await expect(store.create("note", "first", { title: "B", tags: [] })).rejects.toThrow(DocumentStateError);
                expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "A", tags: [] });
            });
        });
        describe("writeField", () => {
            beforeEach(async () => {
                await createPublished("first", { title: "A", tags: ["x"] });
            });
            test("writes into a new draft and leaves published untouched", async () => {
                const doc = await store.writeField("notes/first", "title", "B");
                expect(doc.isDraft).toBe(true);
                expect(doc.draftUpdatedAt).not.toBeNull();
                expect((await store.get("notes/first"))?.payload).toEqual({ title: "A", tags: ["x"] });
                expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "B", tags: ["x"] });
            });
            test("writes into a list item by index", async () => {
                const doc = await store.writeField("notes/first", "tags.0", "y");
                expect(doc.payload).toEqual({ title: "A", tags: ["y"] });
            });
            test("an invalid value is refused and the stored draft is unchanged", async () => {
                await store.writeField("notes/first", "title", "B");
                await expect(store.writeField("notes/first", "title", "")).rejects.toThrow(ContentValidationError);
                expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "B", tags: ["x"] });
            });
            test("a path that does not exist is refused and nothing is written", async () => {
                await expect(store.writeField("notes/first", "tags.4", "y")).rejects.toThrow(PathError);
                expect((await store.get("notes/first", { draft: true }))?.isDraft).toBe(false);
            });
            test("a missing parent is refused and the draft is unchanged", async () => {
                await store.writeField("notes/first", "title", "B");
                await expect(store.writeField("notes/first", "meta.title", "y")).rejects.toThrow(PathError);
                await expect(store.writeField("notes/first", "tags.9", "y")).rejects.toThrow(PathError);
                expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "B", tags: ["x"] });
            });
            test("a forbidden path segment is refused", async () => {
                await expect(store.writeField("notes/first", "__proto__.polluted", "y")).rejects.toThrow(PathError);
                await expect(store.writeField("notes/first", "constructor", "y")).rejects.toThrow(PathError);
            });
            test("unknown document", async () => {
                await expect(store.writeField("notes/none", "title", "B")).rejects.toThrow(DocumentNotFoundError);
            });
        });
        describe("writeFields (#87)", () => {
            const future = "2999-01-01T00:00:00.000Z";
            const noop = () => undefined;
            const draftView = (key = "notes/first") => store.get(key, { draft: true, includeRetired: true });
            const fields = (key, entries, context) => store.writeFields(key, entries, context);
            /** Everything a refused call must leave as it found it. */
            const snapshot = async (key = "notes/first") => ({
                live: await store.get(key, { includeRetired: true }),
                draft: await draftView(key),
                revisions: await store.revisions(key),
            });
            const refused = async (error, run) => {
                const before = await snapshot();
                await expect(run()).rejects.toThrow(error);
                expect(await snapshot()).toEqual(before);
            };
            /** A store over the same storage that must still offer `writeFields`: lacking it while the base has it fails. */
            const reopened = async (entry) => {
                const next = await options.reopen(registryOf(entry), { onReadIssue: noop });
                expect(typeof next.writeFields).toBe("function");
                return next;
            };
            const nextFields = (next, key, entries, context) => next.writeFields(key, entries, context);
            beforeEach(async (context) => {
                if (typeof store.writeFields !== "function")
                    context.skip("store has no writeFields (required in 3.0)");
                await createPublished("first", { title: "A", tags: ["x", "y"] });
            });
            test("writes every entry into a draft started from the published payload, and returns the draft view", async () => {
                const doc = await fields("notes/first", [
                    { path: "title", value: "B" },
                    { path: "tags.1", value: "z" },
                ]);
                expect(doc).toMatchObject({ isDraft: true, payload: { title: "B", tags: ["x", "z"] } });
                expect(doc).toEqual(await draftView());
                expect((await store.get("notes/first"))?.payload).toEqual({ title: "A", tags: ["x", "y"] });
            });
            test("N entries bump the version once and set draftUpdatedAt", async () => {
                const before = await draftView();
                const doc = await fields("notes/first", [
                    { path: "title", value: "B" },
                    { path: "tags.0", value: "q" },
                    { path: "tags.1", value: "r" },
                ]);
                expect(doc.version).toBe((before?.version ?? 0) + 1);
                expect(doc.draftUpdatedAt).not.toBeNull();
            });
            test("a matching expectedVersion succeeds", async () => {
                const before = await draftView();
                const doc = await fields("notes/first", [{ path: "title", value: "B" }], { expectedVersion: before?.version });
                expect(doc.payload).toMatchObject({ title: "B" });
            });
            test("writes no revision", async () => {
                const before = await store.revisions("notes/first");
                await fields("notes/first", [{ path: "title", value: "B" }], { actor: "grace" });
                expect(await store.revisions("notes/first")).toEqual(before);
            });
            test("clears a schedule", async () => {
                await store.writeField("notes/first", "title", "B");
                expect((await store.publish("notes/first", { at: future })).scheduledAt).not.toBeNull();
                const doc = await fields("notes/first", [{ path: "title", value: "C" }]);
                expect(doc.scheduledAt).toBeNull();
                expect((await draftView())?.scheduledAt).toBeNull();
            });
            test("an entry equal to the current value still counts: the version bumps", async () => {
                const before = await draftView();
                const doc = await fields("notes/first", [{ path: "title", value: "A" }]);
                expect(doc.version).toBe((before?.version ?? 0) + 1);
                expect(doc.payload).toEqual({ title: "A", tags: ["x", "y"] });
            });
            test("siblings succeed", async () => {
                const doc = await fields("notes/first", [
                    { path: "tags.0", value: "p" },
                    { path: "tags.1", value: "q" },
                ]);
                expect(doc.payload).toEqual({ title: "A", tags: ["p", "q"] });
            });
            describe("all or nothing", () => {
                test("a PathError in the last entry writes nothing", async () => {
                    await refused(PathError, () => fields("notes/first", [
                        { path: "title", value: "B" },
                        { path: "tags.9", value: "z" },
                    ]));
                });
                test("a ContentValidationError writes nothing", async () => {
                    await refused(ContentValidationError, () => fields("notes/first", [
                        { path: "tags.0", value: "ok" },
                        { path: "title", value: "" },
                    ]));
                });
                test("a stale expectedVersion writes nothing", async () => {
                    const before = await draftView();
                    await refused(ConflictError, () => fields("notes/first", [{ path: "title", value: "B" }], { expectedVersion: (before?.version ?? 0) + 5 }));
                });
            });
            describe("refusals", () => {
                test.each([
                    ["an empty list", []],
                    [
                        "a duplicate",
                        [
                            { path: "title", value: "a" },
                            { path: "title", value: "b" },
                        ],
                    ],
                    [
                        "nested paths, parent first",
                        [
                            { path: "tags", value: ["a"] },
                            { path: "tags.0", value: "b" },
                        ],
                    ],
                    [
                        "nested paths, child first",
                        [
                            { path: "tags.0", value: "b" },
                            { path: "tags", value: ["a"] },
                        ],
                    ],
                    [
                        "an index and a key at the same depth",
                        [
                            { path: "tags.0", value: "a" },
                            { path: "tags[_key=a]", value: "b" },
                        ],
                    ],
                    [
                        "a forbidden path in a non-first entry",
                        [
                            { path: "title", value: "B" },
                            { path: "__proto__.x", value: 1 },
                        ],
                    ],
                    [
                        "a malformed path in a non-first entry",
                        [
                            { path: "title", value: "B" },
                            { path: "tags..0", value: "x" },
                        ],
                    ],
                    ["a value of undefined", [{ path: "title", value: undefined }]],
                    ["a missing value", [{ path: "title" }]],
                ])("%s is a PathError and writes nothing", async (_name, entries) => {
                    await refused(PathError, () => fields("notes/first", entries));
                });
                test("an unknown key is DocumentNotFoundError", async () => {
                    await expect(fields("notes/none", [{ path: "title", value: "B" }])).rejects.toThrow(DocumentNotFoundError);
                });
                test("DocumentNotFoundError wins over a bad list, and a stale version wins over a bad path (S7)", async () => {
                    await expect(fields("notes/none", [])).rejects.toThrow(DocumentNotFoundError);
                    const before = await draftView();
                    await expect(fields("notes/first", [{ path: "tags.9", value: "x" }], { expectedVersion: (before?.version ?? 0) + 3 })).rejects.toThrow(ConflictError);
                });
                test("a PathError wins over a ContentValidationError (S7)", async () => {
                    await expect(fields("notes/first", [
                        { path: "title", value: "" },
                        { path: "tags.9", value: "x" },
                    ])).rejects.toThrow(PathError);
                });
            });
            describe("which documents it writes", () => {
                test("a never-published draft", async () => {
                    await store.create("note", "draft-only", { title: "D", tags: [] });
                    const doc = await fields("notes/draft-only", [{ path: "title", value: "E" }]);
                    expect(doc.payload).toEqual({ title: "E", tags: [] });
                });
                test("a retired document", async () => {
                    await store.retire("notes/first");
                    const doc = await fields("notes/first", [{ path: "title", value: "R" }]);
                    expect(doc).toMatchObject({ isDraft: true, payload: { title: "R" } });
                });
            });
            describe.skipIf(!options.reopen)("with a registry change", () => {
                const itemsEntry = {
                    ...noteEntry,
                    schema: z.strictObject({
                        title: z.string().min(1),
                        items: z.array(z.strictObject({ _key: z.string(), title: z.string() })),
                    }),
                };
                const one = { _key: "a", title: "One" };
                const two = { _key: "b", title: "Two" };
                test("validated once as a whole: a pair of entries passes where each alone fails a cross-field rule", async () => {
                    const matching = {
                        ...noteEntry,
                        schema: z
                            .strictObject({ title: z.string().min(1), tags: z.array(z.string()) })
                            .refine((payload) => payload.tags.length === 0 || payload.tags[0] === payload.title, "tag must match"),
                    };
                    await store.create("note", "pair", { title: "A", tags: ["A"] });
                    const next = await reopened(matching);
                    const before = await next.get("notes/pair", { draft: true });
                    await expect(next.writeField("notes/pair", "title", "B")).rejects.toThrow(ContentValidationError);
                    await expect(next.writeField("notes/pair", "tags.0", "B")).rejects.toThrow(ContentValidationError);
                    const doc = await nextFields(next, "notes/pair", [
                        { path: "title", value: "B" },
                        { path: "tags.0", value: "B" },
                    ]);
                    expect(doc.payload).toEqual({ title: "B", tags: ["B"] });
                    expect(before?.payload).toEqual({ title: "A", tags: ["A"] });
                });
                test("a draft invalid in two places is repaired by one call and refused when only one place is sent (S4)", async () => {
                    const strictTags = {
                        ...noteEntry,
                        schema: z.strictObject({ title: z.string().min(1), tags: z.array(z.string().min(1)) }),
                    };
                    await store.create("note", "broken", { title: "A", tags: ["", "ok", ""] });
                    const next = await reopened(strictTags);
                    const before = await next.get("notes/broken", { draft: true, unvalidated: true });
                    await expect(nextFields(next, "notes/broken", [{ path: "tags.0", value: "fixed" }])).rejects.toThrow(ContentValidationError);
                    expect(await next.get("notes/broken", { draft: true, unvalidated: true })).toEqual(before);
                    const doc = await nextFields(next, "notes/broken", [
                        { path: "tags.0", value: "one" },
                        { path: "tags.2", value: "three" },
                    ]);
                    expect(doc.payload).toEqual({ title: "A", tags: ["one", "ok", "three"] });
                });
                test("a keyed path writes the item it names", async () => {
                    const items = await reopened(itemsEntry);
                    await items.create("note", "keyed", { title: "T", items: [one, two] });
                    const doc = await nextFields(items, "notes/keyed", [{ path: "items[_key=b].title", value: "Zwei" }]);
                    expect(doc.payload).toEqual({ title: "T", items: [one, { ...two, title: "Zwei" }] });
                });
                test("an entry rewriting a _key that another entry's path relies on gives the same result in both orders (Q2)", async () => {
                    const entries = [
                        { path: "items[_key=a]._key", value: "z" },
                        { path: "items[_key=a].title", value: "Uno" },
                    ];
                    const expected = { title: "T", items: [{ _key: "z", title: "Uno" }, two] };
                    const items = await reopened(itemsEntry);
                    await items.create("note", "forward", { title: "T", items: [one, two] });
                    await items.create("note", "backward", { title: "T", items: [one, two] });
                    expect((await nextFields(items, "notes/forward", entries)).payload).toEqual(expected);
                    expect((await nextFields(items, "notes/backward", [...entries].reverse())).payload).toEqual(expected);
                });
                test("a stale payload is migrated and persisted by the write", async () => {
                    const next = await reopened(noteV2);
                    const doc = await nextFields(next, "notes/first", [{ path: "title", value: "B" }]);
                    expect(doc.payload).toEqual({ title: "B", tags: ["x", "y"], subtitle: "" });
                    expect((await next.get("notes/first"))?.payload).toEqual({ title: "A", tags: ["x", "y"], subtitle: "" });
                });
                test("a migrate that throws on the base passes its error on and writes nothing", async () => {
                    const throwing = {
                        ...noteEntry,
                        version: 2,
                        migrate: () => {
                            throw new Error("migrate blew up");
                        },
                    };
                    const next = await reopened(throwing);
                    const before = await next.get("notes/first", { draft: true, unvalidated: true });
                    await expect(nextFields(next, "notes/first", [{ path: "title", value: "B" }])).rejects.toThrow("migrate blew up");
                    expect(await next.get("notes/first", { draft: true, unvalidated: true })).toEqual(before);
                });
                test("an unmigratable published column leaves a valid draft writable, the column as stored (S8)", async () => {
                    await store.writeField("notes/first", "title", "Draft");
                    const refusingLive = {
                        ...noteEntry,
                        version: 2,
                        migrate: (_from, payload) => {
                            if (payload.title === "A")
                                throw new Error("migrate blew up");
                            return payload;
                        },
                    };
                    const next = await reopened(refusingLive);
                    const doc = await nextFields(next, "notes/first", [{ path: "title", value: "Field" }]);
                    expect(doc.payload).toMatchObject({ title: "Field" });
                    expect((await next.get("notes/first"))?.payload).toEqual({ title: "A", tags: ["x", "y"] });
                });
            });
        });
        describe("arrayOp", () => {
            beforeEach(async () => {
                await store.create("note", "first", { title: "A", tags: ["x", "y"] });
            });
            test("inserts into a list", async () => {
                const doc = await store.arrayOp("notes/first", "tags", { kind: "insert", index: 0, value: "t" });
                expect(doc.payload).toEqual({ title: "A", tags: ["t", "x", "y"] });
            });
            test("moves within a list", async () => {
                const doc = await store.arrayOp("notes/first", "tags", { kind: "move", from: 0, to: 1 });
                expect(doc.payload).toEqual({ title: "A", tags: ["y", "x"] });
            });
            test("moves a string by index with a matching expectedVersion (value lists)", async () => {
                const created = await store.get("notes/first", { draft: true });
                await store.arrayOp("notes/first", "tags", { kind: "insert", index: 2, value: "z" });
                const current = await store.get("notes/first", { draft: true });
                const doc = await store.arrayOp("notes/first", "tags", { kind: "move", from: 2, to: 0 }, { expectedVersion: current?.version });
                expect(doc.payload).toEqual({ title: "A", tags: ["z", "x", "y"] });
                expect(doc.version).toBe((created?.version ?? 0) + 2);
            });
            test("the same move with a stale expectedVersion throws ConflictError and writes nothing", async () => {
                const created = await store.get("notes/first", { draft: true });
                await store.arrayOp("notes/first", "tags", { kind: "insert", index: 2, value: "z" });
                const before = await store.get("notes/first", { draft: true });
                const failure = await store
                    .arrayOp("notes/first", "tags", { kind: "move", from: 2, to: 0 }, { expectedVersion: created?.version })
                    .catch((error) => error);
                expect(failure).toBeInstanceOf(ConflictError);
                expect(await store.get("notes/first", { draft: true })).toEqual(before);
            });
            test("removes from a list", async () => {
                const doc = await store.arrayOp("notes/first", "tags", { kind: "remove", index: 0 });
                expect(doc.payload).toEqual({ title: "A", tags: ["y"] });
            });
            test("out of range is refused and the draft is unchanged", async () => {
                await expect(store.arrayOp("notes/first", "tags", { kind: "remove", index: 5 })).rejects.toThrow(PathError);
                await expect(store.arrayOp("notes/first", "tags", { kind: "insert", index: 9, value: "z" })).rejects.toThrow(PathError);
                expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "A", tags: ["x", "y"] });
            });
            test("a malformed op is refused", async () => {
                await expect(store.arrayOp("notes/first", "tags", { kind: "remove", index: -1 })).rejects.toThrow(PathError);
            });
            test("an op that breaks the schema is refused", async () => {
                await expect(store.arrayOp("notes/first", "tags", { kind: "insert", index: 0, value: 7 })).rejects.toThrow(ContentValidationError);
                expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "A", tags: ["x", "y"] });
            });
            test("an op on a path that is not a list is refused", async () => {
                await expect(store.arrayOp("notes/first", "title", { kind: "remove", index: 0 })).rejects.toThrow(PathError);
            });
        });
        describe("publish and discardDraft", () => {
            test("publish copies draft to published, clears the draft and writes a revision", async () => {
                await store.create("note", "first", { title: "A", tags: [] });
                const doc = await store.publish("notes/first");
                expect(doc.isDraft).toBe(false);
                expect(doc.publishedAt).not.toBeNull();
                expect(doc.draftUpdatedAt).toBeNull();
                expect((await store.get("notes/first"))?.payload).toEqual({ title: "A", tags: [] });
                const revisions = await store.revisions("notes/first");
                expect(revisions.map((revision) => revision.action)).toEqual(["publish"]);
                expect(revisions[0]?.payload).toEqual({ title: "A", tags: [] });
                expect(revisions[0]?.slug).toBe("first");
            });
            test("publish without a draft is refused", async () => {
                await createPublished();
                await expect(store.publish("notes/first")).rejects.toThrow(DocumentStateError);
            });
            test("publish of an unknown document is refused", async () => {
                await expect(store.publish("notes/none")).rejects.toThrow(DocumentNotFoundError);
            });
            test("a draft read falls back to the published payload", async () => {
                await createPublished();
                const doc = await store.get("notes/first", { draft: true });
                expect(doc?.isDraft).toBe(false);
                expect(doc?.payload).toEqual({ title: "A", tags: [] });
            });
            test("discardDraft on a published document restores the published payload", async () => {
                await createPublished();
                await store.writeField("notes/first", "title", "B");
                const doc = await store.discardDraft("notes/first");
                expect(doc?.payload).toEqual({ title: "A", tags: [] });
                expect(doc?.isDraft).toBe(false);
                expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "A", tags: [] });
            });
            test("discardDraft on a document with no revisions deletes it", async () => {
                await store.create("note", "first", { title: "A", tags: [] });
                await store.writeField("notes/first", "title", "B");
                expect(await store.discardDraft("notes/first")).toBeNull();
                expect(await store.get("notes/first", { draft: true })).toBeNull();
                await store.create("note", "first", { title: "Again", tags: [] });
            });
            // Whether the caller may delete a document with history is the handler's question (`canPublish`), not the store's.
            test("discardDraft on a published, then unpublished document deletes it and its revisions", async () => {
                await createPublished("first", { title: "A", tags: [] });
                await store.writeField("notes/first", "title", "B");
                await store.unpublish("notes/first");
                expect(await store.discardDraft("notes/first")).toBeNull();
                expect(await store.get("notes/first", { draft: true, includeRetired: true })).toBeNull();
                await expect(store.revisions("notes/first")).rejects.toThrow(DocumentNotFoundError);
                await store.create("note", "first", { title: "Again", tags: [] });
                expect(await store.revisions("notes/first")).toEqual([]);
            });
            test("discardDraft on a never-published document with history (retired, then restored) deletes it", async () => {
                await store.create("note", "first", { title: "A", tags: [] });
                await store.retire("notes/first");
                await store.restore("notes/first");
                expect(await store.discardDraft("notes/first")).toBeNull();
                expect(await store.get("notes/first", { draft: true, includeRetired: true })).toBeNull();
            });
            // The `discard` handler asks `canPublish` before a delete it reads off this view: a store that deletes on anything
            // else (such as `publishedAt`) lets an editor delete history nobody asked a publisher about.
            test("discardDraft deletes exactly when the published view, retired included, reads nothing", async () => {
                await store.create("note", "draft", { title: "A", tags: [] });
                await createPublished("live");
                await store.writeField("notes/live", "title", "B");
                await createPublished("unpublished");
                await store.unpublish("notes/unpublished");
                await createPublished("retired");
                await store.writeField("notes/retired", "title", "B");
                await store.retire("notes/retired");
                const keys = ["notes/draft", "notes/live", "notes/unpublished", "notes/retired"];
                const view = { draft: false, includeRetired: true, unvalidated: true };
                const nothingPublished = await Promise.all(keys.map(async (key) => (await store.get(key, view)) === null));
                expect(nothingPublished).toEqual([true, false, true, false]);
                for (const key of keys)
                    expect((await store.discardDraft(key)) === null).toBe(nothingPublished[keys.indexOf(key)]);
                expect(await store.get("notes/retired", { includeRetired: true })).toMatchObject({ payload: { title: "A" } });
            });
        });
        describe("list", () => {
            test("lists published documents of a type, ordered by key", async () => {
                await store.create("note", "b", { title: "B", tags: [] });
                await store.create("note", "a", { title: "A", tags: [] });
                await store.publish("notes/a");
                expect((await store.list("note")).map((doc) => doc.key)).toEqual(["notes/a"]);
                expect((await store.list("note", { draft: true })).map((doc) => doc.key)).toEqual(["notes/a", "notes/b"]);
            });
            test("a type with no documents lists empty", async () => {
                expect(await store.list("note")).toEqual([]);
                expect(await store.list("poster")).toEqual([]);
            });
        });
        describe("retire and restore", () => {
            beforeEach(async () => {
                await createPublished();
            });
            test("retire hides the document from reads; restore brings it back", async () => {
                await store.retire("notes/first");
                expect(await store.get("notes/first")).toBeNull();
                expect(await store.list("note")).toEqual([]);
                expect((await store.get("notes/first", { includeRetired: true }))?.retiredAt).not.toBeNull();
                await store.restore("notes/first");
                expect((await store.get("notes/first"))?.retiredAt).toBeNull();
                expect((await store.revisions("notes/first")).map((revision) => revision.action)).toEqual([
                    "publish",
                    "retire",
                    "restore",
                ]);
            });
            test("reads never return a retired document unless includeRetired", async () => {
                await store.create("note", "second", { title: "B", tags: [] });
                await store.retire("notes/first");
                await store.retire("notes/second");
                expect(await store.get("notes/first", { draft: true })).toBeNull();
                expect(await store.get("notes/second", { draft: true })).toBeNull();
                expect(await store.list("note", { draft: true })).toEqual([]);
                expect((await store.list("note", { includeRetired: true })).map((doc) => doc.key)).toEqual(["notes/first"]);
                expect((await store.list("note", { draft: true, includeRetired: true })).map((doc) => doc.key)).toEqual([
                    "notes/first",
                    "notes/second",
                ]);
                expect((await store.get("notes/second", { draft: true, includeRetired: true }))?.retiredAt).not.toBeNull();
            });
            test("retiring twice is refused", async () => {
                await store.retire("notes/first");
                await expect(store.retire("notes/first")).rejects.toThrow(DocumentStateError);
            });
            test("restoring a live document is refused", async () => {
                await expect(store.restore("notes/first")).rejects.toThrow(DocumentStateError);
            });
            test("a draft-only document can be retired and restored", async () => {
                await store.create("note", "draft", { title: "D", tags: [] });
                await store.retire("notes/draft");
                expect(await store.get("notes/draft", { draft: true })).toBeNull();
                await store.restore("notes/draft");
                expect((await store.get("notes/draft", { draft: true }))?.payload).toEqual({ title: "D", tags: [] });
            });
        });
        describe("rename and previous slugs", () => {
            beforeEach(async () => {
                await createPublished();
            });
            test("rename moves the key and remembers the old slug", async () => {
                const doc = await store.rename("notes/first", "renamed");
                expect(doc.key).toBe("notes/renamed");
                expect(doc.slug).toBe("renamed");
                expect(doc.previousSlugs).toEqual(["first"]);
                expect(await store.get("notes/first")).toBeNull();
                expect(await store.findByPreviousSlug("notes", "first")).toBe("notes/renamed");
                expect(await store.findByPreviousSlug("notes", "nope")).toBeNull();
                expect(await store.findByPreviousSlug("other", "first")).toBeNull();
                const revisions = await store.revisions("notes/renamed");
                expect(revisions.map((revision) => revision.action)).toEqual(["publish", "rename"]);
                expect(revisions[1]?.slug).toBe("renamed");
            });
            test("renaming back and forth keeps previous slugs unique and excludes the current slug", async () => {
                await store.rename("notes/first", "second");
                const doc = await store.rename("notes/second", "first");
                expect(doc.previousSlugs).toEqual(["second"]);
                const again = await store.rename("notes/first", "third");
                expect(again.previousSlugs).toEqual(["second", "first"]);
            });
            test("rename of a draft-only document works", async () => {
                await store.create("note", "draft", { title: "D", tags: [] });
                expect((await store.rename("notes/draft", "drafty")).key).toBe("notes/drafty");
            });
            test("rename to an existing key is refused", async () => {
                await store.create("note", "other", { title: "B", tags: [] });
                await expect(store.rename("notes/first", "other")).rejects.toThrow(DocumentStateError);
            });
            test("rename to an invalid slug is refused with SlugError", async () => {
                await expect(store.rename("notes/first", "Not OK")).rejects.toThrow(SlugError);
                expect((await store.get("notes/first"))?.slug).toBe("first");
            });
            test("rename of an unknown document is refused", async () => {
                await expect(store.rename("notes/none", "fine")).rejects.toThrow(DocumentNotFoundError);
            });
            test("a retired document is not found by a previous slug", async () => {
                await store.rename("notes/first", "renamed");
                await store.retire("notes/renamed");
                expect(await store.findByPreviousSlug("notes", "first")).toBeNull();
            });
        });
        describe("revisions", () => {
            test("a draft-only document has no revisions", async () => {
                await store.create("note", "first", { title: "A", tags: [] });
                await store.writeField("notes/first", "title", "B");
                expect(await store.revisions("notes/first")).toEqual([]);
            });
            test("revisions of an unknown document are refused", async () => {
                await expect(store.revisions("notes/none")).rejects.toThrow(DocumentNotFoundError);
            });
            test("each publish records the payload it published", async () => {
                await createPublished();
                await store.writeField("notes/first", "title", "B");
                await store.publish("notes/first");
                const revisions = await store.revisions("notes/first");
                expect(revisions.map((revision) => revision.payload)).toEqual([
                    { title: "A", tags: [] },
                    { title: "B", tags: [] },
                ]);
                expect(typeof revisions[0]?.createdAt).toBe("string");
            });
            test("actor is recorded on publish, retire, restore and rename", async () => {
                await store.create("note", "first", { title: "A", tags: [] }, { actor: "editor-ada" });
                await store.publish("notes/first", { actor: "editor-ada" });
                await store.retire("notes/first", { actor: "editor-grace" });
                await store.restore("notes/first", { actor: "editor-grace" });
                await store.rename("notes/first", "renamed", { actor: "editor-ada" });
                const revisions = await store.revisions("notes/renamed");
                expect(revisions.map((revision) => [revision.action, revision.actor])).toEqual([
                    ["publish", "editor-ada"],
                    ["retire", "editor-grace"],
                    ["restore", "editor-grace"],
                    ["rename", "editor-ada"],
                ]);
            });
            test("actor is null when the host passes none", async () => {
                await createPublished();
                await store.retire("notes/first", {});
                expect((await store.revisions("notes/first")).map((revision) => revision.actor)).toEqual([null, null]);
            });
        });
        describe("versions", () => {
            test("a new document starts at version 1", async () => {
                expect((await store.create("note", "first", { title: "A", tags: [] })).version).toBe(1);
            });
            test("every mutation increments the version by one", async () => {
                const versions = [];
                versions.push((await store.create("note", "first", { title: "A", tags: ["x"] })).version);
                versions.push((await store.writeField("notes/first", "title", "B")).version);
                versions.push((await store.arrayOp("notes/first", "tags", { kind: "insert", index: 0, value: "y" })).version);
                versions.push((await store.publish("notes/first")).version);
                await store.writeField("notes/first", "title", "C");
                const discarded = await store.discardDraft("notes/first");
                versions.push(discarded?.version ?? Number.NaN);
                versions.push((await store.retire("notes/first")).version);
                versions.push((await store.restore("notes/first")).version);
                versions.push((await store.rename("notes/first", "renamed")).version);
                expect(versions).toEqual([1, 2, 3, 4, 6, 7, 8, 9]);
                expect((await store.get("notes/renamed"))?.version).toBe(9);
            });
            test("reads do not change the version", async () => {
                await createPublished();
                await store.get("notes/first");
                await store.list("note", { draft: true });
                await store.revisions("notes/first");
                await store.findByPreviousSlug("notes", "first");
                expect((await store.get("notes/first"))?.version).toBe(2);
            });
            test("a refused write does not change the version", async () => {
                await createPublished();
                await expect(store.writeField("notes/first", "title", "")).rejects.toThrow(ContentValidationError);
                await expect(store.writeField("notes/first", "tags.3", "x")).rejects.toThrow(PathError);
                await expect(store.publish("notes/first")).rejects.toThrow(DocumentStateError);
                await expect(store.restore("notes/first")).rejects.toThrow(DocumentStateError);
                expect((await store.get("notes/first", { draft: true }))?.version).toBe(2);
            });
            test("a matching expectedVersion succeeds", async () => {
                const created = await store.create("note", "first", { title: "A", tags: [] });
                const written = await store.writeField("notes/first", "title", "B", { expectedVersion: created.version });
                const published = await store.publish("notes/first", { expectedVersion: written.version });
                expect(published.payload).toEqual({ title: "B", tags: [] });
                expect(published.version).toBe(written.version + 1);
            });
        });
        describe("restoreRevision", () => {
            test("copies the revision payload into the draft and never touches the published payload", async () => {
                await createPublished("first", { title: "One", tags: [] });
                await store.writeField("notes/first", "title", "Two");
                await store.publish("notes/first");
                const [first] = await store.revisions("notes/first");
                const before = await store.get("notes/first");
                const restored = await store.restoreRevision("notes/first", first.id, { actor: "ada" });
                expect(restored.isDraft).toBe(true);
                expect(restored.payload).toEqual({ title: "One", tags: [] });
                expect(restored.version).toBe((before?.version ?? 0) + 1);
                expect((await store.get("notes/first"))?.payload).toEqual({ title: "Two", tags: [] });
                expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "One", tags: [] });
            });
            test("records a restore_revision revision carrying the restored payload and actor", async () => {
                await createPublished("first", { title: "One", tags: [] });
                const [first] = await store.revisions("notes/first");
                await store.writeField("notes/first", "title", "Draft");
                await store.restoreRevision("notes/first", first.id, { actor: "ada" });
                const last = (await store.revisions("notes/first")).at(-1);
                expect(last).toMatchObject({ action: "restore_revision", actor: "ada", payload: { title: "One", tags: [] } });
            });
            test("an unknown revision id throws DocumentNotFoundError and changes nothing", async () => {
                await createPublished();
                const before = await store.get("notes/first", { draft: true });
                await expect(store.restoreRevision("notes/first", 987654)).rejects.toThrow(DocumentNotFoundError);
                expect(await store.get("notes/first", { draft: true })).toEqual(before);
                expect(await store.revisions("notes/first")).toHaveLength(1);
            });
            test("a revision of another document throws DocumentNotFoundError", async () => {
                await createPublished("first");
                await createPublished("second", { title: "B", tags: [] });
                const [other] = await store.revisions("notes/second");
                await expect(store.restoreRevision("notes/first", other.id)).rejects.toThrow(DocumentNotFoundError);
            });
            test("an unknown document throws DocumentNotFoundError", async () => {
                await expect(store.restoreRevision("notes/nope", 1)).rejects.toThrow(DocumentNotFoundError);
            });
        });
        describe("unpublish", () => {
            test("with no draft, the published payload becomes the draft and reads see nothing public", async () => {
                await createPublished("first", { title: "Live", tags: [] });
                const doc = await store.unpublish("notes/first");
                expect(doc.isDraft).toBe(true);
                expect(doc.publishedAt).toBeNull();
                expect(doc.payload).toEqual({ title: "Live", tags: [] });
                expect(doc.retiredAt).toBeNull();
                expect(doc.version).toBe(3);
                expect(await store.get("notes/first")).toBeNull();
                expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "Live", tags: [] });
            });
            test("with a draft, the draft is kept and the published payload is dropped", async () => {
                await createPublished("first", { title: "Live", tags: [] });
                await store.writeField("notes/first", "title", "Wip");
                const doc = await store.unpublish("notes/first");
                expect(doc.payload).toEqual({ title: "Wip", tags: [] });
                expect(await store.get("notes/first")).toBeNull();
            });
            test("records an unpublish revision with the previously published payload", async () => {
                await createPublished("first", { title: "Live", tags: [] });
                await store.writeField("notes/first", "title", "Wip");
                await store.unpublish("notes/first", { actor: "ada" });
                const last = (await store.revisions("notes/first")).at(-1);
                expect(last).toMatchObject({ action: "unpublish", actor: "ada", payload: { title: "Live", tags: [] } });
            });
            test("a never-published document throws DocumentStateError", async () => {
                await store.create("note", "first", { title: "A", tags: [] });
                await expect(store.unpublish("notes/first")).rejects.toThrow(DocumentStateError);
                await expect(store.unpublish("notes/nope")).rejects.toThrow(DocumentNotFoundError);
            });
            test("can be published again", async () => {
                await createPublished("first", { title: "Live", tags: [] });
                await store.unpublish("notes/first");
                expect((await store.publish("notes/first")).payload).toEqual({ title: "Live", tags: [] });
            });
        });
        describe("scheduled publish", () => {
            const future = "2999-01-01T00:00:00.000Z";
            const past = "2000-01-01T00:00:00.000Z";
            test("publish with at stores the schedule, bumps the version and publishes nothing", async () => {
                const created = await store.create("note", "first", { title: "A", tags: [] });
                const scheduled = await store.publish("notes/first", { at: future });
                expect(scheduled.scheduledAt).toBe(future);
                expect(scheduled.version).toBe(created.version + 1);
                expect(scheduled.publishedAt).toBeNull();
                expect(await store.get("notes/first")).toBeNull();
                expect(await store.revisions("notes/first")).toEqual([]);
            });
            test("publish with at and no draft throws DocumentStateError", async () => {
                await createPublished();
                await expect(store.publish("notes/first", { at: future })).rejects.toThrow(DocumentStateError);
            });
            test("publishDue promotes documents at or before now and returns them", async () => {
                await store.create("note", "due", { title: "Due", tags: [] });
                await store.create("note", "later", { title: "Later", tags: [] });
                await store.create("note", "plain", { title: "Plain", tags: [] });
                await store.publish("notes/due", { at: past });
                await store.publish("notes/later", { at: future });
                const published = await store.publishDue(undefined, { actor: "cron" });
                expect(published.map((doc) => doc.key)).toEqual(["notes/due"]);
                expect(published[0]?.scheduledAt).toBeNull();
                expect((await store.get("notes/due"))?.payload).toEqual({ title: "Due", tags: [] });
                expect(await store.get("notes/later")).toBeNull();
                expect(await store.get("notes/plain")).toBeNull();
                expect((await store.get("notes/later", { draft: true }))?.scheduledAt).toBe(future);
                expect(await store.revisions("notes/due")).toMatchObject([{ action: "publish", actor: "cron" }]);
                expect(await store.revisions("notes/later")).toEqual([]);
            });
            test("publishDue takes an explicit now", async () => {
                await store.create("note", "first", { title: "A", tags: [] });
                await store.publish("notes/first", { at: "2030-06-01T00:00:00.000Z" });
                expect(await store.publishDue("2030-05-31T23:59:59.999Z")).toEqual([]);
                expect(await store.publishDue("2030-06-01T00:00:00.000Z")).toHaveLength(1);
                expect(await store.publishDue("2031-01-01T00:00:00.000Z")).toEqual([]);
            });
            test("discardDraft and unpublish clear the schedule", async () => {
                await createPublished("first");
                await store.writeField("notes/first", "title", "B");
                await store.publish("notes/first", { at: past });
                const discarded = await store.discardDraft("notes/first");
                expect(discarded?.scheduledAt).toBeNull();
                expect(await store.publishDue()).toEqual([]);
                await store.writeField("notes/first", "title", "C");
                await store.publish("notes/first", { at: past });
                const unpublished = await store.unpublish("notes/first");
                expect(unpublished.scheduledAt).toBeNull();
                expect(await store.publishDue()).toEqual([]);
                expect(await store.get("notes/first")).toBeNull();
            });
            // A schedule is a publish decision about the draft as it was then: an edit after it must not go live unreviewed.
            const draftEdits = [
                ["writeField", () => store.writeField("notes/first", "title", "C")],
                ["arrayOp", () => store.arrayOp("notes/first", "tags", { kind: "insert", index: 0, value: "t" })],
                [
                    "restoreRevision",
                    async () => store.restoreRevision("notes/first", (await store.revisions("notes/first"))[0].id),
                ],
            ];
            test.each(draftEdits)("%s on a scheduled draft clears the schedule; publishDue publishes nothing", async (_, edit) => {
                await createPublished("first");
                await store.writeField("notes/first", "title", "B");
                await store.publish("notes/first", { at: past });
                expect((await edit()).scheduledAt).toBeNull();
                expect((await store.get("notes/first", { draft: true }))?.scheduledAt).toBeNull();
                expect(await store.publishDue()).toEqual([]);
                expect((await store.get("notes/first"))?.payload).toEqual({ title: "A", tags: [] });
            });
            test("a plain publish clears the schedule", async () => {
                await store.create("note", "first", { title: "A", tags: [] });
                await store.publish("notes/first", { at: future });
                expect((await store.publish("notes/first")).scheduledAt).toBeNull();
            });
        });
        describe("publish rule (#84)", () => {
            const wip = { title: "W", tags: ["wip"] };
            const past = "2000-01-01T00:00:00.000Z";
            const future = "2999-01-01T00:00:00.000Z";
            const rule = (error) => {
                expect(error).toBeInstanceOf(PublishRuleError);
                expect(error).toBeInstanceOf(ContentValidationError);
                expect(error.issues).toMatchObject([{ path: ["tags"] }]);
            };
            const refused = async (attempt) => {
                const error = await attempt.then(() => undefined, (thrown) => thrown);
                rule(error);
            };
            test("publish refuses a draft failing publishSchema and writes nothing", async () => {
                const created = await store.create("note", "first", wip);
                await refused(store.publish("notes/first"));
                expect(await store.get("notes/first")).toBeNull();
                expect((await store.get("notes/first", { draft: true }))?.version).toBe(created.version);
                expect(await store.revisions("notes/first")).toEqual([]);
            });
            test("publish with at refuses at schedule time and stores no schedule", async () => {
                const created = await store.create("note", "first", wip);
                await refused(store.publish("notes/first", { at: future }));
                const after = await store.get("notes/first", { draft: true });
                expect(after?.scheduledAt).toBeNull();
                expect(after?.version).toBe(created.version);
            });
            test("publishPaths refuses a live result failing publishSchema and writes nothing", async () => {
                await createPublished("first");
                await store.writeField("notes/first", "tags", ["wip"]);
                const before = await store.get("notes/first", { draft: true });
                await refused(store.publishPaths("notes/first", [{ path: "tags" }]));
                await refused(store.publishPaths("notes/first", [{ path: "tags", value: ["wip"] }]));
                expect(await store.get("notes/first", { draft: true })).toEqual(before);
                expect((await store.get("notes/first"))?.payload).toEqual({ title: "A", tags: [] });
                expect(await store.revisions("notes/first")).toMatchObject([{ action: "publish" }]);
            });
            test("publishPaths checks the whole live payload, not only the paths it sets", async () => {
                await createPublished("first");
                await store.writeField("notes/first", "title", "B");
                await store.writeField("notes/first", "tags", ["wip"]);
                const live = await store.publishPaths("notes/first", [{ path: "title" }]);
                expect(live.payload).toEqual({ title: "B", tags: [] });
            });
            test("reads and draft writes never check publishSchema", async () => {
                await store.create("note", "first", wip);
                await store.create("note", "second", { title: "S", tags: [] });
                await store.writeField("notes/second", "tags", ["wip"]);
                await store.arrayOp("notes/second", "tags", { kind: "insert", index: 0, value: "wip" });
                expect((await store.get("notes/first", { draft: true }))?.payload).toEqual(wip);
                expect((await store.list("note", { draft: true })).map((doc) => doc.key)).toEqual(expect.arrayContaining(["notes/first", "notes/second"]));
            });
            describe.skipIf(!options.reopen)("with a registry change", () => {
                const reopen = (reg, hooks) => options.reopen(reg, hooks);
                const noop = () => undefined;
                const { publishSchema: _rule, ...unruled } = noteEntry;
                void _rule;
                /** A store over the same storage whose registry has no rule: the way a document goes live or scheduled with `wip`. */
                const loose = () => reopen(registryOf(unruled), { onReadIssue: noop });
                /** The same storage under the real rule. */
                const strict = (entry = noteEntry) => reopen(registryOf(entry), { onReadIssue: noop });
                test("a live document failing publishSchema still serves and can be edited, but cannot be re-published", async () => {
                    const open = await loose();
                    await open.create("note", "first", wip);
                    await open.publish("notes/first");
                    const next = await strict();
                    expect((await next.get("notes/first"))?.payload).toEqual(wip);
                    expect((await next.list("note")).map((doc) => doc.key)).toEqual(["notes/first"]);
                    await next.writeField("notes/first", "title", "Edited");
                    await refused(next.publish("notes/first"));
                    await refused(next.publishPaths("notes/first", [{ path: "title" }]));
                    await next.writeField("notes/first", "tags", []);
                    expect((await next.publish("notes/first")).payload).toEqual({ title: "Edited", tags: [] });
                });
                const rows = [
                    {
                        name: "rule fails: clears the schedule, reports once, never retries",
                        draft: wip,
                        entry: noteEntry,
                        runs: [
                            { published: [], failures: "rule", scheduled: false },
                            { published: [], failures: "none", scheduled: false },
                        ],
                        bumped: true,
                    },
                    {
                        name: "rule passes: publishes on the first run, nothing on the second",
                        draft: { title: "Fine", tags: [] },
                        entry: noteEntry,
                        runs: [
                            { published: ["notes/due"], failures: "none", scheduled: false },
                            { published: [], failures: "none", scheduled: false },
                        ],
                        bumped: true,
                    },
                    {
                        name: "other failure: stays scheduled and is reported on every run",
                        draft: { title: "Plain", tags: [] },
                        entry: noteTightened,
                        runs: [
                            { published: [], failures: "other", scheduled: true },
                            { published: [], failures: "other", scheduled: true },
                        ],
                        bumped: false,
                    },
                ];
                test.each(rows)("publishDue $name", async ({ draft, entry, runs, bumped }) => {
                    const open = await loose();
                    await open.create("note", "due", draft);
                    const scheduled = await open.publish("notes/due", { at: past });
                    const next = await strict(entry);
                    for (const expected of runs) {
                        const failures = [];
                        const published = await next.publishDue(undefined, {
                            onFailure: (key, error) => failures.push([key, error]),
                        });
                        expect(published.map((doc) => doc.key)).toEqual(expected.published);
                        if (expected.failures === "none")
                            expect(failures).toEqual([]);
                        else {
                            expect(failures).toHaveLength(1);
                            expect(failures[0]?.[0]).toBe("notes/due");
                            if (expected.failures === "rule")
                                rule(failures[0]?.[1]);
                            else {
                                expect(failures[0]?.[1]).toBeInstanceOf(ContentValidationError);
                                expect(failures[0]?.[1]).not.toBeInstanceOf(PublishRuleError);
                            }
                        }
                        const after = await next.get("notes/due", { draft: true, unvalidated: true });
                        expect(after?.scheduledAt === null).toBe(!expected.scheduled);
                        if (!runs.some((run) => run.published.length > 0)) {
                            expect(await next.get("notes/due")).toBeNull();
                            expect(await next.revisions("notes/due")).toEqual([]);
                            expect(after?.version).toBe(scheduled.version + (bumped ? 1 : 0));
                        }
                    }
                });
            });
        });
        describe("unvalidated reads of a healthy document", () => {
            test("the draft view and the published view match the validated reads", async () => {
                await createPublished("first", { title: "Live", tags: [] });
                await store.writeField("notes/first", "title", "Draft");
                expect(await store.get("notes/first", { draft: true, unvalidated: true })).toEqual(await store.get("notes/first", { draft: true }));
                expect(await store.get("notes/first", { unvalidated: true })).toEqual(await store.get("notes/first"));
            });
            test("a draft-only document has no published view, and an unknown key is null", async () => {
                await store.create("note", "first", { title: "A", tags: [] });
                expect(await store.get("notes/first", { unvalidated: true })).toBeNull();
                expect(await store.get("notes/none", { draft: true, unvalidated: true })).toBeNull();
            });
            test("a retired document still needs includeRetired", async () => {
                await createPublished();
                await store.retire("notes/first");
                expect(await store.get("notes/first", { draft: true, unvalidated: true })).toBeNull();
                expect((await store.get("notes/first", { draft: true, unvalidated: true, includeRetired: true }))?.retiredAt).not.toBeNull();
            });
        });
        describe("publishPaths", () => {
            const future = "2999-01-01T00:00:00.000Z";
            const past = "2000-01-01T00:00:00.000Z";
            const live = (key = "notes/first") => store.get(key, { includeRetired: true });
            const draftView = (key = "notes/first") => store.get(key, { draft: true, includeRetired: true });
            /** Everything a refused call must leave as it found it. */
            const snapshot = async (key = "notes/first") => ({
                live: await live(key),
                draft: await draftView(key),
                revisions: await store.revisions(key),
            });
            const refused = async (error, run, key = "notes/first") => {
                const before = await snapshot(key);
                await expect(run()).rejects.toThrow(error);
                expect(await snapshot(key)).toEqual(before);
            };
            beforeEach(async () => {
                await createPublished("first", { title: "A", tags: ["x"] });
            });
            test("an entry with a value puts it live and creates no draft when there is none", async () => {
                const before = await live();
                const doc = await store.publishPaths("notes/first", [{ path: "title", value: "B" }], { actor: "grace" });
                expect(doc.payload).toEqual({ title: "B", tags: ["x"] });
                expect(doc.isDraft).toBe(false);
                expect(doc.version).toBe((before?.version ?? 0) + 1);
                expect(doc.publishedAt).not.toBeNull();
                expect((await store.get("notes/first"))?.payload).toEqual({ title: "B", tags: ["x"] });
                expect((await draftView())?.isDraft).toBe(false);
            });
            test("one publish revision holds the new live payload and the actor", async () => {
                await store.publishPaths("notes/first", [{ path: "title", value: "B" }], { actor: "grace" });
                const revisions = await store.revisions("notes/first");
                expect(revisions.map((revision) => [revision.action, revision.actor])).toEqual([
                    ["publish", null],
                    ["publish", "grace"],
                ]);
                expect(revisions[1]?.payload).toEqual({ title: "B", tags: ["x"] });
                expect(revisions[1]?.slug).toBe("first");
            });
            test("it returns the published view, never the draft's other content (ruling 8)", async () => {
                await store.writeField("notes/first", "tags", ["unapproved"]);
                await store.writeField("notes/first", "title", "B");
                const taken = await store.publishPaths("notes/first", [{ path: "title" }]);
                expect(taken).toMatchObject({ isDraft: false, payload: { title: "B", tags: ["x"] } });
                const given = await store.publishPaths("notes/first", [{ path: "title", value: "C" }]);
                expect(given).toMatchObject({ isDraft: false, payload: { title: "C", tags: ["x"] } });
                expect(given).toEqual(await live());
                expect((await draftView())?.payload).toEqual({ title: "C", tags: ["unapproved"] });
            });
            test("an entry without a value puts the draft's value live and leaves the rest of the draft", async () => {
                await store.writeField("notes/first", "title", "B");
                await store.writeField("notes/first", "tags", ["x", "y"]);
                await store.publishPaths("notes/first", [{ path: "title" }]);
                expect((await store.get("notes/first"))?.payload).toEqual({ title: "B", tags: ["x"] });
                expect(await draftView()).toMatchObject({ isDraft: true, payload: { title: "B", tags: ["x", "y"] } });
            });
            test("an entry with a value also writes it into an existing draft, which keeps its other changes", async () => {
                await store.writeField("notes/first", "tags", ["x", "y"]);
                await store.publishPaths("notes/first", [{ path: "title", value: "B" }]);
                expect((await store.get("notes/first"))?.payload).toEqual({ title: "B", tags: ["x"] });
                const draft = await draftView();
                expect(draft).toMatchObject({ isDraft: true, payload: { title: "B", tags: ["x", "y"] } });
                expect(draft?.draftUpdatedAt).not.toBeNull();
            });
            test("a value the draft already holds leaves draftUpdatedAt as it was", async () => {
                await store.writeField("notes/first", "title", "B");
                const before = await store.writeField("notes/first", "tags", ["y"]);
                const doc = await store.publishPaths("notes/first", [{ path: "title", value: "B" }]);
                expect((await draftView())?.isDraft).toBe(true);
                expect(before.draftUpdatedAt).not.toBeNull();
                expect(doc.draftUpdatedAt).toBe(before.draftUpdatedAt);
            });
            test("several entries go live together, in one version bump and one revision", async () => {
                await store.writeField("notes/first", "tags", ["y"]);
                const before = await draftView();
                const doc = await store.publishPaths("notes/first", [{ path: "title", value: "B" }, { path: "tags" }]);
                expect((await store.get("notes/first"))?.payload).toEqual({ title: "B", tags: ["y"] });
                expect(doc.version).toBe((before?.version ?? 0) + 1);
                expect(await store.revisions("notes/first")).toHaveLength(2);
            });
            test("the draft is dropped, with its schedule, when it now equals the published payload", async () => {
                await store.writeField("notes/first", "title", "B");
                await store.publish("notes/first", { at: future });
                const doc = await store.publishPaths("notes/first", [{ path: "title" }]);
                expect(doc.isDraft).toBe(false);
                expect(doc.draftUpdatedAt).toBeNull();
                expect(doc.scheduledAt).toBeNull();
                expect(doc.payload).toEqual({ title: "B", tags: ["x"] });
                expect(await store.publishDue("2999-06-01T00:00:00.000Z")).toEqual([]);
            });
            test("a value that makes the draft equal the published payload drops the draft", async () => {
                await store.writeField("notes/first", "title", "B");
                const doc = await store.publishPaths("notes/first", [{ path: "title", value: "C" }]);
                expect(doc.isDraft).toBe(false);
                expect(doc.payload).toEqual({ title: "C", tags: ["x"] });
            });
            test("a draft that still differs is kept, with its schedule, and publishDue later publishes the rest", async () => {
                await store.writeField("notes/first", "title", "B");
                await store.writeField("notes/first", "tags", ["y"]);
                await store.publish("notes/first", { at: past });
                const doc = await store.publishPaths("notes/first", [{ path: "title" }]);
                expect((await draftView())?.isDraft).toBe(true);
                expect(doc.scheduledAt).toBe(past);
                expect((await store.get("notes/first"))?.payload).toEqual({ title: "B", tags: ["x"] });
                const due = await store.publishDue();
                expect(due.map((entry) => entry.key)).toEqual(["notes/first"]);
                expect((await store.get("notes/first"))?.payload).toEqual({ title: "B", tags: ["y"] });
            });
            test("a value written into a scheduled draft keeps the schedule", async () => {
                await store.writeField("notes/first", "tags", ["y"]);
                await store.publish("notes/first", { at: future });
                const doc = await store.publishPaths("notes/first", [{ path: "title", value: "B" }]);
                expect(doc.scheduledAt).toBe(future);
                expect((await draftView())?.payload).toEqual({ title: "B", tags: ["y"] });
            });
            test("a payload that fails the schema as a whole throws ContentValidationError and writes nothing", async () => {
                await store.writeField("notes/first", "tags", ["y"]);
                await refused(ContentValidationError, () => store.publishPaths("notes/first", [{ path: "title", value: "" }]));
                await refused(ContentValidationError, () => store.publishPaths("notes/first", [
                    { path: "title", value: "B" },
                    { path: "tags", value: "no" },
                ]));
            });
            test("a path missing from the published payload behaves as writeField does on it", async () => {
                await expect(store.writeField("notes/first", "subtitle", "s")).rejects.toThrow(ContentValidationError);
                await refused(ContentValidationError, () => store.publishPaths("notes/first", [{ path: "subtitle", value: "s" }]));
                await expect(store.writeField("notes/first", "tags.3", "s")).rejects.toThrow(PathError);
                await refused(PathError, () => store.publishPaths("notes/first", [{ path: "tags.3", value: "s" }]));
            });
            test("a malformed path throws PathError and writes nothing", async () => {
                await refused(PathError, () => store.publishPaths("notes/first", [{ path: "a..b", value: 1 }]));
                await refused(PathError, () => store.publishPaths("notes/first", [{ path: "__proto__", value: 1 }]));
            });
            test("the same path twice throws PathError and writes nothing", async () => {
                await refused(PathError, () => store.publishPaths("notes/first", [
                    { path: "title", value: "B" },
                    { path: "title", value: "C" },
                ]));
            });
            test("a path inside another throws PathError and writes nothing, whichever comes first", async () => {
                await refused(PathError, () => store.publishPaths("notes/first", [
                    { path: "tags", value: ["y"] },
                    { path: "tags.0", value: "z" },
                ]));
                await refused(PathError, () => store.publishPaths("notes/first", [
                    { path: "tags.0", value: "z" },
                    { path: "tags", value: ["y"] },
                ]));
            });
            test("an index and a key at the same depth overlap", async () => {
                await refused(PathError, () => store.publishPaths("notes/first", [
                    { path: "tags.0", value: "z" },
                    { path: "tags[_key=a]", value: "y" },
                ]));
            });
            test("sibling paths do not overlap", async () => {
                const doc = await store.publishPaths("notes/first", [
                    { path: "tags.0", value: "z" },
                    { path: "title", value: "B" },
                ]);
                expect(doc.payload).toEqual({ title: "B", tags: ["z"] });
            });
            test("with a draft, an index into an unkeyed array refuses: it may name different items (ruling 1)", async () => {
                await createPublished("shifted", { title: "A", tags: ["x", "y"] });
                await store.writeField("notes/shifted", "tags", ["y"]);
                await refused(PathError, () => store.publishPaths("notes/shifted", [{ path: "tags.0" }]), "notes/shifted");
                expect((await live("notes/shifted"))?.payload).toEqual({ title: "A", tags: ["x", "y"] });
            });
            test("with a draft, an unkeyed index step refuses even with a value (ruling 1)", async () => {
                await store.writeField("notes/first", "title", "B");
                await refused(PathError, () => store.publishPaths("notes/first", [{ path: "tags.0", value: "z" }]));
            });
            test("with no draft, an index step resolves against the published payload alone (ruling 1)", async () => {
                await createPublished("plain", { title: "A", tags: ["x", "y"] });
                const doc = await store.publishPaths("notes/plain", [{ path: "tags.1", value: "z" }]);
                expect(doc.payload).toEqual({ title: "A", tags: ["x", "z"] });
                expect((await draftView("notes/plain"))?.isDraft).toBe(false);
            });
            test("an item only in the draft cannot go live: PathError, nothing written", async () => {
                await store.writeField("notes/first", "tags", ["x", "y"]);
                await refused(PathError, () => store.publishPaths("notes/first", [{ path: "tags.1" }]));
                await refused(PathError, () => store.publishPaths("notes/first", [{ path: "tags.1", value: "z" }]));
            });
            test("a value whose path does not resolve in an existing draft throws PathError and writes nothing", async () => {
                // The draft must hold every published value, or its kept schedule would later undo it (rulings 3 and 5).
                await createPublished("bad", { title: "A", tags: ["bad"] });
                await store.writeField("notes/bad", "tags", []);
                await refused(PathError, () => store.publishPaths("notes/bad", [{ path: "tags.0", value: "ok" }]), "notes/bad");
            });
            test("an entry without a value whose path is undefined in the draft throws PathError", async () => {
                await store.writeField("notes/first", "title", "B");
                await refused(PathError, () => store.publishPaths("notes/first", [{ path: "tags.4" }]));
                await refused(PathError, () => store.publishPaths("notes/first", [{ path: "subtitle" }]));
            });
            test("an empty entries list throws PathError", async () => {
                await refused(PathError, () => store.publishPaths("notes/first", []));
            });
            test("a value key holding undefined throws PathError, never taking the draft's value", async () => {
                await store.writeField("notes/first", "title", "Unapproved");
                await refused(PathError, () => store.publishPaths("notes/first", [{ path: "title", value: undefined }]));
            });
            test("an entry without a value and no draft throws DocumentStateError", async () => {
                await refused(DocumentStateError, () => store.publishPaths("notes/first", [{ path: "title" }]));
                await refused(DocumentStateError, () => store.publishPaths("notes/first", [{ path: "title", value: "B" }, { path: "tags" }]));
            });
            test("a never-published document throws DocumentStateError, with or without a value", async () => {
                await store.create("note", "draft", { title: "D", tags: [] });
                await expect(store.publishPaths("notes/draft", [{ path: "title" }])).rejects.toThrow(DocumentStateError);
                await expect(store.publishPaths("notes/draft", [{ path: "title", value: "E" }])).rejects.toThrow(DocumentStateError);
                expect(await store.get("notes/draft")).toBeNull();
                expect(await store.revisions("notes/draft")).toEqual([]);
            });
            test("an unpublished document is never-published again: DocumentStateError", async () => {
                await store.unpublish("notes/first");
                await expect(store.publishPaths("notes/first", [{ path: "title", value: "B" }])).rejects.toThrow(DocumentStateError);
            });
            test("an unknown document throws DocumentNotFoundError", async () => {
                await expect(store.publishPaths("notes/none", [{ path: "title", value: "B" }])).rejects.toThrow(DocumentNotFoundError);
            });
            test("a retired document is published to as publish does: it goes live and stays retired", async () => {
                await store.writeField("notes/first", "title", "B");
                await store.retire("notes/first");
                const doc = await store.publishPaths("notes/first", [{ path: "title" }]);
                expect(doc.retiredAt).not.toBeNull();
                expect((await store.get("notes/first", { includeRetired: true }))?.payload).toEqual({
                    title: "B",
                    tags: ["x"],
                });
                expect(await store.get("notes/first")).toBeNull();
            });
            test("a stale expectedVersion throws ConflictError and writes nothing; the current one works", async () => {
                const { version } = (await live());
                await store.writeField("notes/first", "tags", ["y"]);
                await refused(ConflictError, () => store.publishPaths("notes/first", [{ path: "title", value: "B" }], { expectedVersion: version }));
                const current = (await draftView());
                const doc = await store.publishPaths("notes/first", [{ path: "title", value: "B" }], {
                    expectedVersion: current.version,
                });
                expect(doc.version).toBe(current.version + 1);
            });
            describe.skipIf(!options.reopen)("with items and migrations", () => {
                const reopen = (reg, hooks) => options.reopen(reg, hooks);
                const itemsEntry = {
                    ...noteEntry,
                    schema: z.strictObject({
                        title: z.string().min(1),
                        items: z.array(z.strictObject({ _key: z.string(), title: z.string() })),
                    }),
                };
                const itemsStore = async () => reopen(registryOf(itemsEntry), { onReadIssue: () => undefined });
                const one = { _key: "a", title: "One" };
                const two = { _key: "b", title: "Two" };
                test("a keyed item path is resolved separately against the published and the draft payload", async () => {
                    const items = await itemsStore();
                    await items.create("note", "keyed", { title: "T", items: [one, two] });
                    await items.publish("notes/keyed");
                    await items.writeField("notes/keyed", "items", [two, { ...one, title: "Uno" }]);
                    const doc = await items.publishPaths("notes/keyed", [{ path: "items[_key=a].title" }]);
                    expect((await items.get("notes/keyed"))?.payload).toEqual({
                        title: "T",
                        items: [{ ...one, title: "Uno" }, two],
                    });
                    expect(doc.isDraft).toBe(false);
                    expect((await items.get("notes/keyed", { draft: true }))?.payload).toEqual({
                        title: "T",
                        items: [two, { ...one, title: "Uno" }],
                    });
                });
                test("an entry rewriting a _key that another entry's path relies on gives the same result in both orders (#87 A4)", async () => {
                    const entries = [
                        { path: "items[_key=a]._key", value: "z" },
                        { path: "items[_key=a].title", value: "Uno" },
                    ];
                    const expected = { title: "T", items: [{ _key: "z", title: "Uno" }, two] };
                    const items = await itemsStore();
                    await items.create("note", "forward", { title: "T", items: [one, two] });
                    await items.create("note", "backward", { title: "T", items: [one, two] });
                    await items.publish("notes/forward");
                    await items.publish("notes/backward");
                    expect((await items.publishPaths("notes/forward", entries)).payload).toEqual(expected);
                    expect((await items.publishPaths("notes/backward", [...entries].reverse())).payload).toEqual(expected);
                });
                test("a keyed item that is only in the draft cannot go live", async () => {
                    const items = await itemsStore();
                    await items.create("note", "keyed", { title: "T", items: [one] });
                    await items.publish("notes/keyed");
                    await items.writeField("notes/keyed", "items", [one, two]);
                    const before = await items.get("notes/keyed", { draft: true });
                    await expect(items.publishPaths("notes/keyed", [{ path: "items[_key=b].title" }])).rejects.toThrow(PathError);
                    await expect(items.publishPaths("notes/keyed", [{ path: "items[_key=b].title", value: "x" }])).rejects.toThrow(PathError);
                    expect(await items.get("notes/keyed", { draft: true })).toEqual(before);
                });
                test("an index path whose item differs by _key between published and draft throws PathError", async () => {
                    const items = await itemsStore();
                    await items.create("note", "keyed", { title: "T", items: [one, two] });
                    await items.publish("notes/keyed");
                    await items.writeField("notes/keyed", "items", [two, { ...one, title: "Uno" }]);
                    const snap = async () => ({
                        live: await items.get("notes/keyed"),
                        draft: await items.get("notes/keyed", { draft: true }),
                        revisions: await items.revisions("notes/keyed"),
                    });
                    const before = await snap();
                    for (const entry of [
                        { path: "items.0.title" },
                        { path: "items.0.title", value: "x" },
                        { path: "items.0" },
                        { path: "items.0", value: { _key: "a", title: "x" } },
                    ])
                        await expect(items.publishPaths("notes/keyed", [entry])).rejects.toThrow(PathError);
                    expect(await snap()).toEqual(before);
                });
                test("an index path whose item has the same _key in published and draft works", async () => {
                    const items = await itemsStore();
                    await items.create("note", "keyed", { title: "T", items: [one, two] });
                    await items.publish("notes/keyed");
                    await items.writeField("notes/keyed", "items", [
                        { ...one, title: "Uno" },
                        two,
                        { _key: "c", title: "Three" },
                    ]);
                    const doc = await items.publishPaths("notes/keyed", [
                        { path: "items.0.title" },
                        { path: "items.1.title", value: "Dos" },
                    ]);
                    expect(doc.payload).toEqual({
                        title: "T",
                        items: [
                            { ...one, title: "Uno" },
                            { ...two, title: "Dos" },
                        ],
                    });
                });
                test("an index step whose item carries _key on one side only throws PathError (ruling 1)", async () => {
                    const loose = await reopen(registryOf({
                        ...noteEntry,
                        schema: z.strictObject({
                            title: z.string().min(1),
                            items: z.array(z.strictObject({ _key: z.string().optional(), title: z.string() })),
                        }),
                    }), { onReadIssue: () => undefined });
                    const snap = async (key) => ({
                        live: await loose.get(key),
                        draft: await loose.get(key, { draft: true }),
                        revisions: await loose.revisions(key),
                    });
                    const cases = [
                        { slug: "live-keyed", published: [one], draft: [{ title: "Uno" }] },
                        { slug: "draft-keyed", published: [{ title: "One" }], draft: [{ ...one, title: "Uno" }] },
                        { slug: "unkeyed", published: [{ title: "One" }], draft: [{ title: "Uno" }] },
                    ];
                    for (const { slug, published, draft } of cases) {
                        await loose.create("note", slug, { title: "T", items: published });
                        await loose.publish(`notes/${slug}`);
                        await loose.writeField(`notes/${slug}`, "items", draft);
                        const before = await snap(`notes/${slug}`);
                        await expect(loose.publishPaths(`notes/${slug}`, [{ path: "items.0.title" }])).rejects.toThrow(PathError);
                        await expect(loose.publishPaths(`notes/${slug}`, [{ path: "items.0.title", value: "x" }])).rejects.toThrow(PathError);
                        expect(await snap(`notes/${slug}`)).toEqual(before);
                    }
                });
                test("a keyed path inside an index path overlaps it", async () => {
                    const items = await itemsStore();
                    await items.create("note", "keyed", { title: "T", items: [one] });
                    await items.publish("notes/keyed");
                    await expect(items.publishPaths("notes/keyed", [
                        { path: "items.0", value: two },
                        { path: "items[_key=a].title", value: "x" },
                    ])).rejects.toThrow(PathError);
                });
                test("a stale published payload is migrated before the paths are set", async () => {
                    await createPublished("old", { title: "A", tags: [] });
                    const next = await reopen(registryOf(noteV2), { onReadIssue: () => undefined });
                    const doc = await next.publishPaths("notes/old", [{ path: "title", value: "B" }]);
                    expect(doc.payload).toEqual({ title: "B", tags: [], subtitle: "" });
                    expect((await next.get("notes/old"))?.payload).toEqual({ title: "B", tags: [], subtitle: "" });
                });
                test("a kept draft is migrated with the published payload", async () => {
                    await createPublished("old", { title: "A", tags: [] });
                    await store.writeField("notes/old", "tags", ["y"]);
                    const next = await reopen(registryOf(noteV2), { onReadIssue: () => undefined });
                    const doc = await next.publishPaths("notes/old", [{ path: "title", value: "B" }]);
                    expect(doc.payload).toEqual({ title: "B", tags: [], subtitle: "" });
                    expect((await next.get("notes/old", { draft: true }))?.payload).toEqual({
                        title: "B",
                        tags: ["y"],
                        subtitle: "",
                    });
                });
                test("a value into a draft that already fails its schema goes live; the draft is stored unvalidated", async () => {
                    await createPublished("loose", { title: "A", tags: ["x"] });
                    await store.writeField("notes/loose", "tags", []);
                    const next = await reopen(registryOf(noteTightened), { onReadIssue: () => undefined });
                    const doc = await next.publishPaths("notes/loose", [{ path: "title", value: "Safe" }]);
                    expect(doc.payload).toEqual({ title: "Safe", tags: ["x"] });
                    expect((await next.get("notes/loose"))?.payload).toEqual({ title: "Safe", tags: ["x"] });
                    expect((await next.get("notes/loose", { draft: true, unvalidated: true }))?.payload).toEqual({
                        title: "Safe",
                        tags: [],
                    });
                });
                test("a draft whose migrate throws refuses and writes nothing (ruling 2, a known limit)", async () => {
                    await createPublished("boom", { title: "A", tags: ["x"] });
                    await store.writeField("notes/boom", "tags", ["boom"]);
                    const next = await reopen(registryOf({
                        ...noteV2,
                        migrate: (from, payload) => {
                            if (payload.tags.includes("boom"))
                                throw new Error("migrate blew up");
                            return noteV2.migrate?.(from, payload);
                        },
                    }), { onReadIssue: () => undefined });
                    const snap = async () => ({
                        live: await next.get("notes/boom"),
                        draft: await next.get("notes/boom", { draft: true, unvalidated: true }),
                        revisions: await next.revisions("notes/boom"),
                    });
                    const before = await snap();
                    await expect(next.publishPaths("notes/boom", [{ path: "title", value: "B" }])).rejects.toThrow("migrate blew up");
                    expect(await snap()).toEqual(before);
                    expect(before.live?.payload).toEqual({ title: "A", tags: ["x"], subtitle: "" });
                });
                test("a value that makes a valid draft invalid throws ContentValidationError and writes nothing", async () => {
                    const noRepeat = {
                        ...noteEntry,
                        schema: z
                            .strictObject({ title: z.string().min(1), tags: z.array(z.string()) })
                            .refine((note) => !note.tags.includes(note.title), "the title repeats a tag"),
                    };
                    await createPublished("repeat", { title: "A", tags: ["x"] });
                    await store.writeField("notes/repeat", "tags", ["y"]);
                    const next = await reopen(registryOf(noRepeat), { onReadIssue: () => undefined });
                    const snap = async () => ({
                        live: await next.get("notes/repeat"),
                        draft: await next.get("notes/repeat", { draft: true }),
                        revisions: await next.revisions("notes/repeat"),
                    });
                    const before = await snap();
                    await expect(next.publishPaths("notes/repeat", [{ path: "title", value: "y" }])).rejects.toThrow(ContentValidationError);
                    expect(await snap()).toEqual(before);
                });
            });
        });
        describe.skipIf(!options.reopen)("schema evolution", () => {
            const reopen = (reg, hooks) => options.reopen(reg, hooks);
            const noop = () => undefined;
            test("migrate runs on read when the stored version is behind", async () => {
                await createPublished();
                const next = await reopen(registryOf(noteV2), { onReadIssue: noop });
                expect((await next.get("notes/first"))?.payload).toEqual({ title: "A", tags: [], subtitle: "" });
                await expect(next.get("notes/first", { draft: true })).resolves.toMatchObject({
                    payload: { title: "A", tags: [], subtitle: "" },
                });
            });
            test("the migrated payload is persisted on the next draft write", async () => {
                await createPublished();
                const calls = [];
                const counting = {
                    ...noteV2,
                    migrate: (from, payload) => {
                        calls.push(from);
                        return noteV2.migrate?.(from, payload);
                    },
                };
                const next = await reopen(registryOf(counting), { onReadIssue: noop });
                await next.get("notes/first");
                await next.get("notes/first");
                expect(calls).toEqual([1, 1]);
                await next.writeField("notes/first", "title", "B");
                calls.length = 0;
                expect((await next.get("notes/first", { draft: true }))?.payload).toEqual({
                    title: "B",
                    tags: [],
                    subtitle: "",
                });
                expect((await next.get("notes/first"))?.payload).toEqual({ title: "A", tags: [], subtitle: "" });
                expect(calls).toEqual([]);
            });
            test("a public read of a payload that fails the current schema serves it and reports the issue", async () => {
                await createPublished();
                const reported = [];
                const next = await reopen(registryOf(noteTightened), { onReadIssue: (key) => reported.push(key) });
                expect((await next.get("notes/first"))?.payload).toEqual({ title: "A", tags: [] });
                expect(reported).toEqual(["notes/first"]);
                expect((await next.list("note")).map((doc) => doc.key)).toEqual(["notes/first"]);
            });
            test("an editor read of a payload that fails the current schema throws", async () => {
                await createPublished();
                const next = await reopen(registryOf(noteTightened), { onReadIssue: noop });
                await expect(next.get("notes/first", { draft: true })).rejects.toThrow(ContentValidationError);
            });
            describe("restoreRevision and the revision's payload version (#86)", () => {
                test("a revision written at version 1 is migrated to the entry's version 2 before it is restored", async () => {
                    await createPublished("first", { title: "One", tags: [] });
                    await store.writeField("notes/first", "title", "Two");
                    await store.publish("notes/first");
                    const [first] = await store.revisions("notes/first");
                    expect(first).toMatchObject({ payload: { title: "One", tags: [] }, payloadVersion: 1 });
                    const next = await reopen(registryOf(noteV2), { onReadIssue: noop });
                    const restored = await next.restoreRevision("notes/first", first.id, { actor: "ada" });
                    expect(restored).toMatchObject({ isDraft: true, payload: { title: "One", tags: [], subtitle: "" } });
                    const history = await next.revisions("notes/first");
                    expect(history[0]).toEqual(first);
                    expect(history.at(-1)).toMatchObject({
                        action: "restore_revision",
                        actor: "ada",
                        payload: { title: "One", tags: [], subtitle: "" },
                        payloadVersion: 2,
                    });
                });
                test("a revision of unknown version that fails the current schema is refused, writing nothing", async () => {
                    if (!options.forgetRevisionVersions)
                        throw new Error("runContentStoreContract: pass forgetRevisionVersions alongside reopen");
                    await createPublished("first", { title: "One", tags: [] });
                    await options.forgetRevisionVersions();
                    const next = await reopen(registryOf(noteV2), { onReadIssue: noop });
                    const [first] = await next.revisions("notes/first");
                    expect(first).toMatchObject({ payload: { title: "One", tags: [] }, payloadVersion: null });
                    const before = await next.get("notes/first", { draft: true, unvalidated: true });
                    await expect(next.restoreRevision("notes/first", first.id)).rejects.toThrow(DocumentStateError);
                    await expect(next.restoreRevision("notes/first", first.id)).rejects.toThrow(/revision predates version tracking/);
                    expect(await next.get("notes/first", { draft: true, unvalidated: true })).toEqual(before);
                    expect(await next.revisions("notes/first")).toEqual([first]);
                });
                /** Each revision's `[action, payloadVersion]`, oldest first. */
                const stamps = async (reader, key = "notes/first") => (await reader.revisions(key)).map((revision) => [revision.action, revision.payloadVersion]);
                /** `noteV2`'s shape at version 3, with a `migrate` that records each `[from, payload]` it is given. */
                const recordingV3 = (calls) => ({
                    ...noteV2,
                    version: 3,
                    migrate: (from, payload) => {
                        calls.push([from, payload]);
                        return noteV2.migrate?.(from, payload);
                    },
                });
                test("publish, publishDue, publishPaths and restore_revision stamp the entry's current version", async () => {
                    // Every document is at version 1 when the version 2 store writes it, so a stamp copied from the document shows.
                    await createPublished("first", { title: "One", tags: [] });
                    await createPublished("second", { title: "One", tags: [] });
                    await createPublished("third", { title: "One", tags: [] });
                    await store.create("note", "due", { title: "One", tags: [] });
                    await store.publish("notes/due", { at: "2000-01-01T00:00:00.000Z" });
                    const next = await reopen(registryOf(noteV2), { onReadIssue: noop });
                    await next.writeField("notes/first", "title", "Two");
                    await next.publish("notes/first");
                    await next.publishPaths("notes/second", [{ path: "title", value: "Two" }]);
                    const [third] = await next.revisions("notes/third");
                    await next.restoreRevision("notes/third", third.id);
                    await next.publishDue();
                    expect(await stamps(next, "notes/first")).toEqual([
                        ["publish", 1],
                        ["publish", 2],
                    ]);
                    expect(await stamps(next, "notes/second")).toEqual([
                        ["publish", 1],
                        ["publish", 2],
                    ]);
                    expect(await stamps(next, "notes/third")).toEqual([
                        ["publish", 1],
                        ["restore_revision", 2],
                    ]);
                    expect(await stamps(next, "notes/due")).toEqual([["publish", 2]]);
                });
                test("retire, restore, rename and unpublish stamp the document's payload version, and restoring one migrates it", async () => {
                    await createPublished("first", { title: "One", tags: [] });
                    const next = await reopen(registryOf(noteV2), { onReadIssue: noop });
                    await next.retire("notes/first");
                    await next.restore("notes/first");
                    await next.rename("notes/first", "second");
                    await next.unpublish("notes/second");
                    const history = await next.revisions("notes/second");
                    expect(history.map((revision) => [revision.action, revision.payloadVersion])).toEqual([
                        ["publish", 1],
                        ["retire", 1],
                        ["restore", 1],
                        ["rename", 1],
                        ["unpublish", 1],
                    ]);
                    const retired = history.find((revision) => revision.action === "retire");
                    const restored = await next.restoreRevision("notes/second", retired.id);
                    expect(restored.payload).toEqual({ title: "One", tags: [], subtitle: "" });
                });
                test("a revision is migrated from its own version, not the document's", async () => {
                    await createPublished("first", { title: "One", tags: [] });
                    const atV2 = await reopen(registryOf(noteV2), { onReadIssue: noop });
                    await atV2.writeField("notes/first", "title", "Two");
                    await atV2.publish("notes/first");
                    const [first, second] = await atV2.revisions("notes/first");
                    expect([first?.payloadVersion, second?.payloadVersion]).toEqual([1, 2]);
                    const calls = [];
                    const atV3 = await reopen(registryOf(recordingV3(calls)), { onReadIssue: noop });
                    const restored = await atV3.restoreRevision("notes/first", first.id);
                    expect(restored.payload).toEqual({ title: "One", tags: [], subtitle: "" });
                    expect(calls).toContainEqual([1, { title: "One", tags: [] }]);
                    expect(calls).not.toContainEqual([2, { title: "One", tags: [] }]);
                    calls.length = 0;
                    await atV3.restoreRevision("notes/first", second.id);
                    expect(calls).toContainEqual([2, { title: "Two", tags: [], subtitle: "" }]);
                });
                test("a revision at the entry's current version is restored without calling migrate", async () => {
                    const calls = [];
                    const atV3 = await reopen(registryOf(recordingV3(calls)), { onReadIssue: noop });
                    await atV3.create("note", "first", { title: "One", tags: [], subtitle: "" });
                    await atV3.publish("notes/first");
                    await atV3.writeField("notes/first", "title", "Two");
                    const [first] = await atV3.revisions("notes/first");
                    expect(first?.payloadVersion).toBe(3);
                    const restored = await atV3.restoreRevision("notes/first", first.id);
                    expect(restored.payload).toEqual({ title: "One", tags: [], subtitle: "" });
                    expect(calls).toEqual([]);
                });
                test("a revision of unknown version that passes the current schema is restored as stored, never migrated", async () => {
                    if (!options.forgetRevisionVersions)
                        throw new Error("runContentStoreContract: pass forgetRevisionVersions alongside reopen");
                    await createPublished("first", { title: "One", tags: [] });
                    await options.forgetRevisionVersions();
                    /** Version 2 accepts the version 1 shape, so only a wrongly run `migrate` would add the `subtitle`. */
                    const lenientV2 = {
                        ...noteV2,
                        schema: z.strictObject({
                            title: z.string().min(1),
                            tags: z.array(z.string()),
                            subtitle: z.string().optional(),
                        }),
                    };
                    const next = await reopen(registryOf(lenientV2), { onReadIssue: noop });
                    const [first] = await next.revisions("notes/first");
                    expect(first?.payloadVersion).toBeNull();
                    const restored = await next.restoreRevision("notes/first", first.id);
                    expect(restored.payload).toEqual({ title: "One", tags: [] });
                    expect(await stamps(next)).toEqual([
                        ["publish", null],
                        ["restore_revision", 2],
                    ]);
                });
            });
            describe("a payload failing the current schema", () => {
                const invalid = { title: "A", tags: [] };
                const valid = { title: "A", tags: ["x"] };
                const tightened = () => reopen(registryOf(noteTightened), { onReadIssue: noop });
                /** Published and failing the schema, with no draft. */
                const stalePublished = async () => {
                    await createPublished("first", invalid);
                    return tightened();
                };
                /** Published and valid, under a draft failing the schema. */
                const invalidDraft = async () => {
                    await createPublished("first", valid);
                    await store.writeField("notes/first", "tags", []);
                    return tightened();
                };
                /** Never published, with a draft failing the schema. */
                const invalidNeverPublished = async () => {
                    await store.create("note", "first", invalid);
                    return tightened();
                };
                test("an unvalidated read returns a stale published payload as stored, reporting nothing", async () => {
                    await createPublished("first", invalid);
                    const reported = [];
                    const next = await reopen(registryOf(noteTightened), { onReadIssue: (key) => reported.push(key) });
                    for (const draft of [true, false])
                        expect(await next.get("notes/first", { draft, unvalidated: true })).toMatchObject({
                            key: "notes/first",
                            type: "note",
                            isDraft: false,
                            payload: invalid,
                        });
                    expect(reported).toEqual([]);
                });
                test("an unvalidated read returns an invalid draft as stored; the strict read still throws", async () => {
                    const next = await invalidDraft();
                    expect(await next.get("notes/first", { draft: true, unvalidated: true })).toMatchObject({
                        isDraft: true,
                        payload: invalid,
                    });
                    expect(await next.get("notes/first", { unvalidated: true })).toMatchObject({
                        isDraft: false,
                        payload: valid,
                    });
                    await expect(next.get("notes/first", { draft: true })).rejects.toThrow(ContentValidationError);
                });
                test("an unvalidated read applies migrate, and a migrate that throws returns the stored payload", async () => {
                    await createPublished("first", invalid);
                    const migrating = await reopen(registryOf(noteV2), { onReadIssue: noop });
                    expect((await migrating.get("notes/first", { unvalidated: true }))?.payload).toEqual({
                        ...invalid,
                        subtitle: "",
                    });
                    const throwing = {
                        ...noteV2,
                        migrate: () => {
                            throw new Error("migrate blew up");
                        },
                    };
                    const next = await reopen(registryOf(throwing), { onReadIssue: noop });
                    expect((await next.get("notes/first", { draft: true, unvalidated: true }))?.payload).toEqual(invalid);
                    expect((await next.get("notes/first", { unvalidated: true }))?.payload).toEqual(invalid);
                });
                test("list honours unvalidated", async () => {
                    const next = await invalidNeverPublished();
                    await expect(next.list("note", { draft: true })).rejects.toThrow(ContentValidationError);
                    expect((await next.list("note", { draft: true, unvalidated: true })).map((doc) => doc.payload)).toEqual([
                        invalid,
                    ]);
                });
                test("a stale published payload can be retired, restored, renamed, discarded and unpublished", async () => {
                    const next = await stalePublished();
                    expect((await next.retire("notes/first")).payload).toEqual(invalid);
                    expect((await next.restore("notes/first")).retiredAt).toBeNull();
                    expect((await next.rename("notes/first", "second")).key).toBe("notes/second");
                    expect(await next.discardDraft("notes/second")).toMatchObject({ isDraft: false, payload: invalid });
                    expect(await next.unpublish("notes/second")).toMatchObject({
                        isDraft: true,
                        publishedAt: null,
                        payload: invalid,
                    });
                    expect(await next.get("notes/second", { includeRetired: true })).toBeNull();
                });
                test("an invalid draft can be retired, restored, renamed and unpublished, keeping the draft", async () => {
                    const next = await invalidDraft();
                    expect((await next.retire("notes/first")).payload).toEqual(invalid);
                    expect((await next.restore("notes/first")).isDraft).toBe(true);
                    expect((await next.rename("notes/first", "second")).payload).toEqual(invalid);
                    expect(await next.unpublish("notes/second")).toMatchObject({
                        isDraft: true,
                        publishedAt: null,
                        payload: invalid,
                    });
                });
                test("discarding an invalid draft leaves the valid published document", async () => {
                    const next = await invalidDraft();
                    expect(await next.discardDraft("notes/first")).toMatchObject({ isDraft: false, payload: valid });
                    expect((await next.get("notes/first", { draft: true }))?.payload).toEqual(valid);
                });
                test("a never-published invalid draft can be discarded, retired and restored, not unpublished", async () => {
                    const next = await invalidNeverPublished();
                    await expect(next.unpublish("notes/first")).rejects.toThrow(DocumentStateError);
                    expect(await next.discardDraft("notes/first")).toBeNull();
                    await store.create("note", "first", invalid);
                    expect((await next.retire("notes/first")).payload).toEqual(invalid);
                    expect((await next.restore("notes/first")).payload).toEqual(invalid);
                });
                for (const [state, open] of Object.entries({ stalePublished, invalidDraft, invalidNeverPublished }))
                    test(`a draft write still validates (${state}): invalid throws, valid repairs`, async () => {
                        const next = await open();
                        await expect(next.writeField("notes/first", "title", "B")).rejects.toThrow(ContentValidationError);
                        expect(await next.writeField("notes/first", "tags", ["y"])).toMatchObject({
                            isDraft: true,
                            payload: { title: "A", tags: ["y"] },
                        });
                        expect((await next.get("notes/first", { draft: true }))?.payload).toEqual({ title: "A", tags: ["y"] });
                    });
                test("restoring a valid revision repairs a stale published payload with no draft", async () => {
                    await createPublished("first", valid);
                    await store.writeField("notes/first", "tags", []);
                    await store.publish("notes/first");
                    const [revision] = await store.revisions("notes/first");
                    const next = await tightened();
                    const restored = await next.restoreRevision("notes/first", revision?.id ?? -1);
                    expect(restored).toMatchObject({ isDraft: true, payload: valid });
                    expect((await next.get("notes/first", { draft: true }))?.payload).toEqual(valid);
                });
                test("restoring a valid revision replaces an invalid draft", async () => {
                    const next = await invalidDraft();
                    const [revision] = await next.revisions("notes/first");
                    const restored = await next.restoreRevision("notes/first", revision?.id ?? -1);
                    expect(restored).toMatchObject({ isDraft: true, payload: valid });
                });
                test("restoring a revision that fails the current schema throws and changes nothing", async () => {
                    await createPublished("first", invalid);
                    const [revision] = await store.revisions("notes/first");
                    const next = await tightened();
                    const before = await next.get("notes/first", { draft: true, unvalidated: true });
                    await expect(next.restoreRevision("notes/first", revision?.id ?? -1)).rejects.toThrow(ContentValidationError);
                    expect(await next.get("notes/first", { draft: true, unvalidated: true })).toEqual(before);
                });
                for (const [state, open] of Object.entries({ invalidDraft, invalidNeverPublished }))
                    test(`publish refuses an invalid draft, now and when scheduling (${state})`, async () => {
                        const next = await open();
                        await expect(next.publish("notes/first")).rejects.toThrow(ContentValidationError);
                        await expect(next.publish("notes/first", { at: "2999-01-01T00:00:00.000Z" })).rejects.toThrow(ContentValidationError);
                    });
            });
            describe("a draft write when the published payload cannot be migrated", () => {
                const live = { title: "Live", tags: [] };
                /** Version 2 with no shape change, so a version 1 revision is still valid. `migrate` refuses only `live`. */
                const refusingLive = {
                    ...noteEntry,
                    version: 2,
                    migrate: (_from, payload) => {
                        if (payload.title === live.title)
                            throw new Error("migrate blew up");
                        return payload;
                    },
                };
                const alwaysRefusing = {
                    ...noteEntry,
                    version: 2,
                    migrate: () => {
                        throw new Error("migrate blew up");
                    },
                };
                test("restoreRevision succeeds and the published payload stays as stored", async () => {
                    const earlier = { title: "Earlier", tags: [] };
                    await createPublished("first", earlier);
                    await store.writeField("notes/first", "title", live.title);
                    await store.publish("notes/first");
                    const [revision] = await store.revisions("notes/first");
                    const next = await reopen(registryOf(refusingLive), { onReadIssue: noop });
                    const restored = await next.restoreRevision("notes/first", revision?.id);
                    expect(restored).toMatchObject({ isDraft: true, payload: earlier });
                    expect((await next.get("notes/first"))?.payload).toEqual(live);
                });
                test("restoreRevision of a revision behind the entry's version passes a throwing migrate's error on, writing nothing", async () => {
                    await createPublished("first", live);
                    const [revision] = await store.revisions("notes/first");
                    const next = await reopen(registryOf(alwaysRefusing), { onReadIssue: noop });
                    const before = await next.get("notes/first", { draft: true, unvalidated: true });
                    await expect(next.restoreRevision("notes/first", revision?.id)).rejects.toThrow("migrate blew up");
                    expect(await next.get("notes/first", { draft: true, unvalidated: true })).toEqual(before);
                    expect(await next.revisions("notes/first")).toHaveLength(1);
                });
                test("writeField and arrayOp over a valid draft succeed and the published payload stays as stored", async () => {
                    await createPublished("first", live);
                    await store.writeField("notes/first", "title", "Draft");
                    const next = await reopen(registryOf(refusingLive), { onReadIssue: noop });
                    expect((await next.writeField("notes/first", "title", "Field")).payload).toMatchObject({ title: "Field" });
                    const inserted = await next.arrayOp("notes/first", "tags", { kind: "insert", index: 0, value: "x" });
                    expect(inserted.payload).toEqual({ title: "Field", tags: ["x"] });
                    expect((await next.get("notes/first"))?.payload).toEqual(live);
                });
                test("a write whose own result is invalid is still refused", async () => {
                    await createPublished("first", live);
                    await store.writeField("notes/first", "title", "Draft");
                    const next = await reopen(registryOf(refusingLive), { onReadIssue: noop });
                    await expect(next.writeField("notes/first", "title", "")).rejects.toThrow(ContentValidationError);
                    expect((await next.get("notes/first", { draft: true }))?.payload).toMatchObject({ title: "Draft" });
                });
            });
            describe("publishDue with a due document that fails", () => {
                const first = "2000-01-01T00:00:00.000Z";
                const second = "2000-01-02T00:00:00.000Z";
                const scheduleBoth = async () => {
                    await store.create("note", "bad", { title: "Bad", tags: [] });
                    await store.create("note", "good", { title: "Good", tags: ["x"] });
                    await store.publish("notes/bad", { at: first });
                    await store.publish("notes/good", { at: second });
                    return reopen(registryOf(noteTightened), { onReadIssue: noop });
                };
                test("publishes the others, reports the failure and leaves it scheduled", async () => {
                    const next = await scheduleBoth();
                    const before = await next.get("notes/bad", { draft: true, unvalidated: true });
                    const failures = [];
                    const published = await next.publishDue(undefined, {
                        actor: "cron",
                        onFailure: (key, error) => failures.push([key, error]),
                    });
                    expect(published.map((doc) => doc.key)).toEqual(["notes/good"]);
                    expect(failures).toEqual([["notes/bad", expect.any(ContentValidationError)]]);
                    expect(await next.get("notes/bad", { draft: true, unvalidated: true })).toEqual(before);
                    expect(before?.scheduledAt).toBe(first);
                    expect(await next.get("notes/bad")).toBeNull();
                    expect(await next.revisions("notes/bad")).toEqual([]);
                    expect(await next.revisions("notes/good")).toMatchObject([{ action: "publish", actor: "cron" }]);
                });
                test("retries it on the next run; the repair clears the schedule, so it publishes once scheduled again", async () => {
                    const next = await scheduleBoth();
                    const failures = [];
                    const onFailure = (key) => failures.push(key);
                    await next.publishDue(undefined, { onFailure });
                    expect(await next.publishDue(undefined, { onFailure })).toEqual([]);
                    expect(failures).toEqual(["notes/bad", "notes/bad"]);
                    await next.writeField("notes/bad", "tags", ["fixed"]);
                    expect(await next.publishDue(undefined, { onFailure })).toEqual([]);
                    await next.publish("notes/bad", { at: first });
                    const published = await next.publishDue(undefined, { onFailure });
                    expect(published.map((doc) => doc.key)).toEqual(["notes/bad"]);
                    expect(failures).toHaveLength(2);
                });
            });
        });
        describe("conflicts", () => {
            const attempts = [
                ["writeField", (context) => store.writeField("notes/first", "title", "Stale", context)],
                [
                    "arrayOp",
                    (context) => store.arrayOp("notes/first", "tags", { kind: "insert", index: 0, value: "z" }, context),
                ],
                ["publish", (context) => store.publish("notes/first", context)],
                ["publish with at", (context) => store.publish("notes/first", { ...context, at: "2999-01-01T00:00:00.000Z" })],
                ["unpublish", (context) => store.unpublish("notes/first", context)],
                [
                    "restoreRevision",
                    async (context) => store.restoreRevision("notes/first", (await store.revisions("notes/first"))[0].id, context),
                ],
                ["discardDraft", (context) => store.discardDraft("notes/first", context)],
                ["retire", (context) => store.retire("notes/first", context)],
                ["rename", (context) => store.rename("notes/first", "moved", context)],
            ];
            beforeEach(async () => {
                await createPublished();
                await store.writeField("notes/first", "title", "B");
            });
            const staleTitle = "%s with a stale expectedVersion throws ConflictError and writes nothing";
            test.each(attempts)(staleTitle, async (_methodName, attempt) => {
                const before = await store.get("notes/first", { draft: true });
                const revisionsBefore = await store.revisions("notes/first");
                const stale = (before?.version ?? 0) - 1;
                const failure = await attempt({ expectedVersion: stale, actor: "editor-ada" }).catch((error) => error);
                expect(failure).toBeInstanceOf(ConflictError);
                expect(failure).toMatchObject({ key: "notes/first", expected: stale, actual: before?.version });
                expect(await store.get("notes/first", { draft: true })).toEqual(before);
                expect(await store.revisions("notes/first")).toEqual(revisionsBefore);
                expect(await store.get("notes/moved", { draft: true, includeRetired: true })).toBeNull();
            });
            test("restore with a stale expectedVersion throws ConflictError and stays retired", async () => {
                const retired = await store.retire("notes/first");
                await expect(store.restore("notes/first", { expectedVersion: retired.version - 1 })).rejects.toThrow(ConflictError);
                expect((await store.get("notes/first", { includeRetired: true }))?.retiredAt).not.toBeNull();
                expect((await store.get("notes/first", { includeRetired: true }))?.version).toBe(retired.version);
            });
            test("two editors racing from the same version: the second is refused", async () => {
                const read = await store.get("notes/first", { draft: true });
                const version = read?.version ?? 0;
                await store.writeField("notes/first", "title", "First editor", { expectedVersion: version });
                await expect(store.writeField("notes/first", "title", "Second editor", { expectedVersion: version })).rejects.toThrow(ConflictError);
                expect((await store.get("notes/first", { draft: true }))?.payload).toEqual({ title: "First editor", tags: [] });
            });
        });
    });
}
const contractField = { key: "notes/first", path: "hero" };
const otherField = { key: "notes/second", path: "hero" };
/** A stream of `bytes`, cut in a few chunks so a store sees more than one read. */
function streamOf(bytes) {
    const cut = Math.max(1, Math.ceil(bytes.byteLength / 3));
    let offset = 0;
    return new ReadableStream({
        pull(controller) {
            if (offset >= bytes.byteLength)
                return controller.close();
            controller.enqueue(bytes.slice(offset, offset + cut));
            offset += cut;
        },
    });
}
/** `size` zero bytes in 64 KiB chunks, made as they are read. */
function zeros(size) {
    let left = size;
    return new ReadableStream({
        pull(controller) {
            if (left <= 0)
                return controller.close();
            const chunk = Math.min(left, 64 * 1024);
            left -= chunk;
            controller.enqueue(new Uint8Array(chunk));
        },
    });
}
/** Sends half of `bytes`, then errors. */
function erroringStream(bytes) {
    let sent = false;
    return new ReadableStream({
        pull(controller) {
            if (sent)
                return controller.error(new Error("connection reset"));
            sent = true;
            controller.enqueue(bytes.slice(0, Math.max(1, Math.floor(bytes.byteLength / 2))));
        },
    });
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
export function runMediaStoreContract(name, makeStore, options) {
    const { sample } = options;
    const pollIntervalMs = options.pollIntervalMs ?? 20;
    const maxPolls = options.maxPolls ?? 250;
    const info = (overrides = {}) => ({
        filename: sample.filename,
        type: sample.type,
        size: sample.bytes.byteLength,
        ...overrides,
    });
    const live = () => ({ signal: new AbortController().signal });
    describe(`MediaStore contract: ${name}`, () => {
        let store;
        beforeEach(async () => {
            store = await makeStore();
        });
        /** Polls a job until it is no longer processing. */
        const settle = async (job, field = contractField) => {
            for (let poll = 0; poll < maxPolls; poll++) {
                const state = await store.job?.(job, field);
                if (!state || state.status !== "processing")
                    return state ?? null;
                if (state.progress !== undefined) {
                    expect(state.progress).toBeGreaterThanOrEqual(0);
                    expect(state.progress).toBeLessThanOrEqual(1);
                }
                await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
            }
            throw new Error(`job ${job} still processing after ${maxPolls} polls`);
        };
        /** Uploads the sample and returns the stored media, polling when the store processes asynchronously. */
        const uploadSample = async (file = info()) => {
            const answer = await store.upload(streamOf(sample.bytes), file, contractField, live());
            if (answer.status === "ready")
                return answer.media;
            const state = await settle(answer.job);
            if (state?.status !== "ready")
                throw new Error(`job ${answer.job} did not become ready`);
            return state.media;
        };
        const expectRefusal = async (attempt, codes) => {
            const failure = await Promise.resolve()
                .then(attempt)
                .then(() => undefined, (error) => error);
            expect(failure).toBeInstanceOf(MediaRefusal);
            expect(codes).toContain(failure.code);
        };
        const expectNothingStored = async (before) => {
            if (options.count)
                expect(await options.count()).toBe(before);
        };
        describe("upload", () => {
            test.skipIf(options.processesAsync === true)("the sample answers ready with an id", async () => {
                const answer = await store.upload(streamOf(sample.bytes), info(), contractField, live());
                expect(answer.status).toBe("ready");
                if (answer.status !== "ready")
                    return;
                expect(answer.media.id).toEqual(expect.any(String));
                expect(answer.media.id.length).toBeGreaterThan(0);
            });
            test.skipIf(options.processesAsync !== true)("the sample answers processing with a job id", async () => {
                const answer = await store.upload(streamOf(sample.bytes), info(), contractField, live());
                expect(answer.status).toBe("processing");
                if (answer.status !== "processing")
                    return;
                expect(answer.job).toEqual(expect.any(String));
                if (answer.retryAfterMs !== undefined)
                    expect(answer.retryAfterMs).toBeGreaterThan(0);
            });
            // The handlers refuse to send a render that breaks these rules, so a store that fails here shows no image.
            test("the render has a kind, a src and a positive integer intrinsic size", async () => {
                const { render } = await uploadSample();
                expect(["image", "video"]).toContain(render.kind);
                expect(render.src).toEqual(expect.any(String));
                expect(render.src.length).toBeGreaterThan(0);
                expect(Number.isInteger(render.width) && render.width > 0).toBe(true);
                expect(Number.isInteger(render.height) && render.height > 0).toBe(true);
            });
            test("an undeclared size (null) still uploads", async () => {
                const media = await uploadSample(info({ size: null }));
                expect(media.id.length).toBeGreaterThan(0);
            });
            // A store that answers may still pull, so the handlers leave its body alone until it reads to the end or cancels
            // (they then drain the rest). One that does neither leaves the browser waiting. It may read on after answering.
            test("reads the body to its end or cancels it, by a second after it answers", async () => {
                const seen = { ended: false, cancelled: false };
                let sent = false;
                const body = new ReadableStream({
                    pull(controller) {
                        if (sent) {
                            seen.ended = true;
                            controller.close();
                            return;
                        }
                        sent = true;
                        controller.enqueue(sample.bytes);
                    },
                    cancel() {
                        seen.cancelled = true;
                    },
                }, { highWaterMark: 0 });
                await store.upload(body, info(), contractField, live());
                const until = Date.now() + 1000;
                while (!seen.ended && !seen.cancelled && Date.now() < until)
                    await new Promise((r) => setTimeout(r, 10));
                expect(seen.ended || seen.cancelled).toBe(true);
            });
            test("rejects when the body stream errors, and stores nothing", async () => {
                const before = await options.count?.();
                await expect(store.upload(erroringStream(sample.bytes), info(), contractField, live())).rejects.toBeInstanceOf(Error);
                await expectNothingStored(before);
            });
            test("rejects when the signal is already aborted, and stores nothing", async () => {
                const before = await options.count?.();
                const controller = new AbortController();
                controller.abort();
                const upload = store.upload(streamOf(sample.bytes), info(), contractField, { signal: controller.signal });
                await expect(upload).rejects.toBeInstanceOf(Error);
                await expectNothingStored(before);
            });
            test("rejects when the signal aborts mid-body, and stores nothing", async () => {
                const before = await options.count?.();
                const controller = new AbortController();
                let sent = false;
                // Sends one byte, then aborts and never sends more: only the signal can end the upload.
                const stalled = new ReadableStream({
                    pull(streamController) {
                        if (sent) {
                            controller.abort();
                            return new Promise(() => { });
                        }
                        sent = true;
                        streamController.enqueue(sample.bytes.slice(0, 1));
                    },
                });
                await expect(store.upload(stalled, info(), contractField, { signal: controller.signal })).rejects.toBeInstanceOf(Error);
                await expectNothingStored(before);
            });
            test("bytes that are not a file it takes are refused with a MediaRefusal", async () => {
                const text = new TextEncoder().encode("not an image at all");
                const file = { filename: "notes.txt", type: "text/plain", size: text.byteLength };
                await expectRefusal(() => store.upload(streamOf(text), file, contractField, live()), ["unsupported", "invalid"]);
            });
            test("an untrusted filename with path separators is stored safely or refused", async () => {
                const result = await uploadSample(info({ filename: "../../etc/pass\\wd\u0000.png" })).then((media) => ({ media }), (error) => ({ error }));
                if ("error" in result) {
                    expect(result.error).toBeInstanceOf(MediaRefusal);
                    return;
                }
                const filename = result.media.render.filename;
                if (filename === undefined)
                    return;
                expect(filename).not.toMatch(/[/\\]/);
                expect(filename.includes("\u0000")).toBe(false);
            });
            test.skipIf(options.maxBytes === undefined)("a body past its limit is refused as too_large", async () => {
                const before = await options.count?.();
                const tooLarge = (options.maxBytes ?? 0) + 1;
                await expectRefusal(() => store.upload(zeros(tooLarge), info({ size: null }), contractField, live()), ["too_large"]);
                await expectNothingStored(before);
            });
            test.skipIf(options.maxBytes === undefined)("accept, when present, refuses a declared size past it", async () => {
                if (!store.accept)
                    return;
                const tooLarge = (options.maxBytes ?? 0) + 1;
                await expectRefusal(() => store.accept?.(contractField, info({ size: tooLarge }), {}), ["too_large"]);
            });
        });
        describe("resolve", () => {
            test("returns an uploaded id with its render", async () => {
                const media = await uploadSample();
                const resolved = await store.resolve([media.id]);
                expect(resolved.get(media.id)?.id).toBe(media.id);
                expect(resolved.get(media.id)?.render).toEqual(media.render);
            });
            test("leaves unknown ids out of the map", async () => {
                const media = await uploadSample();
                const resolved = await store.resolve([media.id, "contract-unknown-id"]);
                expect(resolved.has("contract-unknown-id")).toBe(false);
                expect(resolved.has(media.id)).toBe(true);
            });
            test("no ids is an empty map", async () => {
                expect((await store.resolve([])).size).toBe(0);
            });
        });
        describe.skipIf(options.processesAsync !== true)("jobs", () => {
            const startJob = async () => {
                const answer = await store.upload(streamOf(sample.bytes), info(), contractField, live());
                if (answer.status !== "processing")
                    throw new Error("expected processing");
                return answer.job;
            };
            test("the store has job()", () => {
                expect(typeof store.job).toBe("function");
            });
            test("a job becomes ready with media that resolve returns", async () => {
                const state = await settle(await startJob());
                expect(state?.status).toBe("ready");
                if (state?.status !== "ready")
                    return;
                expect((await store.resolve([state.media.id])).get(state.media.id)?.render).toEqual(state.media.render);
            });
            test("a job stays readable for a while after ready", async () => {
                const job = await startJob();
                const first = await settle(job);
                expect(first?.status).toBe("ready");
                expect(await store.job?.(job, contractField)).toEqual(first);
            });
            test("an unknown job reads null", async () => {
                expect(await store.job?.("contract-unknown-job", contractField)).toBeNull();
            });
            test("a job that belongs to another field reads null", async () => {
                const job = await startJob();
                expect(await store.job?.(job, otherField)).toBeNull();
                expect(await store.job?.(job, { key: contractField.key, path: "other" })).toBeNull();
                expect(await store.job?.(job, contractField)).not.toBeNull();
            });
            test("cancelJob of another field's job leaves it running", async () => {
                if (!store.cancelJob)
                    return;
                const job = await startJob();
                await store.cancelJob(job, otherField);
                expect((await settle(job))?.status).toBe("ready");
            });
            test("after cancelJob the job reads null or failed, never ready", async () => {
                if (!store.cancelJob)
                    return;
                const job = await startJob();
                await store.cancelJob(job, contractField);
                const state = await store.job?.(job, contractField);
                expect(state === null || state?.status === "failed").toBe(true);
            });
            test("cancelJob of an unknown job resolves", async () => {
                if (!store.cancelJob)
                    return;
                await expect(store.cancelJob("contract-unknown-job", contractField)).resolves.toBeUndefined();
            });
        });
    });
}
//# sourceMappingURL=contract.js.map