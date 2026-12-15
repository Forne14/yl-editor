import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { contractRegistry } from "../contract.ts";
import { createSqliteContentStore } from "../sqlite-store.ts";
import { makeTestDb } from "../test-support.ts";
import type { Access, AccessVerdict, ContentStore, DocumentRef, RegistryEntry } from "../types.ts";
import { createContentHandlers, type ChangeEvent, type ContentHandlers } from "./handlers.ts";

const allowed: AccessVerdict = { allowed: true };

/** An Access whose verdicts each test sets, recording every call. */
function fakeAccess() {
  type Verdict = (ref: DocumentRef) => AccessVerdict;
  const verdicts: { edit: Verdict; publish: Verdict } = { edit: () => allowed, publish: () => allowed };
  const calls: { check: "canEdit" | "canPublish"; locals: unknown; ref: DocumentRef }[] = [];
  const access: Access = {
    canEdit: (locals, ref) => {
      calls.push({ check: "canEdit", locals, ref });
      return verdicts.edit(ref);
    },
    canPublish: async (locals, ref) => {
      calls.push({ check: "canPublish", locals, ref });
      return verdicts.publish(ref);
    },
  };
  return { access, verdicts, calls };
}

const baseHeaders = { "X-Requested-With": "yl-editor" };

const post = (route: string, body: unknown, headers: Record<string, string> = baseHeaders) =>
  new Request(`http://host/api/content/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const get = (pathAndQuery: string, headers: Record<string, string> = baseHeaders) =>
  new Request(`http://host/api/content/${pathAndQuery}`, { headers });

const note = { title: "A", tags: [] as string[] };

let db: Database.Database;
let store: ContentStore;
let fake: ReturnType<typeof fakeAccess>;
let events: ChangeEvent[];
let handlers: ContentHandlers;

const session = { user: "ada" };

beforeEach(() => {
  db = makeTestDb();
  store = createSqliteContentStore(db, contractRegistry);
  fake = fakeAccess();
  events = [];
  handlers = createContentHandlers({
    store,
    registry: contractRegistry,
    access: fake.access,
    locals: () => session,
    actor: (locals) => (locals as typeof session).user,
    onChange: (event) => {
      events.push(event);
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function call(request: Request) {
  const response = await handlers.handle(request);
  // Bodies are asserted structurally; a loose type keeps the assertions readable.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { response, status: response.status, body: (await response.json()) as Record<string, any> };
}

describe("routes", () => {
  test("lists every route with its method", () => {
    expect(handlers.routes).toEqual([
      { method: "GET", name: "documents" },
      { method: "GET", name: "document" },
      { method: "GET", name: "revisions" },
      { method: "POST", name: "field" },
      { method: "POST", name: "fields" },
      { method: "POST", name: "array" },
      { method: "POST", name: "publish" },
      { method: "POST", name: "publish-paths" },
      { method: "POST", name: "publish-check" },
      { method: "POST", name: "unpublish" },
      { method: "POST", name: "restore-revision" },
      { method: "POST", name: "publish-due" },
      { method: "POST", name: "discard" },
      { method: "POST", name: "retire" },
      { method: "POST", name: "restore" },
      { method: "POST", name: "rename" },
      { method: "POST", name: "create" },
    ]);
  });

  test("create returns 201 with the document and gates on the body's type and key", async () => {
    const { status, body } = await call(post("create", { type: "note", slug: "first", payload: note }));
    expect(status).toBe(201);
    expect(body.document).toMatchObject({ key: "notes/first", type: "note", isDraft: true, version: 1 });
    expect(fake.calls).toEqual([{ check: "canEdit", locals: session, ref: { type: "note", key: "notes/first" } }]);
  });

  test("documents summarises known keys with access and omits unknown ones", async () => {
    await store.create("note", "first", note);
    await store.create("note", "second", note);
    await store.retire("notes/second");
    const { status, body, response } = await call(get("documents?keys=notes/first,notes/second,notes/none"));
    expect(status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("application/json");
    expect(Object.keys(body.documents)).toEqual(["notes/first", "notes/second"]);
    expect(body.documents["notes/first"]).toEqual({
      key: "notes/first",
      type: "note",
      version: 1,
      isDraft: true,
      draftUpdatedAt: expect.any(String),
      publishedAt: null,
      access: { edit: true, publish: true },
    });
  });

  test("documents rejects more than 100 keys and dedupes before counting", async () => {
    const many = Array.from({ length: 101 }, (_, index) => `notes/k${index}`).join(",");
    const over = await call(get(`documents?keys=${many}`));
    expect(over.status).toBe(400);
    expect(over.body.error.message).toContain("100");
    const dupes = Array.from({ length: 150 }, () => "notes/none").join(",");
    expect((await call(get(`documents?keys=${dupes}`))).status).toBe(200);
  });

  test("documents leaves out a document the caller can neither edit nor publish, as if it were unknown (M2)", async () => {
    await store.create("note", "first", note);
    fake.verdicts.edit = () => ({ allowed: false, reason: "Not yours" });
    fake.verdicts.publish = () => ({ allowed: false, reason: "Not yours" });
    const { status, body } = await call(get("documents?keys=notes/first,notes/none"));
    expect(status).toBe(200);
    expect(body).toEqual({ documents: {} });
  });

  test("documents keeps a live document the caller can't touch, greyed: it is public anyway, and the chrome names why it is locked (M2)", async () => {
    await store.create("note", "live", note);
    await store.publish("notes/live");
    await store.create("note", "gone", note);
    await store.publish("notes/gone");
    await store.retire("notes/gone");
    await store.create("note", "unpublished", note);
    await store.publish("notes/unpublished");
    await store.unpublish("notes/unpublished");
    fake.verdicts.edit = () => ({ allowed: false, reason: "Not yours" });
    fake.verdicts.publish = () => ({ allowed: false, reason: "Not yours" });
    const { body } = await call(get("documents?keys=notes/live,notes/gone,notes/unpublished"));
    expect(Object.keys(body.documents)).toEqual(["notes/live"]);
    expect(body.documents["notes/live"].access).toEqual({ edit: false, publish: false });
  });

  // Live is what a visitor can read, the published view, not `publishedAt`: a row that disagrees with itself (a time,
  // no published payload) is not public, so a caller who may do nothing with it learns nothing about it (M2).
  test("documents leaves out a row with publishedAt set and no published payload from a caller with no verdict (M2)", async () => {
    await store.create("note", "hollow", note);
    await store.publish("notes/hollow");
    await store.writeField("notes/hollow", "title", "Draft");
    db.prepare("UPDATE documents SET published_payload = NULL WHERE key = ?").run("notes/hollow");
    fake.verdicts.edit = () => ({ allowed: false, reason: "Not yours" });
    fake.verdicts.publish = () => ({ allowed: false, reason: "Not yours" });
    const { body } = await call(get("documents?keys=notes/hollow"));
    expect(body).toEqual({ documents: {} });
  });

  test("documents lists a document the caller may only publish, or only edit, with the denied verdict greyed", async () => {
    await store.create("note", "first", note);
    await store.create("note", "second", note);
    fake.verdicts.edit = (ref) => (ref.key === "notes/first" ? { allowed: false, reason: "Not yours" } : allowed);
    fake.verdicts.publish = (ref) => (ref.key === "notes/second" ? { allowed: false, reason: "Not yours" } : allowed);
    const { status, body } = await call(get("documents?keys=notes/first,notes/second"));
    expect(status).toBe(200);
    expect(body.documents["notes/first"].access).toEqual({ edit: false, publish: true });
    expect(body.documents["notes/second"].access).toEqual({ edit: true, publish: false });
  });

  test("field writes the draft and honours expectedVersion", async () => {
    await store.create("note", "first", note);
    const { status, body } = await call(
      post("field", { key: "notes/first", path: "title", value: "B", expectedVersion: 1 }),
    );
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ payload: { title: "B", tags: [] }, version: 2 });
  });

  test("array inserts, moves and removes", async () => {
    await store.create("note", "first", note);
    await call(post("array", { key: "notes/first", path: "tags", op: { kind: "insert", index: 0, value: "x" } }));
    await call(post("array", { key: "notes/first", path: "tags", op: { kind: "insert", index: 1, value: "y" } }));
    const moved = await call(post("array", { key: "notes/first", path: "tags", op: { kind: "move", from: 0, to: 1 } }));
    expect(moved.body.document.payload.tags).toEqual(["y", "x"]);
    const removed = await call(post("array", { key: "notes/first", path: "tags", op: { kind: "remove", index: 0 } }));
    expect(removed.status).toBe(200);
    expect(removed.body.document.payload.tags).toEqual(["x"]);
  });

  test("publish, retire, restore and rename go through canPublish", async () => {
    await store.create("note", "first", note);
    const published = await call(post("publish", { key: "notes/first" }));
    expect(published.body.document).toMatchObject({ isDraft: false, publishedAt: expect.any(String) });
    const retired = await call(post("retire", { key: "notes/first" }));
    expect(retired.body.document.retiredAt).toEqual(expect.any(String));
    const restored = await call(post("restore", { key: "notes/first" }));
    expect(restored.body.document.retiredAt).toBeNull();
    const renamed = await call(post("rename", { key: "notes/first", slug: "renamed" }));
    expect(renamed.status).toBe(200);
    expect(renamed.body.document).toMatchObject({ key: "notes/renamed", previousSlugs: ["first"] });
    expect(fake.calls.map((entry) => entry.check)).toEqual(["canPublish", "canPublish", "canPublish", "canPublish"]);
  });

  test("discard drops the draft of a published document, and returns null for a draft-only one", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    await store.writeField("notes/first", "title", "B");
    const discarded = await call(post("discard", { key: "notes/first" }));
    expect(discarded.status).toBe(200);
    expect(discarded.body.document).toMatchObject({ isDraft: false, payload: note });

    await store.create("note", "second", note);
    const dropped = await call(post("discard", { key: "notes/second" }));
    expect(dropped.status).toBe(200);
    expect(dropped.body).toEqual({ document: null });
    expect(fake.calls.every((entry) => entry.check === "canEdit")).toBe(true);
  });

  test("revisions lists the history with the actor from options.actor", async () => {
    await store.create("note", "first", note);
    await call(post("publish", { key: "notes/first" }));
    const { status, body } = await call(get("revisions?key=notes/first"));
    expect(status).toBe(200);
    expect(body.revisions).toEqual([
      {
        id: expect.any(Number),
        action: "publish",
        slug: "first",
        payload: note,
        payloadVersion: 1,
        actor: "ada",
        createdAt: expect.any(String),
      },
    ]);
  });
});

describe("guards", () => {
  test("refuses a request without X-Requested-With", async () => {
    const { status, body } = await call(post("field", { key: "notes/first", path: "title", value: "B" }, {}));
    expect(status).toBe(403);
    expect(body.error.code).toBe("forbidden");
  });

  test("refuses a cross-site Sec-Fetch-Site", async () => {
    const { status, body } = await call(
      get("documents?keys=notes/first", { ...baseHeaders, "Sec-Fetch-Site": "cross-site" }),
    );
    expect(status).toBe(403);
    expect(body.error.code).toBe("forbidden");
  });

  test("refuses a foreign Origin and accepts the request's own", async () => {
    const foreign = await call(get("documents?keys=a/b", { ...baseHeaders, Origin: "http://evil.example" }));
    expect(foreign.status).toBe(403);
    const own = await call(
      get("documents?keys=a/b", { ...baseHeaders, Origin: "http://host", "Sec-Fetch-Site": "same-origin" }),
    );
    expect(own.status).toBe(200);
  });

  test("sameOrigin: false lets a cross-site caller through but still needs the header", async () => {
    const open = createContentHandlers({
      store,
      registry: contractRegistry,
      access: fake.access,
      locals: () => null,
      sameOrigin: false,
    });
    const crossSite = { ...baseHeaders, "Sec-Fetch-Site": "cross-site", Origin: "http://elsewhere" };
    expect((await open.handle(get("documents?keys=a/b", crossSite))).status).toBe(200);
    expect((await open.handle(get("documents?keys=a/b", {}))).status).toBe(403);
  });

  test("revisions of a document the actor cannot edit is forbidden", async () => {
    await store.create("note", "first", note);
    fake.verdicts.edit = () => ({ allowed: false, reason: "Not yours" });
    const { status, body } = await call(get("revisions?key=notes/first"));
    expect(status).toBe(403);
    expect(body.error).toEqual({ code: "forbidden", message: "Not yours" });
  });

  test("field is forbidden when canEdit denies, with the reason, and nothing is written", async () => {
    await store.create("note", "first", note);
    fake.verdicts.edit = () => ({ allowed: false, reason: "Editors only" });
    const { status, body } = await call(post("field", { key: "notes/first", path: "title", value: "B" }));
    expect(status).toBe(403);
    expect(body.error.message).toBe("Editors only");
    expect((await store.get("notes/first", { draft: true }))?.payload).toEqual(note);
    expect(events).toEqual([]);
  });

  test("publish is forbidden when canPublish denies even though canEdit allows", async () => {
    await store.create("note", "first", note);
    fake.verdicts.publish = () => ({ allowed: false, reason: "Publishers only" });
    const { status, body } = await call(post("publish", { key: "notes/first" }));
    expect(status).toBe(403);
    expect(body.error).toEqual({ code: "forbidden", message: "Publishers only" });
  });

  test("create is forbidden when canEdit denies", async () => {
    fake.verdicts.edit = () => ({ allowed: false, reason: "No new notes" });
    const { status, body } = await call(post("create", { type: "note", slug: "first", payload: note }));
    expect(status).toBe(403);
    expect(body.error.message).toBe("No new notes");
    expect(await store.get("notes/first", { draft: true })).toBeNull();
  });

  test("create checks the slug format before asking canEdit (L4)", async () => {
    fake.verdicts.edit = () => ({ allowed: false, reason: "No new notes" });
    const { status, body } = await call(post("create", { type: "note", slug: "Not A Slug", payload: note }));
    expect([status, body.error.code]).toEqual([400, "slug"]);
    expect(fake.calls).toEqual([]);
  });
});

describe("publish rule on the wire", () => {
  const wip = { title: "W", tags: ["wip"] };
  const ruleIssues = [{ code: "custom", path: ["tags"], message: "Remove the wip tag before publishing" }];

  test("publish answers 422 validation with the issues and rule publish, and writes nothing", async () => {
    await store.create("note", "first", wip);
    const { status, body } = await call(post("publish", { key: "notes/first" }));
    expect(status).toBe(422);
    expect(body.error).toMatchObject({ code: "validation", rule: "publish", issues: ruleIssues });
    expect(await store.get("notes/first")).toBeNull();
    expect(events).toEqual([]);
  });

  test("publish with at, and publish-paths, answer the same 422", async () => {
    await store.create("note", "first", wip);
    const scheduled = await call(post("publish", { key: "notes/first", at: "2999-01-01T00:00:00Z" }));
    expect([scheduled.status, scheduled.body.error.rule]).toEqual([422, "publish"]);
    await store.create("note", "second", note);
    await store.publish("notes/second");
    await store.writeField("notes/second", "tags", ["wip"]);
    const paths = await call(post("publish-paths", { key: "notes/second", entries: [{ path: "tags" }] }));
    expect([paths.status, paths.body.error.rule]).toEqual([422, "publish"]);
  });

  test("a schema failure is a plain 422 validation without rule", async () => {
    await store.create("note", "first", note);
    const { status, body } = await call(post("field", { key: "notes/first", path: "title", value: "" }));
    expect([status, body.error.code, body.error.rule]).toEqual([422, "validation", undefined]);
  });

  describe("publish-check", () => {
    test("answers ready for a draft that passes", async () => {
      await store.create("note", "first", note);
      const { status, body } = await call(post("publish-check", { key: "notes/first" }));
      expect([status, body]).toEqual([200, { ready: true }]);
    });

    test("answers the issues as path and message for a draft that fails, writing nothing", async () => {
      const created = await store.create("note", "first", wip);
      const { status, body } = await call(post("publish-check", { key: "notes/first" }));
      expect(status).toBe(200);
      expect(body).toEqual({
        ready: false,
        issues: [{ path: ["tags"], field: "tags", message: "Remove the wip tag before publishing" }],
      });
      expect((await store.get("notes/first", { draft: true }))?.version).toBe(created.version);
      expect(events).toEqual([]);
    });

    test("is gated by canEdit or canPublish, 403 when neither allows, 404 for an unknown document", async () => {
      await store.create("note", "first", note);
      fake.verdicts.edit = () => ({ allowed: false, reason: "no edit" });
      expect((await call(post("publish-check", { key: "notes/first" }))).status).toBe(200);
      fake.verdicts.edit = () => allowed;
      fake.verdicts.publish = () => ({ allowed: false, reason: "no publish" });
      expect((await call(post("publish-check", { key: "notes/first" }))).status).toBe(200);
      fake.verdicts.edit = () => ({ allowed: false, reason: "no edit" });
      const denied = await call(post("publish-check", { key: "notes/first" }));
      expect([denied.status, denied.body.error.code]).toEqual([403, "forbidden"]);
      const missing = await call(post("publish-check", { key: "notes/none" }));
      expect([missing.status, missing.body.error.code]).toEqual([404, "not_found"]);
    });
  });
});

// Review round 4 of #101 (feat(chrome): publish readiness on the Publish sheet), ruling 2A: the server names the
// field, in the paths.md grammar, keyed wherever a step lands on an item carrying `_key` in the payload it checked.
describe("issue field", () => {
  const member = z.object({ _key: z.string().optional(), name: z.string(), photo: z.string().optional() });
  const teamEntry = (strict: boolean): RegistryEntry => ({
    type: "team",
    collection: "teams",
    schema: z.object({ team: z.array(strict ? member.extend({ name: z.string().min(1) }) : member) }),
    publishSchema: z.any().superRefine((payload, context) => {
      const team = (payload as { team: { photo?: string }[] }).team;
      team.forEach((item, index) => {
        if (!item.photo) context.addIssue({ code: "custom", path: ["team", index, "photo"], message: "Add a photo" });
      });
      if (team.length < 3) context.addIssue({ code: "custom", path: [], message: "Three people at least" });
    }),
  });
  const registryOf = (entry: RegistryEntry) => ({
    entry: (type: string) => (type === entry.type ? entry : undefined),
    byCollection: (collection: string) => (collection === entry.collection ? entry : undefined),
  });
  const crew = { team: [{ _key: "a", name: "Ana" }, { name: "Bo" }] };
  const handlersOver = (teamStore: ContentStore, strict: boolean) =>
    createContentHandlers({
      store: teamStore,
      registry: registryOf(teamEntry(strict)),
      access: fake.access,
      locals: () => session,
      actor: () => "ada",
    });
  const send = async (over: ContentHandlers, request: Request) => {
    const response = await over.handle(request);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };

  test("publish-check names each issue's field: keyed on a keyed item, indexed on another, empty at the root", async () => {
    const teamStore = createSqliteContentStore(db, registryOf(teamEntry(false)));
    await teamStore.create("team", "crew", crew);
    const { body } = await send(handlersOver(teamStore, false), post("publish-check", { key: "teams/crew" }));
    expect(body).toEqual({
      ready: false,
      issues: [
        { path: ["team", 0, "photo"], field: "team[_key=a].photo", message: "Add a photo" },
        { path: ["team", 1, "photo"], field: "team.1.photo", message: "Add a photo" },
        { path: [], field: "", message: "Three people at least" },
      ],
    });
  });

  // Review round 8 of #101 (feat(chrome): publish readiness on the Publish sheet), J3: the route's gate read and the
  // store's validated read are two reads. When a write lands between them, `field` is named from the read whose
  // payload the issues came from, so it never names another item than the issue's path.
  test("publish-check names field from the checked draft when it moved after the route's own read", async () => {
    const teamStore = createSqliteContentStore(db, registryOf(teamEntry(false)));
    await teamStore.create("team", "crew", {
      team: [
        { _key: "a", name: "Ana" },
        { _key: "b", name: "Bo", photo: "p" },
      ],
    });
    // The gate's read saw the version before: the same items, the other way round.
    const moved: ContentStore = {
      ...teamStore,
      get: async (key, options) => {
        const document = await teamStore.get(key, options);
        if (!document || options?.unvalidated !== true) return document;
        const team = (document.payload as { team: unknown[] }).team;
        return { ...document, version: document.version - 1, payload: { team: [...team].reverse() } };
      },
    };
    const { body } = await send(handlersOver(moved, false), post("publish-check", { key: "teams/crew" }));
    expect(body.issues).toEqual([
      { path: ["team", 0, "photo"], field: "team[_key=a].photo", message: "Add a photo" },
      { path: [], field: "", message: "Three people at least" },
    ]);
  });

  test("a draft that fails its own schema still gets keyed fields, from the payload as stored", async () => {
    const loose = createSqliteContentStore(db, registryOf(teamEntry(false)));
    await loose.create("team", "crew", { team: [{ _key: "a", name: "", photo: "p.jpg" }] });
    const strict = createSqliteContentStore(db, registryOf(teamEntry(true)), { onReadIssue: () => {} });
    const { body } = await send(handlersOver(strict, true), post("publish-check", { key: "teams/crew" }));
    expect(body.ready).toBe(false);
    expect(body.issues).toEqual([expect.objectContaining({ path: ["team", 0, "name"], field: "team[_key=a].name" })]);
  });

  // Review round 5: both routes name `field` from the same payload, the stored draft read unvalidated (migrated), which
  // keeps the `_key`s the page's markup is written with even when the schema's item object strips them.
  test("publish-check and a publish refusal name the same keyed field when the schema strips _key", async () => {
    const stripping: RegistryEntry = {
      ...teamEntry(false),
      schema: z.object({ team: z.array(z.object({ name: z.string(), photo: z.string().optional() })) }),
    };
    const loose = createSqliteContentStore(db, registryOf(teamEntry(false)));
    const created = await loose.create("team", "crew", {
      team: [
        { _key: "a", name: "Ana" },
        { _key: "b", name: "Bo", photo: "p" },
      ],
    });
    const strippingStore = createSqliteContentStore(db, registryOf(stripping));
    const over = createContentHandlers({
      store: strippingStore,
      registry: registryOf(stripping),
      access: fake.access,
      locals: () => session,
      actor: () => "ada",
    });
    const checked = await send(over, post("publish-check", { key: "teams/crew" }));
    const refused = await send(over, post("publish", { key: "teams/crew", expectedVersion: created.version }));
    expect([refused.status, refused.body.error.rule]).toEqual([422, "publish"]);
    const fields = (issues: { field?: string }[]) => issues.map((issue) => issue.field);
    expect(fields(checked.body.issues)).toEqual(["team[_key=a].photo", ""]);
    expect(fields(refused.body.error.issues)).toEqual(fields(checked.body.issues));
  });

  test("a publish refused by the rule answers the same fields in its 422 issues", async () => {
    const teamStore = createSqliteContentStore(db, registryOf(teamEntry(false)));
    const created = await teamStore.create("team", "crew", crew);
    const { status, body } = await send(
      handlersOver(teamStore, false),
      post("publish", { key: "teams/crew", expectedVersion: created.version }),
    );
    expect([status, body.error.rule]).toEqual([422, "publish"]);
    expect(body.error.issues.map((issue: { field?: string }) => issue.field)).toEqual([
      "team[_key=a].photo",
      "team.1.photo",
      "",
    ]);
  });

  // Review round 7 of #101, H3: only `expectedVersion` ties the gate's read to the draft the store refused (the same
  // version, or a 409). Without it the draft may have moved in between, so a refusal names no field: `path` only, and
  // the chrome falls back to matching it.
  test("a publish refused without expectedVersion names no field: its issues carry path only", async () => {
    const teamStore = createSqliteContentStore(db, registryOf(teamEntry(false)));
    await teamStore.create("team", "crew", crew);
    const { status, body } = await send(handlersOver(teamStore, false), post("publish", { key: "teams/crew" }));
    expect([status, body.error.rule]).toEqual([422, "publish"]);
    expect(body.error.issues).toEqual([
      { code: "custom", path: ["team", 0, "photo"], message: "Add a photo" },
      { code: "custom", path: ["team", 1, "photo"], message: "Add a photo" },
      { code: "custom", path: [], message: "Three people at least" },
    ]);
  });
});

describe("fields", () => {
  const entries = [
    { path: "title", value: "B" },
    { path: "tags.0", value: "z" },
  ];
  beforeEach(async () => {
    await store.create("note", "first", { title: "A", tags: ["x"] });
    await store.publish("notes/first");
    fake.calls.length = 0;
  });

  test("W1: writes the entries, answers { document } and checks canEdit once", async () => {
    const { status, body } = await call(post("fields", { key: "notes/first", entries }));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: true, payload: { title: "B", tags: ["z"] }, version: 3 });
    expect(fake.calls.map((entry) => entry.check)).toEqual(["canEdit"]);
  });

  test("W3: fires one change event, { action: field, key, document }, with the actor", async () => {
    await call(post("fields", { key: "notes/first", entries }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: "field",
      key: "notes/first",
      actor: "ada",
      document: { payload: { title: "B", tags: ["z"] } },
    });
  });

  test("W3: canEdit denying is 403 and writes nothing", async () => {
    fake.verdicts.edit = () => ({ allowed: false, reason: "Read only" });
    const { status } = await call(post("fields", { key: "notes/first", entries }));
    expect(status).toBe(403);
    expect(events).toEqual([]);
    expect((await store.get("notes/first", { draft: true }))?.isDraft).toBe(false);
  });

  test.each([
    ["no entries", { key: "notes/first", entries: [] }],
    [
      "101 entries",
      { key: "notes/first", entries: Array.from({ length: 101 }, (_, i) => ({ path: `tags.${i}`, value: 1 })) },
    ],
    ["no key", { entries }],
    ["entries that is not a list", { key: "notes/first", entries: { path: "title", value: "B" } }],
    ["an entry without a path", { key: "notes/first", entries: [{ value: "B" }] }],
    ["an entry with a non-string path", { key: "notes/first", entries: [{ path: 3, value: "B" }] }],
    ["an entry without a value", { key: "notes/first", entries: [{ path: "title" }] }],
    ["a bad expectedVersion", { key: "notes/first", entries, expectedVersion: -1 }],
  ])("W1: %s is 400 bad_request and the store is never called", async (_name, body) => {
    const spy = vi.spyOn(store as { writeFields: NonNullable<ContentStore["writeFields"]> }, "writeFields");
    const answer = await call(post("fields", body));
    expect([answer.status, answer.body.error.code]).toEqual([400, "bad_request"]);
    expect(spy).not.toHaveBeenCalled();
  });

  test("W1: a null value is legal", async () => {
    const { status, body } = await call(
      post("fields", { key: "notes/first", entries: [{ path: "title", value: null }] }),
    );
    expect([status, body.error.code]).toEqual([422, "validation"]);
  });

  test("W4: errors map as field's do", async () => {
    const path = await call(post("fields", { key: "notes/first", entries: [{ path: "tags.9", value: "x" }] }));
    expect([path.status, path.body.error.code]).toEqual([400, "path"]);
    const invalid = await call(post("fields", { key: "notes/first", entries: [{ path: "title", value: "" }] }));
    expect([invalid.status, invalid.body.error.code]).toEqual([422, "validation"]);
    const stale = await call(post("fields", { key: "notes/first", entries, expectedVersion: 99 }));
    expect([stale.status, stale.body.error.code]).toEqual([409, "conflict"]);
    expect(stale.body.error.current).toMatchObject({ key: "notes/first" });
    const missing = await call(post("fields", { key: "notes/none", entries }));
    expect(missing.status).toBe(404);
    expect(events).toEqual([]);
  });

  test("W2: it calls the method on the store object, so a class-based store keeps its this", async () => {
    const seen: unknown[] = [];
    const own = Object.assign(Object.create(store) as ContentStore, {
      marker: "mine",
      writeFields(this: { marker: string }, ...args: Parameters<NonNullable<ContentStore["writeFields"]>>) {
        seen.push(this.marker);
        return (store.writeFields as NonNullable<ContentStore["writeFields"]>)(...args);
      },
    });
    const wrapped = createContentHandlers({
      store: own,
      registry: contractRegistry,
      access: fake.access,
      locals: () => session,
    });
    const response = await wrapped.handle(post("fields", { key: "notes/first", entries }));
    expect(response.status).toBe(200);
    expect(seen).toEqual(["mine"]);
  });

  test("W2: a store without writeFields has no route: 404 route_not_found, warned once, and no field fallback", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bare = createContentHandlers({
      store: { ...store, writeFields: undefined },
      registry: contractRegistry,
      access: fake.access,
      locals: () => session,
    });
    expect(bare.routes.map((route) => route.name)).not.toContain("fields");
    for (let round = 0; round < 2; round++) {
      const response = await bare.handle(post("fields", { key: "notes/first", entries }));
      expect(response.status).toBe(404);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("route_not_found");
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("fields");
    expect((await store.get("notes/first", { draft: true }))?.isDraft).toBe(false);
  });
});

describe("publish-paths", () => {
  beforeEach(async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    await store.writeField("notes/first", "tags", ["y"]);
    await store.writeField("notes/first", "title", "B");
    fake.calls.length = 0;
  });

  test("an entry without a value asks canPublish only, answers the published view and notifies a publish", async () => {
    const { status, body } = await call(post("publish-paths", { key: "notes/first", entries: [{ path: "title" }] }));
    expect(status).toBe(200);
    // What went live, never the draft's unpublished tags: a cache rebuild from the change must not serve them.
    const published = { isDraft: false, payload: { title: "B", tags: [] } };
    expect(body.document).toMatchObject(published);
    expect((await store.get("notes/first"))?.payload).toEqual({ title: "B", tags: [] });
    expect(fake.calls.map((entry) => entry.check)).toEqual(["canPublish"]);
    expect(events).toMatchObject([{ action: "publish", key: "notes/first", actor: "ada", document: published }]);
  });

  test("an entry with a value asks canPublish and canEdit; a null value is a value", async () => {
    const { status } = await call(
      post("publish-paths", { key: "notes/first", entries: [{ path: "title", value: "C" }] }),
    );
    expect(status).toBe(200);
    expect(fake.calls.map((entry) => entry.check).sort()).toEqual(["canEdit", "canPublish"]);
    expect((await store.get("notes/first"))?.payload).toEqual({ title: "C", tags: [] });
    const nulled = await call(post("publish-paths", { key: "notes/first", entries: [{ path: "title", value: null }] }));
    expect([nulled.status, nulled.body.error.code]).toEqual([422, "validation"]);
  });

  test("a value without canEdit is forbidden and writes nothing", async () => {
    fake.verdicts.edit = () => ({ allowed: false, reason: "Read only" });
    const { status, body } = await call(
      post("publish-paths", { key: "notes/first", entries: [{ path: "title", value: "C" }] }),
    );
    expect([status, body.error.message]).toEqual([403, "Read only"]);
    expect((await store.get("notes/first"))?.payload).toEqual(note);
    // Without a value it needs no canEdit.
    const without = await call(post("publish-paths", { key: "notes/first", entries: [{ path: "title" }] }));
    expect(without.status).toBe(200);
  });

  test("it is forbidden when canPublish denies, and writes nothing", async () => {
    fake.verdicts.publish = () => ({ allowed: false, reason: "Publishers only" });
    const { status, body } = await call(post("publish-paths", { key: "notes/first", entries: [{ path: "title" }] }));
    expect([status, body.error.code]).toEqual([403, "forbidden"]);
    expect((await store.get("notes/first"))?.payload).toEqual(note);
    expect(events).toEqual([]);
  });

  test("it takes 1 to 100 entries: none or 101 are bad_request, 100 pass the body check", async () => {
    const entry = (index: number) => ({ path: `tags.${index}` });
    const none = await call(post("publish-paths", { key: "notes/first", entries: [] }));
    const many = await call(
      post("publish-paths", { key: "notes/first", entries: Array.from({ length: 101 }, (_, index) => entry(index)) }),
    );
    const limit = await call(
      post("publish-paths", { key: "notes/first", entries: Array.from({ length: 100 }, (_, index) => entry(index)) }),
    );
    expect([none.body.error.code, many.body.error.code]).toEqual(["bad_request", "bad_request"]);
    // The body passed: the store refused the paths themselves (100 entries, tags.1 is not in the draft).
    expect(limit.body.error.code).toBe("path");
  });

  test("a malformed body is bad_request", async () => {
    expect((await call(post("publish-paths", { key: "notes/first" }))).body.error.code).toBe("bad_request");
    expect((await call(post("publish-paths", { key: "notes/first", entries: [{ value: 1 }] }))).body.error.code).toBe(
      "bad_request",
    );
  });

  test("path, state, conflict and unknown-key refusals map to their codes", async () => {
    const dup = await call(
      post("publish-paths", { key: "notes/first", entries: [{ path: "title" }, { path: "title" }] }),
    );
    expect([dup.status, dup.body.error.code]).toEqual([400, "path"]);
    const stale = await call(
      post("publish-paths", { key: "notes/first", entries: [{ path: "title" }], expectedVersion: 1 }),
    );
    expect([stale.status, stale.body.error.code]).toEqual([409, "conflict"]);
    await store.create("note", "fresh", note);
    const never = await call(post("publish-paths", { key: "notes/fresh", entries: [{ path: "title" }] }));
    expect([never.status, never.body.error.code]).toEqual([409, "state"]);
    const missing = await call(post("publish-paths", { key: "notes/none", entries: [{ path: "title" }] }));
    expect(missing.status).toBe(404);
    expect(events).toEqual([]);
  });
});

describe("errors", () => {
  test("an unknown key is 404 before any access check", async () => {
    const { status, body } = await call(post("field", { key: "notes/none", path: "title", value: "B" }));
    expect(status).toBe(404);
    expect(body.error.code).toBe("not_found");
    expect(fake.calls).toEqual([]);
  });

  test("a stale expectedVersion is 409 carrying the current document", async () => {
    await store.create("note", "first", note);
    await store.writeField("notes/first", "title", "Theirs");
    const { status, body } = await call(
      post("field", { key: "notes/first", path: "title", value: "Mine", expectedVersion: 1 }),
    );
    expect(status).toBe(409);
    expect(body.error.code).toBe("conflict");
    expect(body.error.current).toMatchObject({
      key: "notes/first",
      version: 2,
      payload: { title: "Theirs", tags: [] },
    });
  });

  test("a payload that breaks the schema is 422 with issues", async () => {
    await store.create("note", "first", note);
    const { status, body } = await call(post("field", { key: "notes/first", path: "title", value: "" }));
    expect(status).toBe(422);
    expect(body.error.code).toBe("validation");
    expect(body.error.issues).toEqual([expect.objectContaining({ path: ["title"] })]);
  });

  test("create of an unknown type is 422", async () => {
    const { status, body } = await call(post("create", { type: "poem", slug: "first", payload: {} }));
    expect(status).toBe(422);
    expect(body.error).toMatchObject({ code: "validation", message: "Unknown document type" });
    expect(fake.calls).toEqual([]);
  });

  test("a bad path is 400 path, an invalid slug is 400 slug, a retired write is 409 state", async () => {
    await store.create("note", "first", note);
    const badPath = await call(post("field", { key: "notes/first", path: "meta.title", value: "x" }));
    expect([badPath.status, badPath.body.error.code]).toEqual([400, "path"]);
    const badSlug = await call(post("rename", { key: "notes/first", slug: "Not A Slug" }));
    expect([badSlug.status, badSlug.body.error.code]).toEqual([400, "slug"]);
    await store.retire("notes/first");
    const retired = await call(post("retire", { key: "notes/first" }));
    expect([retired.status, retired.body.error.code]).toEqual([409, "state"]);
  });

  test("a body that is not JSON is 400 bad_request", async () => {
    const { status, body } = await call(post("field", "{not json"));
    expect(status).toBe(400);
    expect(body.error.code).toBe("bad_request");
  });

  test("a body that fails the request schema is 400 with issues", async () => {
    const { status, body } = await call(post("array", { key: "notes/first", path: "tags", op: { kind: "shuffle" } }));
    expect(status).toBe(400);
    expect(body.error.code).toBe("bad_request");
    expect(body.error.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: ["op", "kind"] })]));
  });

  test("a missing query parameter is 400", async () => {
    const { status, body } = await call(get("revisions"));
    expect(status).toBe(400);
    expect(body.error.issues).toBeDefined();
  });

  test("the wrong method is 405 method_not_allowed with Allow", async () => {
    const { status, response, body } = await call(get("field"));
    expect(status).toBe(405);
    expect(body.error).toEqual({ code: "method_not_allowed", message: "Method GET not allowed" });
    expect(response.headers.get("Allow")).toBe("POST");
    const documents = await call(post("documents", {}));
    expect(documents.response.headers.get("Allow")).toBe("GET");
  });

  test("an unknown route, or a path outside base, is 404", async () => {
    expect((await call(post("explode", {}))).body.error.code).toBe("route_not_found");
    expect((await call(get("toString"))).status).toBe(404);
    expect((await handlers.handle(new Request("http://host/other/field", { method: "POST" }))).status).toBe(404);
  });

  test("an unexpected store error is 500 without leaking its message", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken: ContentStore = {
      ...store,
      writeField: async () => {
        throw new Error("disk on fire at /var/secret.db");
      },
    };
    await store.create("note", "first", note);
    const handlersOverBroken = createContentHandlers({
      store: broken,
      registry: contractRegistry,
      access: fake.access,
      locals: () => null,
    });
    const response = await handlersOverBroken.handle(post("field", { key: "notes/first", path: "title", value: "B" }));
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: { code: "internal", message: "Internal error" } });
    expect(text).not.toContain("secret");
    expect(logged).toHaveBeenCalled();
  });
});

describe("custom base", () => {
  test("routes under the configured base, trailing slash tolerated", async () => {
    const mounted = createContentHandlers({
      store,
      registry: contractRegistry,
      access: fake.access,
      locals: () => null,
      base: "/cms/",
    });
    const request = new Request("http://host/cms/documents?keys=notes/none", { headers: baseHeaders });
    expect((await mounted.handle(request)).status).toBe(200);
    expect((await mounted.handle(get("documents?keys=notes/none"))).status).toBe(404);
  });
});

describe("onChange", () => {
  test("a slow onChange does not delay the write response", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const called = vi.fn();
    const slow = createContentHandlers({
      store,
      registry: contractRegistry,
      access: fake.access,
      locals: () => null,
      onChange: async (event) => {
        called(event.action);
        await gate;
      },
    });
    const response = await slow.handle(post("create", { type: "note", slug: "first", payload: note }));
    expect(response.status).toBe(201);
    await Promise.resolve();
    expect(called).toHaveBeenCalledWith("create");
    release();
  });

  test("fires after each write with the action, key, document and actor", async () => {
    await call(post("create", { type: "note", slug: "first", payload: note }));
    await call(post("field", { key: "notes/first", path: "title", value: "B" }));
    await call(post("publish", { key: "notes/first" }));
    expect(events.map((event) => [event.action, event.key, event.actor])).toEqual([
      ["create", "notes/first", "ada"],
      ["field", "notes/first", "ada"],
      ["publish", "notes/first", "ada"],
    ]);
    expect(events[1]?.document).toMatchObject({ payload: { title: "B" } });
  });

  test("a failing onChange is logged and the write still succeeds", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const noisy = createContentHandlers({
      store,
      registry: contractRegistry,
      access: fake.access,
      locals: () => null,
      onChange: () => {
        throw new Error("log down");
      },
    });
    const response = await noisy.handle(post("create", { type: "note", slug: "first", payload: note }));
    expect(response.status).toBe(201);
    expect(logged).toHaveBeenCalled();
  });

  test("reads do not fire onChange", async () => {
    await store.create("note", "first", note);
    await call(get("documents?keys=notes/first"));
    await call(get("revisions?key=notes/first"));
    expect(events).toEqual([]);
  });
});

describe("document", () => {
  test("returns the draft view, retired included, gated by canEdit", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    await store.writeField("notes/first", "title", "Draft");
    await store.retire("notes/first");
    const { status, body } = await call(get("document?key=notes/first"));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({
      key: "notes/first",
      isDraft: true,
      payload: { title: "Draft", tags: [] },
      retiredAt: expect.any(String),
    });
    expect(fake.calls).toEqual([{ check: "canEdit", locals: session, ref: { type: "note", key: "notes/first" } }]);
    expect(events).toEqual([]);
  });

  test("an unknown key is 404 before any verdict, a denial is 403, a missing key is 400", async () => {
    const missing = await call(get("document?key=notes/none"));
    expect([missing.status, missing.body.error.code]).toEqual([404, "not_found"]);
    expect(fake.calls).toEqual([]);

    await store.create("note", "first", note);
    fake.verdicts.edit = () => ({ allowed: false, reason: "Not yours" });
    const denied = await call(get("document?key=notes/first"));
    expect(denied.status).toBe(403);
    expect(denied.body.error).toEqual({ code: "forbidden", message: "Not yours" });

    const malformed = await call(get("document"));
    expect([malformed.status, malformed.body.error.code]).toEqual([400, "bad_request"]);
    expect((await call(post("document", {}))).status).toBe(405);
  });
});

describe("document published", () => {
  const read = async () => {
    const { status, body } = await call(get("document?key=notes/first"));
    expect(status).toBe(200);
    return body;
  };
  /** Fails `note`'s schema: `title` must be non-empty. */
  const stale = { title: "", tags: [] as string[] };
  const corrupt = (column: "published_payload" | "draft_payload") =>
    db.prepare(`UPDATE documents SET ${column} = ? WHERE key = 'notes/first'`).run(JSON.stringify(stale));

  beforeEach(() => {
    // The store reports a stale payload this way; the route must not depend on it.
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  test("published with a draft: the draft is the document and the live payload sits beside it", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    await store.writeField("notes/first", "title", "Draft");
    const body = await read();
    expect(body.document).toMatchObject({ isDraft: true, payload: { title: "Draft", tags: [] } });
    expect(body.published).toEqual({ state: "ok", payload: note });
  });

  test("published with no draft: both sides are the live payload", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    const body = await read();
    expect(body.document).toMatchObject({ isDraft: false, payload: note });
    expect(body.published).toEqual({ state: "ok", payload: note });
  });

  test("never published: null", async () => {
    await store.create("note", "first", note);
    const body = await read();
    expect(body.document).toMatchObject({ isDraft: true, publishedAt: null, payload: note });
    expect(body.published).toEqual({ state: "none" });
  });

  test("unpublished: null, and the content stays as the draft", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    await store.unpublish("notes/first");
    const body = await read();
    expect(body.document).toMatchObject({ isDraft: true, publishedAt: null, payload: note });
    expect(body.published).toEqual({ state: "none" });
  });

  test("retired: the published payload it still holds, with or without a draft", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    await store.retire("notes/first");
    expect((await read()).published).toEqual({ state: "ok", payload: note });
    await store.writeField("notes/first", "title", "Draft");
    const body = await read();
    expect(body.document).toMatchObject({ retiredAt: expect.any(String), payload: { title: "Draft", tags: [] } });
    expect(body.published).toEqual({ state: "ok", payload: note });
  });

  test("retired and never published: null", async () => {
    await store.create("note", "first", note);
    await store.retire("notes/first");
    expect((await read()).published).toEqual({ state: "none" });
  });

  test("a published payload failing the schema is served beside a valid draft", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    await store.writeField("notes/first", "title", "Draft");
    corrupt("published_payload");
    const body = await read();
    expect(body.document).toMatchObject({ isDraft: true, payload: { title: "Draft", tags: [] } });
    expect(body.published).toEqual({ state: "ok", payload: stale });
  });

  test.each([false, true])(
    "a published payload failing the schema with no draft does not fail the route (retired: %s)",
    async (retired) => {
      await store.create("note", "first", note);
      await store.publish("notes/first");
      if (retired) await store.retire("notes/first");
      corrupt("published_payload");
      const body = await read();
      expect(body.document).toMatchObject({ isDraft: false, payload: stale, publishedAt: expect.any(String) });
      expect(body.published).toEqual({ state: "ok", payload: stale });
    },
  );

  test("a draft failing the schema is still reported, not hidden behind the published view", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    await store.writeField("notes/first", "title", "Draft");
    corrupt("draft_payload");
    const { status, body } = await call(get("document?key=notes/first"));
    expect([status, body.error.code]).toEqual([422, "validation"]);
  });

  test("the verdict gates every path, and is asked about the stored row once", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    corrupt("published_payload");
    fake.verdicts.edit = () => ({ allowed: false, reason: "Not yours" });
    const { status, body } = await call(get("document?key=notes/first"));
    expect(status).toBe(403);
    expect(body).toEqual({ error: { code: "forbidden", message: "Not yours" } });
    expect(fake.calls).toEqual([{ check: "canEdit", locals: session, ref: { type: "note", key: "notes/first" } }]);
  });
});

describe("document with a published payload that cannot be read", () => {
  const malformed = "{not json";
  const live = { title: "Live", tags: [] as string[] };

  /** The shipped schema's CHECK refuses malformed JSON, so a damaged row has to bypass it. */
  const corruptColumn = (column: "published_payload" | "draft_payload") => {
    db.pragma("ignore_check_constraints = ON");
    db.prepare(`UPDATE documents SET ${column} = ? WHERE key = 'notes/first'`).run(malformed);
    db.pragma("ignore_check_constraints = OFF");
  };
  const corruptPublished = () => corruptColumn("published_payload");
  const publishLive = async () => {
    await store.create("note", "first", live);
    await store.publish("notes/first");
  };

  /** Handlers over a store at version 2 with this `migrate`, so version 1 rows run it. */
  const migrating = (migrate: NonNullable<RegistryEntry["migrate"]>) => {
    const entry: RegistryEntry = { ...(contractRegistry.entry("note") as RegistryEntry), version: 2, migrate };
    const registry = { entry: () => entry, byCollection: () => entry, entries: () => [entry] };
    return createContentHandlers({
      store: createSqliteContentStore(db, registry),
      registry,
      access: fake.access,
      locals: () => session,
    });
  };
  const blowUp = () => {
    throw new Error("migrate blew up");
  };
  const readWith = async (over: ContentHandlers) => {
    const response = await over.handle(get("document?key=notes/first"));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  test.each([false, true])(
    "malformed JSON with no draft answers the stored text on both sides, never null (retired: %s)",
    async (retired) => {
      await publishLive();
      if (retired) await store.retire("notes/first");
      corruptPublished();
      const { status, body } = await call(get("document?key=notes/first"));
      expect(status).toBe(200);
      expect(body.document).toMatchObject({ isDraft: false, payload: malformed, publishedAt: expect.any(String) });
      expect(body.published).toEqual({ state: "unreadable", text: malformed });
    },
  );

  test("malformed JSON beside a valid draft answers the draft and the stored text", async () => {
    await publishLive();
    await store.writeField("notes/first", "title", "Draft");
    corruptPublished();
    const { status, body } = await call(get("document?key=notes/first"));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: true, payload: { title: "Draft", tags: [] } });
    expect(body.published).toEqual({ state: "unreadable", text: malformed });
  });

  test("a JSON null in the published column is a published null payload, not never published", async () => {
    await publishLive();
    db.prepare("UPDATE documents SET published_payload = 'null' WHERE key = 'notes/first'").run();
    const { status, body } = await call(get("document?key=notes/first"));
    expect(status).toBe(200);
    expect(body.published).toEqual({ state: "ok", payload: null });
  });

  // A published payload the validated read could not produce is never `ok`: the publish sheet would diff an
  // unmigrated payload against a migrated draft. It is `unreadable`, with the payload as stored, as JSON.
  test("a migrate that throws with no draft answers the stored payload, published as unreadable", async () => {
    await publishLive();
    const { status, body } = await readWith(migrating(blowUp));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: false, payload: live, publishedAt: expect.any(String) });
    expect(body.published).toEqual({ state: "unreadable", text: JSON.stringify(live) });
  });

  test("a migrate that throws only on the published payload answers the valid draft beside it", async () => {
    await publishLive();
    await store.writeField("notes/first", "title", "Draft");
    const { status, body } = await readWith(
      migrating((_from, payload) => ((payload as { title: string }).title === live.title ? blowUp() : payload)),
    );
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: true, payload: { title: "Draft", tags: [] } });
    expect(body.published).toEqual({ state: "unreadable", text: JSON.stringify(live) });
  });

  test("a migrate that throws on every payload answers the draft as stored", async () => {
    await publishLive();
    await store.writeField("notes/first", "title", "Draft");
    const { status, body } = await readWith(migrating(blowUp));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: true, payload: { title: "Draft", tags: [] } });
    expect(body.published).toEqual({ state: "unreadable", text: JSON.stringify(live) });
  });

  test("a draft failing its schema is 422 even beside malformed published JSON", async () => {
    await publishLive();
    await store.writeField("notes/first", "title", "Draft");
    corruptPublished();
    db.prepare("UPDATE documents SET draft_payload = ? WHERE key = 'notes/first'").run(JSON.stringify({ title: "" }));
    const { status, body } = await call(get("document?key=notes/first"));
    expect([status, body.error.code]).toEqual([422, "validation"]);
  });

  test("a malformed draft is 422", async () => {
    await publishLive();
    await store.writeField("notes/first", "title", "Draft");
    corruptColumn("draft_payload");
    const { status, body } = await call(get("document?key=notes/first"));
    expect([status, body.error.code]).toEqual([422, "validation"]);
  });

  test("a store failing past the gate is 500 and leaks nothing", async () => {
    await publishLive();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let reads = 0;
    const failing: ContentStore = {
      ...store,
      get: async (key, opts) => {
        reads += 1;
        if (reads === 1) return store.get(key, opts);
        throw new Error("disk on fire at /var/secret.db");
      },
    };
    const response = await createContentHandlers({
      store: failing,
      registry: contractRegistry,
      access: fake.access,
      locals: () => session,
    }).handle(get("document?key=notes/first"));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: "internal", message: "Internal error" } });
  });

  test("a store failing only on the published read is 500 and leaks nothing", async () => {
    await publishLive();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing: ContentStore = {
      ...store,
      get: async (key, opts) => {
        if (opts?.draft === false) throw new Error("disk on fire at /var/secret.db");
        return store.get(key, opts);
      },
    };
    const response = await createContentHandlers({
      store: failing,
      registry: contractRegistry,
      access: fake.access,
      locals: () => session,
    }).handle(get("document?key=notes/first"));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: "internal", message: "Internal error" } });
  });

  describe("writes", () => {
    test.each(["malformed", "migrate"] as const)("restore-revision of a valid revision is 200 (%s)", async (damage) => {
      await publishLive();
      const [revision] = await store.revisions("notes/first");
      if (damage === "malformed") corruptPublished();
      // A revision behind the version is migrated first (#86), so this one is stamped current: only the published
      // payload meets the throwing migrate.
      else db.prepare("UPDATE revisions SET payload_version = 2").run();
      const over = damage === "migrate" ? migrating(blowUp) : handlers;
      const response = await over.handle(post("restore-revision", { key: "notes/first", revisionId: revision?.id }));
      expect(response.status).toBe(200);
      expect(((await response.json()) as { document: unknown }).document).toMatchObject({
        isDraft: true,
        payload: live,
      });
      if (damage === "malformed")
        expect((await call(get("document?key=notes/first"))).body.published).toEqual({
          state: "unreadable",
          text: malformed,
        });
    });

    test("field with no draft has nothing to edit: 422 on malformed JSON, 500 when migrate throws", async () => {
      await publishLive();
      const body = { key: "notes/first", path: "title", value: "Field" };
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const throwing = await migrating(blowUp).handle(post("field", body));
      expect(throwing.status).toBe(500);
      expect(await throwing.json()).toEqual({ error: { code: "internal", message: "Internal error" } });
      corruptPublished();
      const unparseable = await call(post("field", body));
      expect([unparseable.status, unparseable.body.error.code]).toEqual([422, "validation"]);
    });

    test("restore-revision of a revision failing the schema is still 422", async () => {
      await publishLive();
      const [revision] = await store.revisions("notes/first");
      corruptPublished();
      db.prepare("UPDATE revisions SET payload = ? WHERE id = ?").run(JSON.stringify({ title: "" }), revision?.id);
      const { status, body } = await call(post("restore-revision", { key: "notes/first", revisionId: revision?.id }));
      expect([status, body.error.code]).toEqual([422, "validation"]);
    });

    test("field and array over a valid draft are 200 beside malformed published JSON; an invalid result is 422", async () => {
      await publishLive();
      await store.writeField("notes/first", "title", "Draft");
      corruptPublished();
      expect((await call(post("field", { key: "notes/first", path: "title", value: "Field" }))).status).toBe(200);
      const array = await call(
        post("array", { key: "notes/first", path: "tags", op: { kind: "insert", index: 0, value: "x" } }),
      );
      expect(array.status).toBe(200);
      const invalid = await call(post("field", { key: "notes/first", path: "title", value: "" }));
      expect([invalid.status, invalid.body.error.code]).toEqual([422, "validation"]);
    });
  });
});

describe("documents with a payload failing its schema", () => {
  /** Fails `note`'s schema: `title` must be non-empty. */
  const stale = JSON.stringify({ title: "", tags: [] as string[] });
  const corrupt = (key: string, column: "published_payload" | "draft_payload") =>
    db.prepare(`UPDATE documents SET ${column} = ? WHERE key = ?`).run(stale, key);

  beforeEach(async () => {
    // The store reports a stale payload this way; the route must not depend on it.
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await store.create("note", "first", note);
    await store.publish("notes/first");
    await store.create("note", "second", note);
  });

  test.each([false, true])(
    "a stale published payload with no draft is summarised, beside the healthy documents (retired: %s)",
    async (retired) => {
      if (retired) await store.retire("notes/first");
      corrupt("notes/first", "published_payload");
      const { status, body } = await call(get("documents?keys=notes/first,notes/second,notes/none"));
      expect(status).toBe(200);
      expect(Object.keys(body.documents).sort()).toEqual(["notes/first", "notes/second"]);
      expect(body.documents["notes/first"]).toEqual({
        key: "notes/first",
        type: "note",
        version: expect.any(Number),
        isDraft: false,
        draftUpdatedAt: null,
        publishedAt: expect.any(String),
        access: { edit: true, publish: true },
      });
      expect(body.documents["notes/second"]).toMatchObject({ isDraft: true });
    },
  );

  test("verdicts are still asked for each document, the stale one included", async () => {
    corrupt("notes/first", "published_payload");
    fake.verdicts.edit = (ref) => (ref.key === "notes/first" ? { allowed: false, reason: "Not yours" } : allowed);
    const { status, body } = await call(get("documents?keys=notes/first,notes/second"));
    expect(status).toBe(200);
    expect(body.documents["notes/first"].access).toEqual({ edit: false, publish: true });
    expect(body.documents["notes/second"].access).toEqual({ edit: true, publish: true });
    for (const key of ["notes/first", "notes/second"])
      for (const check of ["canEdit", "canPublish"])
        expect(fake.calls).toContainEqual({ check, locals: session, ref: { type: "note", key } });
  });

  test("a draft failing its schema is summarised beside the healthy documents", async () => {
    await store.writeField("notes/first", "title", "Draft");
    corrupt("notes/first", "draft_payload");
    corrupt("notes/second", "draft_payload");
    await store.create("note", "third", note);
    const { status, body } = await call(get("documents?keys=notes/first,notes/second,notes/third"));
    expect(status).toBe(200);
    expect(body.documents["notes/first"]).toMatchObject({ isDraft: true, publishedAt: expect.any(String) });
    expect(body.documents["notes/second"]).toMatchObject({ isDraft: true, publishedAt: null });
    expect(body.documents["notes/third"]).toMatchObject({ isDraft: true, access: { edit: true, publish: true } });
  });
});

describe.each([
  { state: "stale published with no draft", published: true, draft: false },
  { state: "invalid draft over a published payload", published: true, draft: true },
  { state: "invalid draft, unpublished", published: false, draft: true },
] as const)("repairing a document: $state", ({ published, draft }) => {
  /** Fails `note`'s schema through `tags`, so `tags` is what a repair writes. */
  const invalid = { title: "A", tags: [1] };
  const key = "notes/first";
  const corruptColumn = draft ? "draft_payload" : "published_payload";
  const strictRead = () => store.get(key, { draft: true, includeRetired: true });
  const storedRow = () => db.prepare("SELECT * FROM documents WHERE key = ?").get(key);
  let revisionId: number;

  beforeEach(async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await store.create("note", "first", note);
    await store.publish(key);
    revisionId = (await store.revisions(key))[0]?.id ?? -1;
    if (!published) await store.unpublish(key);
    else if (draft) await store.writeField(key, "title", "Draft");
    db.prepare(`UPDATE documents SET ${corruptColumn} = ? WHERE key = ?`).run(JSON.stringify(invalid), key);
    fake.calls.length = 0;
  });

  test("the strict read really does fail", async () => {
    await expect(strictRead()).rejects.toThrow();
  });

  test("GET documents summarises it", async () => {
    const { status, body } = await call(get(`documents?keys=${key}`));
    expect(status).toBe(200);
    expect(body.documents[key]).toMatchObject({ key, type: "note", isDraft: draft });
  });

  test("GET revisions lists its history", async () => {
    const { status, body } = await call(get(`revisions?key=${key}`));
    expect(status).toBe(200);
    expect(body.revisions[0]).toMatchObject({ id: revisionId, action: "publish" });
  });

  test("restore-revision with a valid revision leaves a valid draft", async () => {
    const { status, body } = await call(post("restore-revision", { key, revisionId }));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: true, payload: note });
    expect((await strictRead())?.payload).toEqual(note);
  });

  test("discard drops the draft, or deletes the document when nothing is published", async () => {
    const { status, body } = await call(post("discard", { key }));
    expect(status).toBe(200);
    if (!published) {
      // Published once, then unpublished: a publisher's discard deletes it, history included (#31, F1).
      expect(body).toEqual({ document: null });
      expect(storedRow()).toBeUndefined();
      return;
    }
    if (draft) {
      expect(body.document).toMatchObject({ isDraft: false, payload: note });
      expect((await strictRead())?.payload).toEqual(note);
    } else {
      // Nothing to drop: the stale published payload stays, still served as stored.
      expect(body.document).toMatchObject({ isDraft: false, payload: invalid });
    }
  });

  test("unpublish moves the stored payloads, or is a state error with nothing published", async () => {
    const { status, body } = await call(post("unpublish", { key }));
    if (!published) {
      expect([status, body.error.code]).toEqual([409, "state"]);
      return;
    }
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: true, publishedAt: null, payload: invalid });
    expect(await store.get(key, { includeRetired: true })).toBeNull();
  });

  test("retire, restore and rename need no validation", async () => {
    const retired = await call(post("retire", { key }));
    expect(retired.status).toBe(200);
    expect(retired.body.document).toMatchObject({ retiredAt: expect.any(String), payload: invalid });
    const restored = await call(post("restore", { key }));
    expect(restored.status).toBe(200);
    expect(restored.body.document).toMatchObject({ retiredAt: null, payload: invalid });
    const renamed = await call(post("rename", { key, slug: "second" }));
    expect(renamed.status).toBe(200);
    expect(renamed.body.document).toMatchObject({ key: "notes/second", payload: invalid });
  });

  test("a field write that leaves it invalid is 422 with issues and changes nothing", async () => {
    const before = storedRow();
    const { status, body } = await call(post("field", { key, path: "title", value: "B" }));
    expect([status, body.error.code]).toEqual([422, "validation"]);
    expect(body.error.issues).toEqual([expect.objectContaining({ path: ["tags", 0] })]);
    expect(storedRow()).toEqual(before);
  });

  test("a field write that makes it valid succeeds", async () => {
    const { status, body } = await call(post("field", { key, path: "tags", value: [] }));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: true, payload: { title: "A", tags: [] } });
    expect(await strictRead()).toMatchObject({ payload: { title: "A", tags: [] } });
  });

  test("an array write that leaves it invalid is 422 with issues", async () => {
    const op = { kind: "insert", index: 0, value: "x" };
    const { status, body } = await call(post("array", { key, path: "tags", op }));
    expect([status, body.error.code]).toEqual([422, "validation"]);
    expect(body.error.issues).toEqual([expect.objectContaining({ path: ["tags", 1] })]);
  });

  test("an array write that makes it valid succeeds", async () => {
    const { status, body } = await call(post("array", { key, path: "tags", op: { kind: "remove", index: 0 } }));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ payload: { title: "A", tags: [] } });
  });

  test("publish never lets invalid content go live", async () => {
    const live = () => db.prepare("SELECT published_payload FROM documents WHERE key = ?").get(key);
    const before = live();
    const { status, body } = await call(post("publish", { key }));
    if (draft) expect([status, body.error.code]).toEqual([422, "validation"]);
    else expect([status, body.error.code]).toEqual([409, "state"]);
    expect(live()).toEqual(before);
  });

  test("scheduling an invalid draft is refused too", async () => {
    const { status } = await call(post("publish", { key, at: "2030-01-01T00:00:00Z" }));
    expect(status).toBe(draft ? 422 : 409);
  });

  test("GET document: an invalid draft is 422, a stale published payload is served", async () => {
    const { status, body } = await call(get(`document?key=${key}`));
    if (draft) expect([status, body.error.code]).toEqual([422, "validation"]);
    else {
      expect(status).toBe(200);
      expect(body.document).toMatchObject({ isDraft: false, payload: invalid });
    }
  });

  test("a stale expectedVersion is 409 and still carries the document as stored", async () => {
    const { status, body } = await call(post("field", { key, path: "tags", value: [], expectedVersion: 999 }));
    expect([status, body.error.code]).toEqual([409, "conflict"]);
    expect(body.error.current).toMatchObject({ key, payload: invalid });
  });

  test.each([
    ["document", () => get(`document?key=${key}`)],
    ["revisions", () => get(`revisions?key=${key}`)],
    ["field", () => post("field", { key, path: "tags", value: [] })],
    ["array", () => post("array", { key, path: "tags", op: { kind: "remove", index: 0 } })],
    ["discard", () => post("discard", { key })],
    ["restore-revision", () => post("restore-revision", { key, revisionId: 1 })],
  ])("%s asks canEdit about the stored row; a denial is 403 with no payload", async (_route, request) => {
    fake.verdicts.edit = () => ({ allowed: false, reason: "Not yours" });
    const before = storedRow();
    const { status, body } = await call(request());
    expect(status).toBe(403);
    expect(body).toEqual({ error: { code: "forbidden", message: "Not yours" } });
    expect(fake.calls).toEqual([{ check: "canEdit", locals: session, ref: { type: "note", key } }]);
    expect(storedRow()).toEqual(before);
  });

  test.each([
    ["publish", () => post("publish", { key })],
    ["unpublish", () => post("unpublish", { key })],
    ["retire", () => post("retire", { key })],
    ["restore", () => post("restore", { key })],
    ["rename", () => post("rename", { key, slug: "second" })],
  ])("%s asks canPublish about the stored row; a denial is 403 with no payload", async (_route, request) => {
    fake.verdicts.publish = () => ({ allowed: false, reason: "Publishers only" });
    const before = storedRow();
    const { status, body } = await call(request());
    expect(status).toBe(403);
    expect(body).toEqual({ error: { code: "forbidden", message: "Publishers only" } });
    expect(fake.calls).toEqual([{ check: "canPublish", locals: session, ref: { type: "note", key } }]);
    expect(storedRow()).toEqual(before);
  });

  test("GET documents reports each verdict and no payload", async () => {
    fake.verdicts.edit = () => ({ allowed: false, reason: "Not yours" });
    const { status, body } = await call(get(`documents?keys=${key}`));
    expect(status).toBe(200);
    expect(body.documents[key].access).toEqual({ edit: false, publish: true });
    expect(body.documents[key].payload).toBeUndefined();
  });
});

describe("a never-published invalid draft", () => {
  const key = "notes/first";
  const invalid = { title: "", tags: [] as string[] };

  beforeEach(async () => {
    await store.create("note", "first", note);
    db.prepare("UPDATE documents SET draft_payload = ? WHERE key = ?").run(JSON.stringify(invalid), key);
  });

  test("is summarised, has an empty history, and unpublish is a state error", async () => {
    const { status, body } = await call(get(`documents?keys=${key}`));
    expect(status).toBe(200);
    expect(body.documents[key]).toMatchObject({ isDraft: true, publishedAt: null });
    expect((await call(get(`revisions?key=${key}`))).body).toEqual({ revisions: [] });
    expect((await call(post("unpublish", { key }))).status).toBe(409);
  });

  test("discard removes it while it has no history", async () => {
    expect((await call(post("discard", { key }))).body).toEqual({ document: null });
  });

  test("retire and restore work, and leave history that only a publisher's discard deletes", async () => {
    expect((await call(post("retire", { key }))).status).toBe(200);
    expect((await call(post("restore", { key }))).status).toBe(200);
    fake.verdicts.publish = () => ({ allowed: false, reason: "Publishers only" });
    expect((await call(post("discard", { key }))).status).toBe(403);
    fake.verdicts.publish = () => allowed;
    expect((await call(post("discard", { key }))).body).toEqual({ document: null });
  });

  test("publish is 422 until a field write repairs it", async () => {
    expect((await call(post("publish", { key }))).status).toBe(422);
    expect((await call(post("field", { key, path: "tags", value: ["x"] }))).status).toBe(422);
    expect((await call(post("field", { key, path: "title", value: "Fixed" }))).status).toBe(200);
    expect((await call(post("publish", { key }))).status).toBe(200);
  });
});

// Discard gating (#31, F1): canEdit always; canPublish too when the discard would delete a document with history.
describe("discard gating", () => {
  const key = "notes/first";
  const storedRow = () => db.prepare("SELECT * FROM documents WHERE key = ?").get(key);
  const revisionRows = () => db.prepare("SELECT * FROM revisions").all();
  const publishersOnly = () => ({ allowed: false, reason: "Publishers only" }) as const;
  const checks = () => fake.calls.map((entry) => entry.check);

  /** Each leaves `notes/first` with revisions and nothing published. */
  const withHistory = {
    "unpublished after a publish": async () => {
      await store.create("note", "first", note);
      await store.publish(key);
      await store.writeField(key, "title", "Draft");
      await store.unpublish(key);
    },
    "never published, retired then restored": async () => {
      await store.create("note", "first", note);
      await store.retire(key);
      await store.restore(key);
    },
    // A server that disagrees with itself (the demo seeds one): `publishedAt` is set, the published payload is gone.
    // The store deletes on the missing payload, so the gate must decide from that, not from `publishedAt`.
    "published at a time, with no published payload": async () => {
      await store.create("note", "first", note);
      await store.publish(key);
      await store.writeField(key, "title", "Draft");
      db.prepare("UPDATE documents SET published_payload = NULL WHERE key = ?").run(key);
    },
  };

  test.each(Object.entries(withHistory))(
    "%s: an editor without publish rights is 403 with the verdict's reason, row and history untouched",
    async (_state, setup) => {
      await setup();
      fake.verdicts.publish = publishersOnly;
      const before = [storedRow(), revisionRows()];
      const { status, body } = await call(post("discard", { key }));
      expect(status).toBe(403);
      expect(body).toEqual({ error: { code: "forbidden", message: "Publishers only" } });
      expect(fake.calls).toEqual([
        { check: "canEdit", locals: session, ref: { type: "note", key } },
        { check: "canPublish", locals: session, ref: { type: "note", key } },
      ]);
      expect([storedRow(), revisionRows()]).toEqual(before);
      expect(events).toEqual([]);
    },
  );

  test.each(Object.entries(withHistory))(
    "%s: with publish rights, discard deletes it and its history",
    async (_state, setup) => {
      await setup();
      const { status, body } = await call(post("discard", { key }));
      expect([status, body]).toEqual([200, { document: null }]);
      expect(checks()).toEqual(["canEdit", "canPublish"]);
      expect(storedRow()).toBeUndefined();
      expect(revisionRows()).toEqual([]);
      expect(events).toMatchObject([{ action: "discard", key, document: null }]);
    },
  );

  test("never published with no history: canEdit only, and the document is deleted", async () => {
    await store.create("note", "first", note);
    await store.writeField(key, "title", "Draft");
    fake.verdicts.publish = publishersOnly;
    const { status, body } = await call(post("discard", { key }));
    expect([status, body]).toEqual([200, { document: null }]);
    expect(checks()).toEqual(["canEdit"]);
    expect(storedRow()).toBeUndefined();
  });

  test("with a live version: canEdit only, and the draft is dropped", async () => {
    await store.create("note", "first", note);
    await store.publish(key);
    await store.writeField(key, "title", "Draft");
    fake.verdicts.publish = publishersOnly;
    const { status, body } = await call(post("discard", { key }));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: false, payload: note });
    expect(checks()).toEqual(["canEdit"]);
    expect(revisionRows()).toHaveLength(1);
  });

  // The history check reads the revisions; one it cannot parse must not make discard a 500. Unknown history counts as
  // history, so the publisher's verdict decides.
  test.each([
    ["an editor without publish rights is 403", publishersOnly, 403],
    ["a publisher deletes it", undefined, 200],
  ] as const)("revisions that cannot be read count as history: %s", async (_name, verdict, expected) => {
    await store.create("note", "first", note);
    if (verdict) fake.verdicts.publish = verdict;
    vi.spyOn(store, "revisions").mockRejectedValueOnce(new Error("revision payload is not JSON"));
    const { status } = await call(post("discard", { key }));
    expect(status).toBe(expected);
    expect(checks()).toEqual(["canEdit", "canPublish"]);
    if (expected === 200) expect(storedRow()).toBeUndefined();
    else expect(storedRow()).toBeDefined();
  });

  // Whether the discard deletes is read from the published view; a read that fails may hide a delete, so it counts as
  // one: with history, the publisher's verdict decides.
  test("a published view that cannot be read counts as a delete: an editor without publish rights is 403", async () => {
    await store.create("note", "first", note);
    await store.publish(key);
    await store.writeField(key, "title", "Draft");
    fake.verdicts.publish = publishersOnly;
    const get = store.get.bind(store);
    vi.spyOn(store, "get").mockImplementation(async (asked, options) =>
      options?.draft === false ? Promise.reject(new Error("published column is not JSON")) : get(asked, options),
    );
    const { status } = await call(post("discard", { key }));
    expect(status).toBe(403);
    expect(checks()).toEqual(["canEdit", "canPublish"]);
    expect(storedRow()).toBeDefined();
  });

  // The verdicts answer for the row as read: a write landing between that read and the discard must not let a
  // canEdit-only discard delete history it never saw.
  test("history gained after the gate's read makes an unversioned canEdit-only discard a conflict", async () => {
    await store.create("note", "first", note);
    fake.verdicts.publish = publishersOnly;
    const revisions = store.revisions.bind(store);
    vi.spyOn(store, "revisions").mockImplementationOnce(async (asked) => {
      const seen = await revisions(asked);
      await store.publish(key);
      await store.unpublish(key);
      return seen;
    });
    const { status, body } = await call(post("discard", { key }));
    expect(status).toBe(409);
    expect(body.error.code).toBe("conflict");
    expect(storedRow()).toBeDefined();
    expect(revisionRows()).toHaveLength(2);
  });
});

describe("discard expectedVersion", () => {
  test("a stale version is 409 with the current document, and nothing is discarded", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    const draft = await store.writeField("notes/first", "title", "Draft");
    const { status, body } = await call(post("discard", { key: "notes/first", expectedVersion: draft.version - 1 }));
    expect([status, body.error.code]).toEqual([409, "conflict"]);
    expect(body.error.current).toMatchObject({ version: draft.version, payload: { title: "Draft" } });
    expect((await store.get("notes/first", { draft: true }))?.isDraft).toBe(true);
  });
  test("the current version discards", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    const draft = await store.writeField("notes/first", "title", "Draft");
    const { status, body } = await call(post("discard", { key: "notes/first", expectedVersion: draft.version }));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: false, payload: note });
  });
});

describe("retire, restore and rename expectedVersion", () => {
  const retired = async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    return store.retire("notes/first");
  };
  const published = async () => {
    await store.create("note", "first", note);
    return store.publish("notes/first");
  };
  const cases: [string, () => Promise<{ version: number }>, Record<string, unknown>][] = [
    ["retire", published, {}],
    ["restore", retired, {}],
    ["rename", published, { slug: "moved" }],
  ];

  test.each(cases)(
    "%s with a stale version is 409 with the current document, and nothing changes",
    async (route, open, extra) => {
      const before = await open();
      const { status, body } = await call(
        post(route, { key: "notes/first", ...extra, expectedVersion: before.version - 1 }),
      );
      expect([status, body.error.code]).toEqual([409, "conflict"]);
      expect(body.error.current).toMatchObject({ key: "notes/first", version: before.version });
      expect(await store.get("notes/first", { draft: true, includeRetired: true })).toMatchObject({
        version: before.version,
      });
      expect(events).toEqual([]);
    },
  );

  test.each(cases)("%s with the current version goes through", async (route, open, extra) => {
    const before = await open();
    const { status } = await call(post(route, { key: "notes/first", ...extra, expectedVersion: before.version }));
    expect(status).toBe(200);
  });
});

// A conflict's `current` is the draft view, which `GET document` serves only to a caller with `canEdit`. The routes
// gated by `canPublish` alone must not hand it to a caller who may publish but not edit (#31).
describe("conflict current needs canEdit", () => {
  const key = "notes/first";
  const editorsOnly = () => ({ allowed: false, reason: "Editors only" }) as const;
  const withDraft = async () => {
    await store.create("note", "first", note);
    return store.writeField(key, "title", "Theirs");
  };
  const published = async () => {
    await store.create("note", "first", note);
    await store.publish(key);
    return store.writeField(key, "title", "Theirs");
  };
  const retired = async () => {
    await published();
    return store.retire(key);
  };
  const cases: [string, () => Promise<{ version: number }>, Record<string, unknown>][] = [
    ["publish", withDraft, {}],
    ["unpublish", published, {}],
    ["retire", published, {}],
    ["restore", retired, {}],
    ["rename", published, { slug: "moved" }],
  ];

  test.each(cases)("%s: a publisher without canEdit gets the 409 without current", async (route, open, extra) => {
    const before = await open();
    fake.verdicts.edit = editorsOnly;
    const { status, body } = await call(post(route, { key, ...extra, expectedVersion: before.version - 1 }));
    expect(status).toBe(409);
    expect(body).toEqual({ error: { code: "conflict", message: expect.any(String) } });
    expect(fake.calls).toEqual([
      { check: "canPublish", locals: session, ref: { type: "note", key } },
      { check: "canEdit", locals: session, ref: { type: "note", key } },
    ]);
  });

  // The verdict is asked while answering a conflict that already happened: one that throws must not turn the 409 into
  // a 500, and without a verdict nothing is shown.
  test("a canEdit verdict that throws while answering the conflict leaves current out", async () => {
    const before = await withDraft();
    fake.verdicts.edit = () => {
      throw new Error("session store down");
    };
    const { status, body } = await call(post("publish", { key, expectedVersion: before.version - 1 }));
    expect(status).toBe(409);
    expect(body).toEqual({ error: { code: "conflict", message: expect.any(String) } });
  });
});

describe("publish with at", () => {
  test("schedules the draft instead of publishing, and fires a schedule change with the draft, never publish", async () => {
    await store.create("note", "first", note);
    const { status, body } = await call(post("publish", { key: "notes/first", at: "2030-01-01T09:00:00+02:00" }));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: true, publishedAt: null, scheduledAt: "2030-01-01T07:00:00.000Z" });
    expect(fake.calls.map((entry) => entry.check)).toEqual(["canPublish"]);
    expect(events.map((event) => [event.action, event.key, event.actor])).toEqual([["schedule", "notes/first", "ada"]]);
    expect(events[0]?.document).toMatchObject({ isDraft: true, scheduledAt: "2030-01-01T07:00:00.000Z" });
  });

  test("an at that is not an ISO datetime is 400 and nothing is scheduled", async () => {
    await store.create("note", "first", note);
    for (const at of ["tomorrow", "2030-01-01", 42]) {
      const { status, body } = await call(post("publish", { key: "notes/first", at }));
      expect([status, body.error.code]).toEqual([400, "bad_request"]);
      expect(body.error.issues).toEqual([expect.objectContaining({ path: ["at"] })]);
    }
    expect((await store.get("notes/first", { draft: true }))?.scheduledAt).toBeNull();
    expect(fake.calls).toEqual([]);
  });

  test("scheduling is forbidden when canPublish denies", async () => {
    await store.create("note", "first", note);
    fake.verdicts.publish = () => ({ allowed: false, reason: "Publishers only" });
    const { status, body } = await call(post("publish", { key: "notes/first", at: "2030-01-01T00:00:00Z" }));
    expect(status).toBe(403);
    expect(body.error.message).toBe("Publishers only");
    expect((await store.get("notes/first", { draft: true }))?.scheduledAt).toBeNull();
  });

  test("a stale expectedVersion is 409 with the current document", async () => {
    await store.create("note", "first", note);
    await store.writeField("notes/first", "title", "Theirs");
    const { status, body } = await call(post("publish", { key: "notes/first", expectedVersion: 1 }));
    expect([status, body.error.code]).toEqual([409, "conflict"]);
    expect(body.error.current).toMatchObject({ version: 2, payload: { title: "Theirs" } });
  });
});

describe("unpublish", () => {
  test("takes a published document back to draft-only, gated by canPublish", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    const { status, body } = await call(post("unpublish", { key: "notes/first" }));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: true, publishedAt: null, retiredAt: null, payload: note });
    expect(fake.calls.map((entry) => entry.check)).toEqual(["canPublish"]);
    expect(events.map((event) => [event.action, event.key, event.actor])).toEqual([
      ["unpublish", "notes/first", "ada"],
    ]);
    expect((await store.revisions("notes/first")).map((revision) => revision.action)).toEqual(["publish", "unpublish"]);
  });

  test("is forbidden when canPublish denies even though canEdit allows", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    fake.verdicts.publish = () => ({ allowed: false, reason: "Publishers only" });
    const { status, body } = await call(post("unpublish", { key: "notes/first" }));
    expect(status).toBe(403);
    expect(body.error).toEqual({ code: "forbidden", message: "Publishers only" });
    expect((await store.get("notes/first"))?.isDraft).toBe(false);
    expect(events).toEqual([]);
  });

  test("a never-published document is 409 state, an unknown key 404, a bad body 400", async () => {
    await store.create("note", "first", note);
    const never = await call(post("unpublish", { key: "notes/first" }));
    expect([never.status, never.body.error.code]).toEqual([409, "state"]);
    const unknown = await call(post("unpublish", { key: "notes/none" }));
    expect([unknown.status, unknown.body.error.code]).toEqual([404, "not_found"]);
    const malformed = await call(post("unpublish", { slug: "first" }));
    expect([malformed.status, malformed.body.error.code]).toEqual([400, "bad_request"]);
  });

  test("a stale expectedVersion is 409 conflict", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    const { status, body } = await call(post("unpublish", { key: "notes/first", expectedVersion: 1 }));
    expect([status, body.error.code]).toEqual([409, "conflict"]);
    expect(body.error.current).toMatchObject({ version: 2 });
  });
});

describe("restore-revision", () => {
  test("copies a revision's payload into the draft, gated by canEdit", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    const [revision] = await store.revisions("notes/first");
    await store.writeField("notes/first", "title", "Later");
    const { status, body } = await call(post("restore-revision", { key: "notes/first", revisionId: revision?.id }));
    expect(status).toBe(200);
    expect(body.document).toMatchObject({ isDraft: true, payload: note });
    expect(fake.calls.map((entry) => entry.check)).toEqual(["canEdit"]);
    expect(events.map((event) => [event.action, event.key, event.actor])).toEqual([
      ["restore_revision", "notes/first", "ada"],
    ]);
  });

  test("is forbidden when canEdit denies, and nothing is written", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    const [revision] = await store.revisions("notes/first");
    await store.writeField("notes/first", "title", "Later");
    fake.verdicts.edit = () => ({ allowed: false, reason: "Editors only" });
    const { status, body } = await call(post("restore-revision", { key: "notes/first", revisionId: revision?.id }));
    expect(status).toBe(403);
    expect(body.error.message).toBe("Editors only");
    expect((await store.get("notes/first", { draft: true }))?.payload).toMatchObject({ title: "Later" });
    expect(events).toEqual([]);
  });

  test("a revision of another document, or none at all, is 404", async () => {
    await store.create("note", "first", note);
    await store.create("note", "second", note);
    await store.publish("notes/second");
    const [foreign] = await store.revisions("notes/second");
    const other = await call(post("restore-revision", { key: "notes/first", revisionId: foreign?.id }));
    expect([other.status, other.body.error.code]).toEqual([404, "not_found"]);
    const none = await call(post("restore-revision", { key: "notes/first", revisionId: 9999 }));
    expect([none.status, none.body.error.code]).toEqual([404, "not_found"]);
  });

  test("a revisionId that is not a non-negative integer is 400", async () => {
    await store.create("note", "first", note);
    for (const revisionId of ["1", 1.5, -1, undefined]) {
      const { status, body } = await call(post("restore-revision", { key: "notes/first", revisionId }));
      expect([status, body.error.code]).toEqual([400, "bad_request"]);
    }
    expect(fake.calls).toEqual([]);
  });

  test("a stale expectedVersion is 409 conflict", async () => {
    await store.create("note", "first", note);
    await store.publish("notes/first");
    const [revision] = await store.revisions("notes/first");
    const { status, body } = await call(
      post("restore-revision", { key: "notes/first", revisionId: revision?.id, expectedVersion: 1 }),
    );
    expect([status, body.error.code]).toEqual([409, "conflict"]);
  });
});

describe("publish-due", () => {
  /** What the store's clock reads: publish-due's cutoff is the store's, never the request's. */
  const AFTER_DUE = new Date("2031-01-01T00:00:00Z");
  const withPublishDue = (
    authorize: (locals: unknown) => AccessVerdict | Promise<AccessVerdict>,
    clock: () => Date = () => AFTER_DUE,
  ) =>
    createContentHandlers({
      store: createSqliteContentStore(db, contractRegistry, { clock }),
      registry: contractRegistry,
      access: fake.access,
      locals: () => session,
      actor: (locals) => (locals as typeof session).user,
      onChange: (event) => {
        events.push(event);
      },
      publishDue: { authorize },
    });

  const schedule = async (slug: string, at: string) => {
    await store.create("note", slug, note);
    await store.publish(`notes/${slug}`, { at });
  };

  test("without the option the route is forbidden and publishes nothing", async () => {
    await schedule("first", "2030-01-01T00:00:00Z");
    const { status, body } = await call(post("publish-due", { now: "2031-01-01T00:00:00Z" }));
    expect([status, body.error.code]).toEqual([403, "forbidden"]);
    expect(await store.get("notes/first")).toBeNull();
  });

  test("publishes what is due by the store clock, firing one publish change per document", async () => {
    await schedule("first", "2030-01-01T00:00:00Z");
    await schedule("second", "2030-06-01T00:00:00Z");
    await schedule("later", "2032-01-01T00:00:00Z");
    const seen: unknown[] = [];
    const due = withPublishDue(async (locals) => {
      seen.push(locals);
      return allowed;
    });
    const response = await due.handle(post("publish-due", {}));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { documents: { key: string; isDraft: boolean }[] };
    expect(body.documents.map((document) => [document.key, document.isDraft])).toEqual([
      ["notes/first", false],
      ["notes/second", false],
    ]);
    expect(seen).toEqual([session]);
    expect(fake.calls).toEqual([]);
    expect(events.map((event) => [event.action, event.document?.isDraft])).toEqual([
      ["publish", false],
      ["publish", false],
    ]);
    expect(events.map((event) => [event.action, event.key, event.actor])).toEqual([
      ["publish", "notes/first", "ada"],
      ["publish", "notes/second", "ada"],
    ]);
    expect((await store.revisions("notes/first"))[0]?.actor).toBe("ada");
    expect((await store.get("notes/later", { draft: true }))?.isDraft).toBe(true);
  });

  test("an empty body uses the store clock and may publish nothing", async () => {
    await schedule("first", "2999-01-01T00:00:00Z");
    const due = withPublishDue(() => allowed);
    const response = await due.handle(post("publish-due", {}));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ documents: [], failed: [] });
    expect(events).toEqual([]);
  });

  test("a due document that fails is reported, the others publish, and it stays scheduled", async () => {
    await schedule("bad", "2030-01-01T00:00:00Z");
    await schedule("good", "2030-06-01T00:00:00Z");
    db.prepare("UPDATE documents SET draft_payload = ? WHERE key = 'notes/bad'").run(JSON.stringify({ title: "" }));
    const due = withPublishDue(() => allowed);
    const response = await due.handle(post("publish-due", {}));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      documents: { key: string }[];
      failed: { key: string; code: string; message: string }[];
    };
    expect(body.documents.map((document) => document.key)).toEqual(["notes/good"]);
    expect(body.failed).toEqual([
      { key: "notes/bad", code: "validation", message: expect.stringContaining("notes/bad") },
    ]);
    expect(events.map((event) => [event.action, event.key])).toEqual([["publish", "notes/good"]]);
    const row = db.prepare("SELECT scheduled_at FROM documents WHERE key = 'notes/bad'").get();
    expect(row).toEqual({ scheduled_at: "2030-01-01T00:00:00.000Z" });
  });

  test("a database failure stops the run and every remaining document is listed in failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await schedule("first", "2030-01-01T00:00:00Z");
    await schedule("broken", "2030-02-01T00:00:00Z");
    await schedule("after", "2030-03-01T00:00:00Z");
    db.prepare("UPDATE documents SET draft_payload = ? WHERE key = 'notes/broken'").run(
      JSON.stringify({ title: "broken", tags: [] }),
    );
    const entry: RegistryEntry = {
      ...(contractRegistry.entry("note") as RegistryEntry),
      version: 2,
      migrate: (_from, payload) => {
        if ((payload as { title: string }).title === "broken")
          throw new Database.SqliteError("disk I/O error at /var/secret.db", "SQLITE_IOERR_WRITE");
        return payload;
      },
    };
    const registry = { entry: () => entry, byCollection: () => entry, entries: () => [entry] };
    const due = createContentHandlers({
      store: createSqliteContentStore(db, registry, { clock: () => AFTER_DUE }),
      registry,
      access: fake.access,
      locals: () => session,
      publishDue: { authorize: () => allowed },
    });
    const response = await due.handle(post("publish-due", {}));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { documents: { key: string }[]; failed: unknown[] };
    expect(body.documents.map((document) => document.key)).toEqual(["notes/first"]);
    expect(body.failed).toEqual([
      { key: "notes/broken", code: "internal", message: "Internal error" },
      { key: "notes/after", code: "internal", message: "Internal error" },
    ]);
  });

  test("an unexpected failure is logged and never leaks its message", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken: ContentStore = {
      ...store,
      publishDue: async (_now, context) => {
        context?.onFailure?.("notes/first", new Error("disk on fire at /var/secret.db"));
        return [];
      },
    };
    const due = createContentHandlers({
      store: broken,
      registry: contractRegistry,
      access: fake.access,
      locals: () => session,
      publishDue: { authorize: () => allowed },
    });
    const response = await due.handle(post("publish-due", {}));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      documents: [],
      failed: [{ key: "notes/first", code: "internal", message: "Internal error" }],
    });
    expect(text).not.toContain("secret");
    expect(logged).toHaveBeenCalled();
  });

  test("a store that throws outright is still 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken: ContentStore = {
      ...store,
      publishDue: async () => {
        throw new Error("disk on fire at /var/secret.db");
      },
    };
    const due = createContentHandlers({
      store: broken,
      registry: contractRegistry,
      access: fake.access,
      locals: () => session,
      publishDue: { authorize: () => allowed },
    });
    const response = await due.handle(post("publish-due", {}));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: "internal", message: "Internal error" } });
  });

  test("a denying authorize is 403 with its reason", async () => {
    await schedule("first", "2030-01-01T00:00:00Z");
    const due = withPublishDue(() => ({ allowed: false, reason: "Cron only" }));
    const response = await due.handle(post("publish-due", {}));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: { code: "forbidden", message: "Cron only" } });
    expect(await store.get("notes/first")).toBeNull();
  });

  test.each([["2031-01-01T00:00:00Z"], ["soon"]])(
    "a now in the body (%s) is ignored like any unknown field: the store clock decides (L1)",
    async (now) => {
      await schedule("first", "2030-01-01T00:00:00Z");
      const due = withPublishDue(
        () => allowed,
        () => new Date("2029-01-01T00:00:00Z"),
      );
      const response = await due.handle(post("publish-due", { now }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ documents: [], failed: [] });
      expect((await store.get("notes/first", { draft: true }))?.scheduledAt).toBe("2030-01-01T00:00:00.000Z");
    },
  );
});

describe("JSON body cap (M1)", () => {
  const encoder = new TextEncoder();

  /** A JSON POST whose body is a stream; `length` is the declared Content-Length, if any. */
  const streamed = (route: string, body: ReadableStream<Uint8Array>, length?: number) =>
    new Request(`http://host/api/content/${route}`, {
      method: "POST",
      headers: {
        ...baseHeaders,
        "Content-Type": "application/json",
        ...(length !== undefined ? { "Content-Length": String(length) } : {}),
      },
      body,
      duplex: "half",
    } as RequestInit);

  /**
   * A long body of spaces, one 16-byte chunk per read, counting the reads. No queue, so only a read pulls. Far longer
   * than any cap under test, and still finite, so a handler that reads it all fails on its answer, not by running out
   * of memory.
   */
  const longBody = () => {
    const seen = { pulls: 0, cancelled: false };
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          seen.pulls += 1;
          if (seen.pulls > 1000) return controller.close();
          controller.enqueue(encoder.encode(" ".repeat(16)));
        },
        cancel() {
          seen.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { stream, seen };
  };

  /** A `field` body padded with spaces to exactly `size` bytes. */
  const fieldBodyOf = (size: number) => {
    const text = JSON.stringify({ key: "notes/first", path: "title", value: "B" });
    return text + " ".repeat(size - encoder.encode(text).byteLength);
  };

  const capped = (maxJsonBytes?: number) =>
    createContentHandlers({
      store,
      registry: contractRegistry,
      access: fake.access,
      locals: () => session,
      publishDue: { authorize: () => allowed },
      ...(maxJsonBytes !== undefined ? { maxJsonBytes } : {}),
    });

  test("a declared Content-Length past the cap is 413 too_large before a byte is read", async () => {
    await store.create("note", "first", note);
    const { stream, seen } = longBody();
    const response = await capped(64).handle(streamed("field", stream, 65));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({
      error: { code: "too_large", message: expect.stringContaining("64"), limit: 64 },
    });
    expect(seen.pulls).toBe(0);
    expect(fake.calls).toEqual([]);
  });

  test("a body that grows past the cap with no Content-Length is cut off at the cap: 413, read no further", async () => {
    await store.create("note", "first", note);
    const { stream, seen } = longBody();
    const response = await capped(64).handle(streamed("field", stream));
    expect(response.status).toBe(413);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("too_large");
    // 64 bytes fit in four reads; the fifth crosses the cap and is the last one read.
    expect(seen.pulls).toBe(5);
    expect(seen.cancelled).toBe(true);
    expect((await store.get("notes/first", { draft: true }))?.payload).toEqual(note);
  });

  test("a body that understates its Content-Length is still counted and cut off at the cap", async () => {
    const { stream, seen } = longBody();
    const response = await capped(64).handle(streamed("field", stream, 10));
    expect(response.status).toBe(413);
    expect(seen.pulls).toBe(5);
  });

  test("a body something in front of the handlers already took is 400 bad_request, not 500", async () => {
    const request = post("field", { key: "notes/first", path: "title", value: "B" });
    request.body?.getReader();
    const response = await capped(64).handle(request);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "bad_request", message: "Request body could not be read" },
    });
  });

  test("a body of exactly the cap is parsed", async () => {
    await store.create("note", "first", note);
    const response = await capped(64).handle(post("field", fieldBodyOf(64)));
    expect(response.status).toBe(200);
  });

  test("the default cap is 1 MiB", async () => {
    await store.create("note", "first", note);
    expect((await capped().handle(post("field", fieldBodyOf(1_048_576)))).status).toBe(200);
    const over = await capped().handle(post("field", fieldBodyOf(1_048_577)));
    expect(over.status).toBe(413);
    expect(((await over.json()) as { error: { limit: number } }).error.limit).toBe(1_048_576);
  });

  test("publish-due's body is capped too", async () => {
    const { stream, seen } = longBody();
    const response = await capped(64).handle(streamed("publish-due", stream));
    expect(response.status).toBe(413);
    expect(seen.pulls).toBe(5);
  });

  test.each([[0], [-1], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY]])(
    "a maxJsonBytes of %s is refused when the handlers are built",
    (maxJsonBytes) => {
      expect(() => capped(maxJsonBytes)).toThrow(RangeError);
    },
  );
});
