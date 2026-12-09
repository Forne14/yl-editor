# Adopting @yl/editor

This page takes a server-rendered site from zero to in-place editing. It gives the steps and the things you must know,
and links the reference for the rest. Every sample is an excerpt or a reduction of the demo site in `examples/demo/`,
which the e2e specs run against. Where the demo has no equivalent, the sample comes from `docs/` and says so.

Do the sections in order. Each one leaves you with something you can test.

1. [Install](#1-install)
2. [Store](#2-store)
3. [Access](#3-access)
4. [Server](#4-server)
5. [Page](#5-page)
6. [Chrome](#6-chrome)
7. [Upgrading](#7-upgrading)
8. [Checklists by host shape](#8-checklists-by-host-shape)

## 1. Install

Releases are git tags, and nothing is on the npm registry. Pin a tag, never a branch. Tags carry the built `dist/`, so
installing needs no build step and no install scripts.

```json
"@yl/editor": "github:Forne14/yl-editor#v0.6.0"
```

- Node 24 or later.
- `zod` `^4` is a required peer. The rest are optional peers; install only what you import:

| Peer                                                  | Needed for                                   |
| ----------------------------------------------------- | -------------------------------------------- |
| `better-sqlite3` `>=13`                               | `@yl/editor/sqlite`                          |
| `vitest` `>=4`                                        | `@yl/editor/contract` (your store's tests)   |
| `@tiptap/core`, `@tiptap/pm`, `@tiptap/starter-kit` 3 | `@yl/editor/richtext` (the rich text widget) |

Every import path is in the table in the [README](../README.md#what-is-in-the-box). `@yl/editor/chrome` and
`@yl/editor/richtext` run in the browser; the rest run on your server. The chrome never pulls zod into the browser.

## 2. Store

The package owns the content model and its rules. You own storage. The two meet at `ContentStore`. Start with a schema
registry that maps each document type to a collection and a zod schema, then pick a store.

The registry, reduced from `examples/demo/content.ts` (lines 3-4, 9-13, 44-59). Documents are keyed
`collection/slug`, so `pages/home` is the `page` type.

```ts
import { mediaValue, richText, type RegistryEntry, type SchemaRegistry } from "@yl/editor";
import { z } from "zod";

const pageSchema = z.object({
  title: z.string(),
  // Sanitised on every write and validated read, so the page can render it as HTML.
  lede: richText({ headings: [2, 3] }).optional(),
});
const settingsSchema = z.object({ footer: z.string() });

const entries: RegistryEntry[] = [
  { type: "page", collection: "pages", schema: pageSchema },
  { type: "settings", collection: "settings", schema: settingsSchema },
];

export const registry: SchemaRegistry = {
  entry: (type) => entries.find((entry) => entry.type === type),
  byCollection: (collection) => entries.find((entry) => entry.collection === collection),
  entries: () => entries,
};
```

### The shipped SQLite store

For a site on one box. You apply the SQL in `migrations/` yourself, in name order: the package never runs it. The files
ship in the package, under `node_modules/@yl/editor/migrations/`. Reduced from `examples/demo/tenants.ts` (lines 2-15,
49-53, 63).

```ts
import Database from "better-sqlite3";
import { readdirSync, readFileSync } from "node:fs";
import { createSqliteContentStore } from "@yl/editor/sqlite";
import { registry } from "./content.ts";

const directory = "node_modules/@yl/editor/migrations/";
const migrations = readdirSync(directory)
  .filter((fileName) => fileName.endsWith(".sql"))
  .sort()
  .map((fileName) => readFileSync(`${directory}${fileName}`, "utf8"));

const db = new Database("content.db");
db.pragma("foreign_keys = ON");
for (const migration of migrations) db.exec(migration);

export const store = createSqliteContentStore(db, registry);
```

The demo runs every file on a fresh in-memory database. A real site keeps a record of what it has applied, so it runs
only the new files. See [Upgrading](#7-upgrading). Keep `foreign_keys = ON`: deleting a document then deletes its
revisions, and the chrome's `discardDeletes` text says so.

### Your own store

Any database works if you implement `ContentStore` and pass the contract suite. Translate `migrations/` into your
dialect and keep the same columns and meanings. `makeStore` runs before every test and must return a store over empty
storage. From `docs/store.md` → Running the contract against your own store (the demo has no custom store):

```ts
import { contractRegistry, runContentStoreContract } from "@yl/editor/contract";
import { createPostgresContentStore } from "./postgres-store";
import { freshTestDatabase } from "./test-database";

runContentStoreContract(
  "postgres",
  async () => createPostgresContentStore(await freshTestDatabase(), contractRegistry),
  { registry: contractRegistry },
);
```

Pass `reopen` as well to run the schema evolution cases. Keep tests that depend on your storage next to the contract
call.

### Media files

The package ships the `MediaStore` interface and the routes, but no storage. If any field has type `media`, you write a
`MediaStore` over your own storage (disk, object storage, an image service) and run its contract. From `docs/store.md` →
Running the media contract:

```ts
import { runMediaStoreContract } from "@yl/editor/contract";

runMediaStoreContract("s3 media", () => createS3MediaStore(testBucket()), {
  sample: { bytes: readFileSync("fixtures/dot.png"), type: "image/png", filename: "dot.png" },
  processesAsync: false, // true when upload answers processing: the job tests run then
});
```

The demo's media store, `src/media-test-store.ts`, is a test double: it is not in the published package, so don't copy
it into production. Treat uploaded `filename` and `type` as untrusted, and never serve an uploaded SVG from your own
origin as `image/svg+xml`.

Reference: [`docs/store.md`](store.md) (lifecycle, versions, schema evolution, repairing, Media, Migrations).

## 3. Access

Every write is checked against the document it touches. You give the handlers an `Access` with `canEdit` and
`canPublish`. `documentAccess` builds one from permission atoms: you map each document type to an edit atom and a
publish atom.

Write a `Catalogue`: the atoms your site has and the roles that hold them. Map your site's own roles onto catalogue
roles, and resolve the signed-in person's atoms once, when you load the session. Reduced from
`examples/demo/content.ts` (lines 140-171, 179-185).

```ts
import { createAccessEngine, documentAccess, type Catalogue } from "@yl/editor/access";

const atom = (name: string, label: string) => ({ atom: name, label, family: name.split(".")[0] ?? name });

const catalogue: Catalogue = {
  atoms: [
    atom("pages.edit", "Change page copy as a draft"),
    atom("pages.publish", "Put page changes live"),
    atom("settings.manage", "Change site settings"),
    atom("owner.transfer", "Transfer ownership"),
  ],
  ownerReserved: ["owner.transfer"],
  ownerRoleId: "owner",
  roles: [
    { id: "owner", label: "Owner", line: "Everything", atoms: ["*"], builtin: true },
    { id: "editor", label: "Editor", line: "Edits and publishes pages", atoms: ["pages.*"], builtin: true },
    { id: "contributor", label: "Contributor", line: "Edits pages", atoms: ["pages.edit"], builtin: true },
  ],
};

const engine = createAccessEngine(catalogue); // throws CatalogueError when the catalogue is inconsistent

export interface Session {
  atoms: ReadonlySet<string> | null; // null: nobody signed in
  actor: string | undefined;
}

// At sign-in: map your own role or group to a catalogue role id.
export const sessionFor = (roleId: string, actor: string): Session => ({ atoms: engine.atomsOfRole(roleId), actor });

export const access = documentAccess({
  atomsOf: (locals) => (locals as Session | null)?.atoms ?? null,
  map: {
    page: { edit: "pages.edit", publish: "pages.publish" },
    settings: { edit: "settings.manage", publish: "settings.manage" },
  },
});
```

- It fails closed. Nobody signed in, or a document type with no entry in `map`, is denied for everyone, the owner
  included. Map every new type or it stays locked.
- A malformed atom in `map` throws at start-up, not at request time.
- Editing content needs only the catalogue, the engine and `documentAccess`. The grant ceiling and custom roles in
  `docs/access.md` are for sites that let owners manage roles.
- The engine decides; it doesn't enforce. The handlers enforce at the write. Hiding a button is not enforcement.

Reference: [`docs/access.md`](access.md) (Atoms, Roles, Documents: `documentAccess`, Catalogue validation, Who does
what).

## 4. Server

Mount `createContentHandlers` once, under `/api/content`. It takes a Web `Request` and returns a `Response`, so it
mounts in anything that speaks the Fetch API. Reduced from `examples/demo/tenants.ts` (lines 63-72) and
`examples/demo/server.ts` (line 319).

```ts
import { createContentHandlers } from "@yl/editor/http";
import { access, registry, type Session } from "./content.ts";
import { store } from "./store.ts";

export const handlers = createContentHandlers({
  store,
  registry,
  access,
  locals: (request) => sessionOf(request), // your sign-in, however you resolve it; may be async
  actor: (locals) => (locals as Session).actor, // recorded on revisions
});

// In the route table, before your own routes:
if (pathname.startsWith("/api/content/")) return handlers.handle(request);
```

Framework mounting (Astro, SvelteKit) is in `docs/http.md` → Mounting. The handlers own everything under `base`, so
mount a catch-all.

### Who authenticates

You do. The handlers never look inside `locals`; they pass it to `Access` and `actor`. Resolve the session from the
request (cookie, header, framework locals) and return it. An unauthenticated request must produce `locals` that
`atomsOf` maps to `null`, so every verdict denies. The demo's `sessionOf` (`examples/demo/web.ts`, lines 25-28) reads a
role from a cookie; that is a stand-in for your own sign-in and never a model for production.

### CSRF and `sameOrigin`

Two checks guard every route, so a hostile page cannot ride your session cookie:

- Every request must carry `X-Requested-With: yl-editor`. The chrome's client sends it. A script of your own must set it.
- With `sameOrigin` on (the default), a request whose `Sec-Fetch-Site` is `cross-site`, or whose `Origin` differs from
  the request URL's origin, is refused `403 forbidden`.

**The proxy caveat.** The `Origin` check compares against `new URL(request.url).origin`. Behind a proxy that rewrites
the host or the scheme, your framework may hand the handlers an internal URL, and every write then fails with `403`.
Make the `Request` carry the public URL (the demo builds it from the `Host` header in `toRequest`, `server.ts` lines
180-202). If you can't, set `sameOrigin: false` and rely on the header and your proxy. Test a write through the real
proxy before you ship.

### Conflicts

Every document has a `version`. A write that passes `expectedVersion` is refused with `409 conflict` when the stored
version differs, and the error's `current` holds the document as it is now. The chrome sends the version it last
rendered, so two editors never silently overwrite each other. A client of your own passes it too; without it, the last
write wins.

### Other options

- `onChange(event)` runs after every successful write: your activity-log seam.
- `publishDue: { authorize }` enables `POST publish-due`, for scheduled publishing. Call it from a timer or cron. Only
  turn it on if you offer scheduled publishing (`scheduling` in the chrome).
- `media: { store, maxBytes }` enables the upload routes (see below).
- Uploads must reach the handlers as a stream. A server that buffers request bodies under a cap of its own refuses
  large files first. The demo streams `POST media` and buffers the rest (`server.ts`, lines 139-142 and 189-193).

Reference: [`docs/http.md`](http.md) (Wire contract, Gating, The CSRF and same-origin guard, Errors, `onChange`,
Mounting, Client).

## 5. Page

Render each editable field with `editable(docKey)(path, type, attrs)`, and only for a signed-in editor. For everyone
else pass `undefined`: `editable(undefined)` returns `{}`, so a visitor's HTML carries no editor markup. Excerpt from
`examples/demo/render.ts` (lines 105, 247-248; the demo spreads attributes with its own `attributes()` helper, which
escapes each value).

```ts
import { editable } from "@yl/editor";

const homeField = editable(editing ? "pages/home" : undefined);

`<h1${attributes(homeField("title", "text", { label: "Heading" }))}>${escapeHtml(title)}</h1>`;
`<div${attributes(homeField("lede", "richtext", { label: "Lede", headings: [2, 3] }))}>${lede}</div>`;
```

Decide `editing` once per request, on the server. From `examples/demo/server.ts` (lines 233-236):

```ts
const editing = url.searchParams.get("edit") === "1" && canEditAnything(session);
// Editors see drafts; visitors see what is live.
const read = (key: string) => tenant.store.get(key, { draft: editing, unvalidated: true, includeRetired: editing });
```

- Visitors read published payloads (`draft: false`, the default). Editors read drafts.
- Render the editable fields from the stored value, and escape every plain-text value. Only a `richText` field is
  HTML, because the schema sanitises it.
- `editing` is the only switch. Do not hide the editor with CSS or a client-side check.
- The editor needs a way in. The demo uses `?edit=1`; a real site may use a path or a cookie. A signed-in editor who
  hasn't asked to edit sees the visitor page.
- Lists, groups and media fields have their own helpers: `edit.list`, `edit.item`, `edit.itemFields`, `edit.group`. See
  [`docs/chrome.md`](chrome.md) (Lists, Groups, Media fields > Markup). For stable item paths (`items[_key=abc].title`)
  see [`docs/paths.md`](paths.md).
- A `media` field stores `{ id, alt }`. Resolve ids to URLs at page render, through your `MediaStore.resolve` (the demo
  does it in `server.ts` lines 128-137 and `render.ts` lines 186-192).

### Check that visitors get no editor

Add one browser test to your own e2e suite. It is the fastest way to catch a leak. Modelled on
`e2e/mount.spec.ts` (lines 5-30 and 35-39), reduced to Playwright's own API. Replace `/editor.js` and `/pkg/` with the
paths your site serves the island and the stylesheet from, and the heading with a heading your page always renders.

```ts
import { expect, test, type Page } from "@playwright/test";

const editAttributes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("*")].flatMap((node) =>
      [...node.attributes].filter((attribute) => attribute.name.startsWith("data-edit")).map((a) => a.name),
    ),
  );

test("the visitor page carries no editor markup, script or stylesheet", async ({ page }) => {
  const editorRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === "/editor.js" || pathname.startsWith("/pkg/")) editorRequests.push(pathname);
  });
  await page.goto("/"); // no session
  await expect(page.locator("h1")).toBeVisible();
  await expect(page.locator("[data-edit-field]")).toHaveCount(0);
  expect(await editAttributes(page)).toEqual([]);
  await expect(page.locator('script[src="/editor.js"], script[src^="/pkg/"]')).toHaveCount(0);
  await expect(page.locator('link[href^="/pkg/"]')).toHaveCount(0);
  await expect(page.locator(".cms-root, .cms-bar")).toHaveCount(0);
  expect(editorRequests).toEqual([]);
});
```

Add the same check for a signed-in editor who didn't ask to edit. The demo does both.

## 6. Chrome

The chrome is a framework-free island plus one stylesheet. Load them only on pages served to an editor, then call
`mountEditor()`. The demo loads a module script that reads its options from `data-*` attributes on `<body>`, so the page
needs no inline script. `examples/demo/public/editor.js`, lines 4-11:

```js
import { mountEditor } from "/pkg/chrome/index.js";

const { actorLabel, scheduling, richtext, mediaJobTimeout } = document.body.dataset;
const widgets = richtext === "fallback" ? {} : { richtext: (await import("/richtext.js")).richTextWidget };
const media = mediaJobTimeout ? { jobTimeoutMs: Number(mediaJobTimeout) } : undefined;
const editor = mountEditor({ actorLabel, scheduling: scheduling === "1", widgets, media });
```

The demo serves `dist/` at `/pkg/` and imports from there. A real site bundles instead:
`import { mountEditor } from "@yl/editor/chrome"` and `import "@yl/editor/chrome/chrome.css"`, as in the Astro sample in
`docs/chrome.md` → Mounting it. Link the stylesheet in the page head for editors only, as the demo does
(`render.ts`, lines 218-224).

`mountEditor` returns `{ api, ready, destroy }`. `ready` resolves when the first load has finished. `destroy()` hands
your markup back as it found it.

### Rich text

Register the rich text widget, or `richtext` fields fall back to a plain-text input. It is built on TipTap, which
`@yl/editor/chrome` never imports. From `docs/chrome.md` → Rich text:

```ts
import "@yl/editor/chrome/chrome.css";
import { mountEditor } from "@yl/editor/chrome";
import { richTextWidget } from "@yl/editor/richtext";

mountEditor({ widgets: { richtext: richTextWidget } });
```

`dist/richtext/` imports TipTap by bare name, and a strict CSP forbids the inline import map a page would need. So you
bundle it. Install the TipTap peers and let your bundler resolve them. If you load the chrome and the widget as two
separate bundles, keep one copy of the chrome: the widget reads its strings from the copy `mountEditor` hands it. The
demo does this with rolldown (`examples/demo/richtext-bundle.ts`, lines 20-34):

```ts
const bundle = await rolldown({
  input: fileURLToPath(new URL("../../dist/richtext/index.js", import.meta.url)),
  platform: "browser",
  makeAbsoluteExternalsRelative: false,
  plugins: [
    {
      name: "chrome-from-pkg",
      resolveId(source) {
        const match = /^\.\.\/chrome\/(.+)$/.exec(source);
        return match ? { id: `/pkg/chrome/${match[1]}`, external: true } : null;
      },
    },
  ],
});
```

### Media fields

The default media widget needs the `media` option on the handlers and a `MediaStore` (see [Store](#2-store)). Give the
field its `accept` and `maxBytes` hints; the server decides. The demo's hero field, `render.ts` lines 186-192:

```ts
galleryField("hero", "media", { label: "Hero image", accept: HERO_ACCEPT, maxBytes: HERO_MAX_BYTES });
```

and the handlers option, `server.ts` lines 72-79: `media: { store, maxBytes: MEDIA_MAX_BYTES }`.

### Panels, strings and theming

- **Panels** add your own surfaces to the bar: `mountEditor({ panels: [myPanel] })`.
- **Strings.** Every visible word is a key of `defaultStrings`. Override any with `strings: { publish: "Make live" }`.
  Don't hardcode owner-facing wording; keep it in your own settings.
- **Theming.** Every colour, size and radius is a `--cms-*` custom property. Override them from a stylesheet loaded
  after `chrome.css`, on both `.cms-root` and `.cms-field`. An example theme is `examples/themes/editorial.css`. If you
  set `--cms-bg` or `--cms-border`, set `--cms-input-border` too.
- **Host markup comes back exactly as found** when the editor presses Done. While not editing, the chrome writes
  nothing to your markup.

### Strict CSP

The chrome has no inline scripts and no inline `style=` attributes, so a strict policy works. The demo's policy
(`examples/demo/web.ts`, lines 36-50), without its report endpoint:

```
default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self';
object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'
```

`img-src blob:` is for the media widget's local preview. Without it the widget shows a plain tile until the server's
preview arrives. Serve the chrome and the stylesheet from your own origin. `Guard` in `e2e/fixtures.ts` is a model for a test
that fails on any CSP violation or console error.

Reference: [`docs/chrome.md`](chrome.md) (Mounting it, Behaviour, Lists, Media fields, Strings, Widgets, Panels,
Theming, Accessibility, Content Security Policy). The chrome's tests run in happy-dom, which doesn't prove browser
behaviour. Run your own page in a real browser before you ship.

## 7. Upgrading

1. Read the [changelog](../CHANGELOG.md) from your pinned tag to the new one. Look for **Breaking** marks. Before 1.0
   a breaking change can land in any minor version. They include host CSS changes (a token that now needs a unit, a
   rule you override that now needs `transform: none`), so check your theme too.
2. Look for new numbered files in `migrations/`. Apply them **before** you upgrade the code. The changelog says so for
   each one. Never edit a file that has shipped, in the package or in your copy.
3. Bump the tag in your `package.json`, reinstall, and run your suite, including the visitor check from
   [Page](#5-page) and your store's contract.
4. If your store is your own, the contract suite gains cases when the `ContentStore` seam grows. Rerun it, and port any
   new migration to your dialect.

Never edit `node_modules/@yl/editor`. A fix belongs in this repository and comes back as a new tag.

## 8. Checklists by host shape

All three shapes follow sections 1 to 7. These lists are what differs. They are generic; none of them plans work in a
particular site.

### SQLite with the shipped store

One box, one file, nothing to write.

- [ ] Install `better-sqlite3` next to the package.
- [ ] Apply `migrations/` in name order and record what you applied; run `foreign_keys = ON` on every connection.
- [ ] Build the store with `createSqliteContentStore(db, registry)`. Skip the contract: the package runs it.
- [ ] Back up the database file before every upgrade that adds a migration.
- [ ] Call `POST publish-due` from a timer or cron, if you offer scheduled publishing.
- [ ] Write a `MediaStore` only if you use `media` fields.

### Postgres with its own store

There is no shipped Postgres store (it is post-1.0, issue #6).

- [ ] Translate `migrations/` into your dialect: `jsonb` for payloads, a CHECK on the revision `action` values, the same
      columns. Port every new numbered file on each upgrade.
- [ ] Implement every `ContentStore` method. Make each write read, check `expectedVersion` and write in one
      transaction, so `ConflictError` is reliable.
- [ ] Run `runContentStoreContract` with `reopen`, and keep it in CI. It is the proof that your translation is faithful.
- [ ] Decide what counts as a database-wide failure for your driver, for `publishDue`.
- [ ] Override the `discardDeletes` string if your store keeps revisions when a document is deleted.
- [ ] Write a `MediaStore` over object storage, and run `runMediaStoreContract`, if you use `media` fields.

### PostgREST with row-level security

Your own store, over PostgREST, with RLS as a second line behind `Access`.

- [ ] Everything under Postgres above. The store calls PostgREST instead of a driver, so map its errors: a stale
      version is `ConflictError`, a missing row is `null` from `get`.
- [ ] `Access` is the first line, and it runs in the handlers before any call. RLS is the second: write policies that
      allow the same atoms, so a bug in one cannot open the data.
- [ ] Pass the signed-in person's identity (a JWT) from `locals` to every PostgREST call, so RLS sees the person and not
      a service role.
- [ ] The service role belongs to `publishDue` and tasks no person started. Authorise it with `publishDue.authorize`.
- [ ] Test a denied write at both lines: the handler answers `403`, and a direct PostgREST call is refused by RLS.
- [ ] Upload size limits of the platform in front of PostgREST apply. Stream media to storage, not through PostgREST.
