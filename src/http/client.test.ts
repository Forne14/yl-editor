import type Database from "better-sqlite3";
import { beforeEach, describe, expect, expectTypeOf, test } from "vitest";
import { contractRegistry } from "../contract.ts";
import { createSqliteContentStore } from "../sqlite-store.ts";
import { makeTestDb } from "../test-support.ts";
import type { Access, AccessVerdict, ContentStore } from "../types.ts";
import { ContentRequestError, createContentClient, type ContentClient } from "./client.ts";
import { createContentHandlers } from "./handlers.ts";
import type { DocumentForPublishResponse, DocumentResponse, WireDocument } from "./wire-types.ts";

const note = { title: "A", tags: [] as string[] };

let db: Database.Database;
let store: ContentStore;
let client: ContentClient;
let publishVerdict: AccessVerdict;
let editVerdict: AccessVerdict;
let dueVerdict: AccessVerdict;
let seenHeaders: Headers[];
let seenRequests: { method: string; url: string; body: unknown }[];
/** The store's clock: what `publish-due` counts as now. */
let now: string;

beforeEach(() => {
  db = makeTestDb();
  now = "2026-01-01T00:00:00.000Z";
  store = createSqliteContentStore(db, contractRegistry, { clock: () => new Date(now) });
  publishVerdict = { allowed: true };
  editVerdict = { allowed: true };
  dueVerdict = { allowed: true };
  seenHeaders = [];
  seenRequests = [];
  const access: Access = { canEdit: () => editVerdict, canPublish: () => publishVerdict };
  const handlers = createContentHandlers({
    store,
    registry: contractRegistry,
    access,
    locals: () => ({ user: "grace" }),
    actor: (locals) => (locals as { user: string }).user,
    publishDue: { authorize: () => dueVerdict },
  });
  client = createContentClient({
    base: "http://host/api/content/",
    fetch: (input, init) => {
      const request = new Request(input, init);
      seenHeaders.push(request.headers);
      seenRequests.push({
        method: request.method,
        url: request.url,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return handlers.handle(request);
    },
  });
});

describe("content client round trip", () => {
  test("create, edit, publish, rename and read back", async () => {
    const created = await client.create("note", "first", note);
    expect(created).toMatchObject({ key: "notes/first", version: 1 });
    const titled = await client.field("notes/first", "title", "B", { expectedVersion: created.version });
    expect(titled.payload).toEqual({ title: "B", tags: [] });
    const tagged = await client.array("notes/first", "tags", { kind: "insert", index: 0, value: "x" });
    expect(tagged.payload).toEqual({ title: "B", tags: ["x"] });
    const published = await client.publish("notes/first");
    expect(published.isDraft).toBe(false);
    const renamed = await client.rename("notes/first", "second");
    expect(renamed.key).toBe("notes/second");

    const documents = await client.documents(["notes/second", "notes/none"]);
    expect(Object.keys(documents)).toEqual(["notes/second"]);
    expect(documents["notes/second"]?.access).toEqual({ edit: true, publish: true });

    const revisions = await client.revisions("notes/second");
    expect(revisions.map((revision) => [revision.action, revision.actor])).toEqual([
      ["publish", "grace"],
      ["rename", "grace"],
    ]);
  });

  test("retire, restore and discard", async () => {
    await client.create("note", "first", note);
    await client.publish("notes/first");
    expect((await client.retire("notes/first")).retiredAt).not.toBeNull();
    expect((await client.restore("notes/first")).retiredAt).toBeNull();
    await client.field("notes/first", "title", "Draft");
    expect((await client.discard("notes/first"))?.payload).toEqual(note);
    await client.create("note", "draft-only", note);
    expect(await client.discard("notes/draft-only")).toBeNull();
  });

  test("discard of an unpublished document with history needs publish rights too", async () => {
    await client.create("note", "first", note);
    await client.publish("notes/first");
    await client.unpublish("notes/first");
    publishVerdict = { allowed: false, reason: "Publishers only" };
    await expect(client.discard("notes/first")).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
      message: "Publishers only",
    });
    publishVerdict = { allowed: true };
    expect(await client.discard("notes/first")).toBeNull();
  });

  test("an empty key list asks nothing of the server", async () => {
    expect(await client.documents([])).toEqual({});
    expect(seenHeaders).toEqual([]);
  });

  test("a page naming more keys than one request may carry loads them in several, each within the server's limits", async () => {
    // The handlers refuse more than 100 distinct keys in one `GET documents`; a page can render more editable documents.
    const stored: string[] = [];
    for (let index = 0; index < 130; index += 1) stored.push((await store.create("note", `n${index}`, note)).key);
    const missing = Array.from({ length: 120 }, (_, index) => `notes/${"x".repeat(40)}-${index}`);
    const keys = [...stored, ...missing, stored[0] ?? ""];
    seenRequests = [];

    const documents = await client.documents(keys);

    expect(Object.keys(documents).sort()).toEqual([...stored].sort());
    const reads = seenRequests.filter((request) => new URL(request.url).pathname.endsWith("/documents"));
    expect(reads.length).toBeGreaterThan(2);
    for (const read of reads) {
      const url = new URL(read.url);
      expect(url.searchParams.get("keys")?.split(",").length).toBeLessThanOrEqual(100);
      expect(url.search.length).toBeLessThanOrEqual(6000);
    }
  });

  test("every request carries the CSRF header", async () => {
    await client.documents(["notes/none"]);
    await client.create("note", "first", note);
    expect(seenHeaders.map((headers) => headers.get("X-Requested-With"))).toEqual(["yl-editor", "yl-editor"]);
  });

  test("a conflict throws ContentRequestError carrying the current document", async () => {
    await client.create("note", "first", note);
    await client.field("notes/first", "title", "Theirs");
    const failure = await client
      .field("notes/first", "title", "Mine", { expectedVersion: 1 })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ContentRequestError);
    const requestError = failure as ContentRequestError;
    expect(requestError.status).toBe(409);
    expect(requestError.code).toBe("conflict");
    expect(requestError.current).toMatchObject({ version: 2, payload: { title: "Theirs", tags: [] } });
  });

  test("a denial throws forbidden with the reason, validation carries issues", async () => {
    await client.create("note", "first", note);
    publishVerdict = { allowed: false, reason: "Publishers only" };
    await expect(client.publish("notes/first")).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
      message: "Publishers only",
    });
    const invalid = await client.field("notes/first", "title", "").catch((error: unknown) => error);
    expect(invalid).toMatchObject({ status: 422, code: "validation" });
    expect((invalid as ContentRequestError).issues).toBeInstanceOf(Array);
  });

  test("a response without an envelope still throws a ContentRequestError", async () => {
    const bare = createContentClient({ fetch: async () => new Response("Bad gateway", { status: 502 }) });
    await expect(bare.publish("notes/first")).rejects.toMatchObject({ status: 502, code: "internal" });
  });
});

describe("content client publish rule", () => {
  const wip = { title: "W", tags: ["wip"] };

  test("publishCheck posts the key and answers ready or the issues", async () => {
    await client.create("note", "first", note);
    expect(await client.publishCheck("notes/first")).toEqual({ ready: true });
    expect(seenRequests.at(-1)).toMatchObject({
      method: "POST",
      url: "http://host/api/content/publish-check",
      body: { key: "notes/first" },
    });
    await client.create("note", "second", wip);
    expect(await client.publishCheck("notes/second")).toEqual({
      ready: false,
      issues: [{ path: ["tags"], field: "tags", message: "Remove the wip tag before publishing" }],
    });
  });

  test("publishCheck passes its signal to fetch, so the chrome can cancel a stale check", async () => {
    let seen: AbortSignal | null | undefined;
    const spy = createContentClient({
      fetch: async (_input, init) => {
        seen = init?.signal;
        return Response.json({ ready: true });
      },
    });
    const controller = new AbortController();
    await spy.publishCheck("notes/first", { signal: controller.signal });
    expect(seen).toBe(controller.signal);
  });

  test("publishCheck of an unknown document rejects with 404 not_found", async () => {
    await expect(client.publishCheck("notes/none")).rejects.toMatchObject({ status: 404, code: "not_found" });
  });

  test("a publish the rule refuses rejects with rule publish and the issues", async () => {
    await client.create("note", "first", wip);
    await expect(client.publish("notes/first")).rejects.toMatchObject({
      status: 422,
      code: "validation",
      rule: "publish",
      issues: [{ path: ["tags"] }],
    });
  });
});

describe("content client publishPaths", () => {
  test("posts the entries to publish-paths and returns the published view", async () => {
    await client.create("note", "first", note);
    await client.publish("notes/first");
    await client.field("notes/first", "tags", ["y"]);
    const doc = await client.publishPaths("notes/first", [{ path: "title", value: "B" }]);
    expect(seenRequests.at(-1)).toMatchObject({
      method: "POST",
      url: "http://host/api/content/publish-paths",
      body: { key: "notes/first", entries: [{ path: "title", value: "B" }] },
    });
    expect(doc).toMatchObject({ isDraft: false, payload: { title: "B", tags: [] } });
    expect((await store.get("notes/first"))?.payload).toEqual({ title: "B", tags: [] });
    expect((await store.revisions("notes/first")).at(-1)).toMatchObject({ action: "publish", actor: "grace" });
  });

  test("expectedVersion makes a stale write a conflict that publishes nothing", async () => {
    await client.create("note", "first", note);
    await client.publish("notes/first");
    await client.field("notes/first", "title", "B");
    await expect(client.publishPaths("notes/first", [{ path: "title" }], { expectedVersion: 1 })).rejects.toMatchObject(
      {
        status: 409,
        code: "conflict",
      },
    );
    expect((await store.get("notes/first"))?.payload).toEqual(note);
    expect((await client.publishPaths("notes/first", [{ path: "title" }], { expectedVersion: 3 })).isDraft).toBe(false);
  });

  test("a value key holding undefined is refused before the request, never publishing the draft's value", async () => {
    await client.create("note", "first", note);
    await client.publish("notes/first");
    await client.field("notes/first", "title", "Unapproved");
    const sent = seenRequests.length;
    await expect(client.publishPaths("notes/first", [{ path: "title", value: undefined }])).rejects.toThrow(TypeError);
    expect(seenRequests.length).toBe(sent);
    expect((await store.get("notes/first"))?.payload).toEqual(note);
  });

  test("a bare number as the options is refused, as on every write", async () => {
    await expect(client.publishPaths("notes/first", [{ path: "title" }], 3 as never)).rejects.toThrow(TypeError);
    expect(seenRequests).toEqual([]);
  });
});

describe("content client writeFields", () => {
  const entries = [
    { path: "title", value: "B" },
    { path: "tags", value: ["y"] },
  ];

  test("C1: posts every entry in one request to fields and returns the draft view", async () => {
    await client.create("note", "first", note);
    const sent = seenRequests.length;
    const doc = await client.writeFields("notes/first", entries);
    expect(seenRequests.slice(sent)).toHaveLength(1);
    expect(seenRequests.at(-1)).toMatchObject({
      method: "POST",
      url: "http://host/api/content/fields",
      body: { key: "notes/first", entries },
    });
    expect(doc).toMatchObject({ isDraft: true, payload: { title: "B", tags: ["y"] }, version: 2 });
  });

  test("C1: more than 100 entries are one request, and the server refuses it with 400", async () => {
    await client.create("note", "first", note);
    const many = Array.from({ length: 101 }, (_, index) => ({ path: `tags.${index}`, value: "x" }));
    const sent = seenRequests.length;
    await expect(client.writeFields("notes/first", many)).rejects.toMatchObject({ status: 400, code: "bad_request" });
    expect(seenRequests.length).toBe(sent + 1);
  });

  test("C1: expectedVersion makes a stale write a conflict that writes nothing", async () => {
    await client.create("note", "first", note);
    await expect(client.writeFields("notes/first", entries, { expectedVersion: 5 })).rejects.toMatchObject({
      status: 409,
      code: "conflict",
    });
    expect((await store.get("notes/first", { draft: true }))?.payload).toEqual(note);
  });

  test("C1: a value of undefined rejects with a TypeError before any request", async () => {
    const sent = seenRequests.length;
    await expect(client.writeFields("notes/first", [{ path: "title", value: undefined }])).rejects.toThrow(TypeError);
    await expect(client.writeFields("notes/first", [{ path: "title" } as never])).rejects.toThrow(TypeError);
    expect(seenRequests.length).toBe(sent);
  });

  test("C1: a null value is sent", async () => {
    await client.create("note", "first", note);
    await expect(client.writeFields("notes/first", [{ path: "title", value: null }])).rejects.toMatchObject({
      status: 422,
    });
  });

  test("C1: against a store without writeFields it rejects with route_not_found and never calls field", async () => {
    const seen: string[] = [];
    const handlers = createContentHandlers({
      store: { ...store, writeFields: undefined },
      registry: contractRegistry,
      access: { canEdit: () => editVerdict, canPublish: () => publishVerdict },
      locals: () => ({}),
    });
    const bare = createContentClient({
      base: "http://host/api/content/",
      fetch: (input, init) => {
        const request = new Request(input, init);
        seen.push(new URL(request.url).pathname);
        return handlers.handle(request);
      },
    });
    await expect(bare.writeFields("notes/first", entries)).rejects.toMatchObject({
      status: 404,
      code: "route_not_found",
    });
    expect(seen).toEqual(["/api/content/fields"]);
  });
});

describe("content client lifecycle verbs", () => {
  test("document reads one document, draft view, and 404s on an unknown key", async () => {
    await client.create("note", "first", note);
    await client.field("notes/first", "title", "B");
    expect(await client.document("notes/first")).toMatchObject({ key: "notes/first", payload: { title: "B" } });
    expect(seenRequests.at(-1)).toMatchObject({
      method: "GET",
      url: "http://host/api/content/document?key=notes%2Ffirst",
    });
    await expect(client.document("notes/none")).rejects.toMatchObject({ status: 404, code: "not_found" });
    editVerdict = { allowed: false, reason: "Not yours" };
    await expect(client.document("notes/first")).rejects.toMatchObject({ status: 403, message: "Not yours" });
  });

  test("documentForPublish hits the document route and returns the draft beside the published payload", async () => {
    await client.create("note", "first", note);
    expect(await client.documentForPublish("notes/first")).toMatchObject({
      document: { key: "notes/first", payload: note },
      published: { state: "none" },
    });
    await client.publish("notes/first");
    await client.field("notes/first", "title", "B");
    const read = await client.documentForPublish("notes/first");
    expect(seenRequests.at(-1)).toMatchObject({
      method: "GET",
      url: "http://host/api/content/document?key=notes%2Ffirst",
    });
    expect(read.document.payload).toEqual({ title: "B", tags: [] });
    expect(read.published).toEqual({ state: "ok", payload: note });
    expect(await client.document("notes/first")).toEqual(read.document);
    await expect(client.documentForPublish("notes/none")).rejects.toMatchObject({ status: 404, code: "not_found" });
    editVerdict = { allowed: false, reason: "Not yours" };
    await expect(client.documentForPublish("notes/first")).rejects.toMatchObject({ status: 403, message: "Not yours" });
  });

  test("publish with at schedules; without at the body stays { key }", async () => {
    await client.create("note", "first", note);
    const scheduled = await client.publish("notes/first", { at: "2030-01-01T00:00:00Z" });
    expect(scheduled).toMatchObject({ isDraft: true, scheduledAt: "2030-01-01T00:00:00.000Z" });
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first", at: "2030-01-01T00:00:00Z" });
    const invalid = await client.publish("notes/first", { at: "soon" }).catch((error: unknown) => error);
    expect(invalid).toMatchObject({ status: 400, code: "bad_request" });
    expect((await client.publish("notes/first", {})).isDraft).toBe(false);
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first" });
  });

  test("unpublish returns the draft-only document and surfaces state and forbidden errors", async () => {
    await client.create("note", "first", note);
    await expect(client.unpublish("notes/first")).rejects.toMatchObject({ status: 409, code: "state" });
    await client.publish("notes/first");
    publishVerdict = { allowed: false, reason: "Publishers only" };
    await expect(client.unpublish("notes/first")).rejects.toMatchObject({ status: 403, code: "forbidden" });
    publishVerdict = { allowed: true };
    expect(await client.unpublish("notes/first")).toMatchObject({ isDraft: true, publishedAt: null });
  });

  test("restoreRevision copies a revision into the draft and 404s on an unknown revision", async () => {
    await client.create("note", "first", note);
    await client.publish("notes/first");
    await client.field("notes/first", "title", "Later");
    const [revision] = await client.revisions("notes/first");
    const restored = await client.restoreRevision("notes/first", revision?.id ?? -1);
    expect(restored).toMatchObject({ isDraft: true, payload: note });
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first", revisionId: revision?.id });
    await expect(client.restoreRevision("notes/first", 9999)).rejects.toMatchObject({ status: 404 });
    expect((await client.revisions("notes/first")).map((entry) => [entry.action, entry.actor])).toEqual([
      ["publish", "grace"],
      ["restore_revision", "grace"],
    ]);
  });

  test("publishDue publishes what is due by the store's clock, sends an empty body and honours the authorize verdict", async () => {
    await client.create("note", "first", note);
    await client.publish("notes/first", { at: "2030-01-01T00:00:00Z" });
    now = "2031-01-01T00:00:00.000Z";
    dueVerdict = { allowed: false, reason: "Cron only" };
    await expect(client.publishDue()).rejects.toMatchObject({ status: 403, message: "Cron only" });
    dueVerdict = { allowed: true };
    now = "2029-01-01T00:00:00.000Z";
    expect(await client.publishDue()).toEqual({ documents: [], failed: [] });
    expect(seenRequests.at(-1)).toMatchObject({ method: "POST", body: {} });
    now = "2031-01-01T00:00:00.000Z";
    const { documents, failed } = await client.publishDue();
    expect(documents.map((document) => [document.key, document.isDraft])).toEqual([["notes/first", false]]);
    expect(failed).toEqual([]);
    expect(seenRequests.at(-1)?.body).toEqual({});
    expect(await client.publishDue()).toEqual({ documents: [], failed: [] });
  });

  test("publishDue returns the documents that failed beside the ones that published", async () => {
    await client.create("note", "bad", note);
    await client.create("note", "good", note);
    await client.publish("notes/bad", { at: "2030-01-01T00:00:00Z" });
    await client.publish("notes/good", { at: "2030-01-02T00:00:00Z" });
    db.prepare("UPDATE documents SET draft_payload = ? WHERE key = 'notes/bad'").run(JSON.stringify({ title: "" }));
    now = "2031-01-01T00:00:00.000Z";
    const { documents, failed } = await client.publishDue();
    expect(documents.map((document) => document.key)).toEqual(["notes/good"]);
    expect(failed).toEqual([{ key: "notes/bad", code: "validation", message: expect.any(String) }]);
  });
});

describe("content client expectedVersion", () => {
  const conflict = { status: 409, code: "conflict" };
  let stale: number;
  let current: number;

  beforeEach(async () => {
    const created = await client.create("note", "first", note);
    stale = created.version;
    await client.publish("notes/first");
    current = (await client.field("notes/first", "title", "Draft")).version;
  });

  test("publish sends it, alone or with at, and a stale one is a conflict", async () => {
    const failure = await client.publish("notes/first", { expectedVersion: stale }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ContentRequestError);
    expect(failure).toMatchObject({ ...conflict, current: { version: current } });
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first", expectedVersion: stale });
    await expect(
      client.publish("notes/first", { at: "2030-01-01T00:00:00Z", expectedVersion: stale }),
    ).rejects.toMatchObject(conflict);
    expect(seenRequests.at(-1)?.body).toEqual({
      key: "notes/first",
      at: "2030-01-01T00:00:00Z",
      expectedVersion: stale,
    });
    expect((await client.publish("notes/first", { expectedVersion: current })).isDraft).toBe(false);
  });

  test("unpublish sends it, and a stale one is a conflict", async () => {
    await expect(client.unpublish("notes/first", { expectedVersion: stale })).rejects.toMatchObject(conflict);
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first", expectedVersion: stale });
    expect((await client.unpublish("notes/first", { expectedVersion: current })).publishedAt).toBeNull();
  });

  test("restoreRevision sends it, and a stale one is a conflict", async () => {
    const [revision] = await client.revisions("notes/first");
    const revisionId = revision?.id ?? -1;
    await expect(client.restoreRevision("notes/first", revisionId, { expectedVersion: stale })).rejects.toMatchObject(
      conflict,
    );
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first", revisionId, expectedVersion: stale });
    const restored = await client.restoreRevision("notes/first", revisionId, { expectedVersion: current });
    expect(restored.payload).toEqual(note);
  });

  test("discard sends it, and a stale one is a conflict", async () => {
    await expect(client.discard("notes/first", { expectedVersion: stale })).rejects.toMatchObject(conflict);
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first", expectedVersion: stale });
    expect(await client.discard("notes/first", { expectedVersion: current })).toMatchObject({ isDraft: false });
  });

  test("field sends it as an option, and a stale one is a conflict", async () => {
    await expect(client.field("notes/first", "title", "Mine", { expectedVersion: stale })).rejects.toMatchObject(
      conflict,
    );
    expect(seenRequests.at(-1)?.body).toEqual({
      key: "notes/first",
      path: "title",
      value: "Mine",
      expectedVersion: stale,
    });
    const written = await client.field("notes/first", "title", "Mine", { expectedVersion: current });
    expect(written.payload).toMatchObject({ title: "Mine" });
  });

  test("array sends it as an option, and a stale one is a conflict", async () => {
    const op = { kind: "insert", index: 0, value: "x" } as const;
    await expect(client.array("notes/first", "tags", op, { expectedVersion: stale })).rejects.toMatchObject(conflict);
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first", path: "tags", op, expectedVersion: stale });
    expect((await client.array("notes/first", "tags", op, { expectedVersion: current })).payload).toMatchObject({
      tags: ["x"],
    });
  });

  test("retire and restore send it, and a stale one is a conflict", async () => {
    await expect(client.retire("notes/first", { expectedVersion: stale })).rejects.toMatchObject(conflict);
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first", expectedVersion: stale });
    const retired = await client.retire("notes/first", { expectedVersion: current });
    expect(retired.retiredAt).not.toBeNull();
    await expect(client.restore("notes/first", { expectedVersion: current })).rejects.toMatchObject(conflict);
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first", expectedVersion: current });
    expect((await client.restore("notes/first", { expectedVersion: retired.version })).retiredAt).toBeNull();
  });

  test("rename sends it, and a stale one is a conflict", async () => {
    await expect(client.rename("notes/first", "second", { expectedVersion: stale })).rejects.toMatchObject(conflict);
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first", slug: "second", expectedVersion: stale });
    expect((await client.rename("notes/first", "second", { expectedVersion: current })).key).toBe("notes/second");
  });

  test("without options the body carries only what it did before", async () => {
    await client.unpublish("notes/first");
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first" });
    // Unpublished with history: a publisher's discard deletes it (#31, F1).
    expect(await client.discard("notes/first")).toBeNull();
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/first" });
    await client.create("note", "other", note);
    await client.field("notes/other", "title", "B");
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/other", path: "title", value: "B" });
    await client.publish("notes/other");
    await client.retire("notes/other");
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/other" });
    await client.rename("notes/other", "renamed");
    expect(seenRequests.at(-1)?.body).toEqual({ key: "notes/other", slug: "renamed" });
  });

  // The pre-1.0 shape passed `expectedVersion` as a bare number. Destructured as options it would be dropped, and the
  // write would go through with no version check, so an untyped caller on the old shape is refused instead.
  test.each<[string, (version: never) => Promise<unknown>]>([
    ["field", (version) => client.field("notes/first", "title", "X", version)],
    ["array", (version) => client.array("notes/first", "tags", { kind: "insert", index: 0, value: "x" }, version)],
    ["publish", (version) => client.publish("notes/first", version)],
    ["unpublish", (version) => client.unpublish("notes/first", version)],
    ["discard", (version) => client.discard("notes/first", version)],
    ["restoreRevision", (version) => client.restoreRevision("notes/first", 1, version)],
    ["retire", (version) => client.retire("notes/first", version)],
    ["restore", (version) => client.restore("notes/first", version)],
    ["rename", (version) => client.rename("notes/first", "second", version)],
  ])(
    "%s refuses a bare number for its options, naming { expectedVersion }, and sends nothing",
    async (_name, write) => {
      const sent = seenRequests.length;
      await expect(async () => write(current as never)).rejects.toThrow(
        new TypeError(`${_name}: pass { expectedVersion: ${current} } as the options object, not a bare number`),
      );
      expect(seenRequests).toHaveLength(sent);
    },
  );
});

describe("response types", () => {
  test("DocumentResponse is the POST shape; documentForPublish returns its own type", () => {
    expectTypeOf<DocumentResponse>().toEqualTypeOf<{ document: WireDocument }>();
    expectTypeOf<DocumentForPublishResponse>().toEqualTypeOf<{
      document: WireDocument;
      published: { state: "none" } | { state: "ok"; payload: unknown } | { state: "unreadable"; text: string };
    }>();
    expectTypeOf<ContentClient["documentForPublish"]>().returns.resolves.toEqualTypeOf<DocumentForPublishResponse>();
  });

  test("every write takes expectedVersion in one options shape; publishDue takes no now", () => {
    type Options = { expectedVersion?: number } | undefined;
    expectTypeOf<Parameters<ContentClient["field"]>[3]>().toEqualTypeOf<Options>();
    expectTypeOf<Parameters<ContentClient["array"]>[3]>().toEqualTypeOf<Options>();
    expectTypeOf<Parameters<ContentClient["retire"]>[1]>().toEqualTypeOf<Options>();
    expectTypeOf<Parameters<ContentClient["restore"]>[1]>().toEqualTypeOf<Options>();
    expectTypeOf<Parameters<ContentClient["rename"]>[2]>().toEqualTypeOf<Options>();
    expectTypeOf<ContentClient["publishDue"]>().parameters.toEqualTypeOf<[]>();
  });
});
