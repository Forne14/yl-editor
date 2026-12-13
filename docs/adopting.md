# Adopting @yl/editor

This guide takes a server-rendered site from zero to in-place editing. Each section gives the steps and what you need to
know, then links the reference. Every sample is an excerpt or a reduction of the demo site in `examples/demo/`, which
the e2e specs run against. Where the demo has no equivalent, the sample comes from `docs/` and says so.

The demo and the e2e specs live in the repository only, not in the package. Read them on GitHub at your tag, for
example `https://github.com/Forne14/yl-editor/tree/<tag>/examples/demo`, at the tag you pin. Each sample names the file
and the function or constant it comes from, so you can find it there. An agent working inside `node_modules/@yl/editor`
starts with [`docs/agents.md`](agents.md).

The package keeps the content model and its rules. You write the parts that touch your own world: storage, sign-in,
roles and the page. This is what you write, and in which section:

```mermaid
flowchart LR
  subgraph You["You write"]
    S["Store and migrations (2)"]
    A["Catalogue and roles (3)"]
    H["Route and sign-in (4)"]
    P["Page markup (5)"]
    C["Island script and CSP (6)"]
  end
  subgraph Pkg["The package ships"]
    CS["SQLite store"]
    AC["documentAccess"]
    HD["Content handlers"]
    E["editable()"]
    CH["Chrome and widgets"]
  end
  S -.-> CS
  A --> AC
  H --> HD
  P --> E
  C --> CH
```

Work through sections 1 to 7 in order. Each one leaves you with something you can test. Section 8 has a checklist
for each kind of host.

## 1. Install

Releases are git tags, and nothing is on the npm registry. Pin a tag, never a branch. Tags carry the built `dist/`, so
installing needs no build step and runs no install scripts.

```json
"@yl/editor": "github:Forne14/yl-editor#v1.0.0"
```

You need Node 24 or later and `zod` `^4`. The other peers are optional, so install only what you import:

| Peer                                                  | You need it for                              |
| ----------------------------------------------------- | -------------------------------------------- |
| `better-sqlite3` `>=13`                               | `@yl/editor/sqlite`                          |
| `vitest` `>=4`                                        | `@yl/editor/contract` (your store's tests)   |
| `@tiptap/core`, `@tiptap/pm`, `@tiptap/starter-kit` 3 | `@yl/editor/richtext` (the rich text widget) |

The [README](../README.md#whats-in-the-box) lists every import path. `@yl/editor/chrome` and `@yl/editor/richtext` run
in the browser. The rest run on your server. The chrome never pulls zod into the browser.

## 2. Store

The store keeps your documents, drafts and revisions. You pick one, and it meets the package at `ContentStore`. First
describe your content with a schema registry, which maps each document type to a collection and a zod schema.
Documents are keyed `collection/slug`, so `pages/home` is a `page`.

Reduced from `examples/demo/content.ts`, `pageSchema`, `settingsSchema`, `registry`:

```ts
import { richText, type RegistryEntry, type SchemaRegistry } from "@yl/editor";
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
};
```

### The shipped SQLite store

This store suits a site on one box. You apply the SQL in `migrations/` yourself, in name order, because the package
never runs it. The files ship under `node_modules/@yl/editor/migrations/`. Reduced from `examples/demo/tenants.ts`,
`createTenant`:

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

A third argument takes options: `{ clock, onReadIssue }`. `clock` replaces the store's `() => new Date()`, as the demo
does to move time in its tests; `onReadIssue` replaces the warning logged when a published payload fails its schema.
See [the SQLite store's options](store.md#the-sqlite-stores-options).

With `strict` TypeScript and `skipLibCheck: false`, the `@yl/editor/sqlite` types need `@types/better-sqlite3` in your
dev dependencies: the store's signature names better-sqlite3's `Database` type, and the package does not ship it.

The demo runs every file on a fresh in-memory database. A real site records what it has applied and runs only the new
files (see [Upgrading](#7-upgrading)). Keep `foreign_keys = ON`: deleting a document then deletes its revisions.
Discard deletes only a document with no revisions, so it never removes history.

### Your own store

Any database works if your store implements `ContentStore` and passes the contract suite. Translate `migrations/` into
your dialect and keep the same columns and meanings. `makeStore` runs before every test and needs to return a store
over empty storage. From `docs/store.md` → Running the contract against your own store (the demo has no custom store):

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

Pass `reopen` too to run the schema evolution cases. Keep tests that depend on your storage next to the contract call.

### Media files

The package ships the `MediaStore` interface and the upload routes, but no storage. If any field has type `media`, write
a `MediaStore` over your own storage (disk, object storage, an image service). Test it with `runMediaStoreContract`
from `@yl/editor/contract`, as `docs/store.md` → Running the media contract shows.

The demo's media store, `src/media-test-store.ts`, is a test double and isn't in the published package, so don't copy
it into production. The `filename` and `type` of an upload come from the browser, so treat them as untrusted, and never
serve an uploaded SVG from your own origin as `image/svg+xml`.

Reference: [`docs/store.md`](store.md) (lifecycle, versions, schema evolution, repairing, Media, Migrations).

## 3. Access

Access decides who may edit and publish which document. The handlers check it before every write. You give them an
`Access` with `canEdit` and `canPublish`, and `documentAccess` builds one from permission atoms: you map each document
type to an edit atom and a publish atom.

Write a `Catalogue` (the atoms your site has and the roles that hold them), map your site's own roles onto it, and
resolve the signed-in person's atoms once, when you load the session. Reduced from `examples/demo/content.ts`,
`catalogue`, `sessionFor`, `access`:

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

- `documentAccess` fails closed. When nobody is signed in, or a document type has no entry in `map`, it denies everyone,
  the owner included. Map every new type or it stays locked.
- Editing content needs only the catalogue, the engine and `documentAccess`. The grant ceiling and custom roles in
  `docs/access.md` are for sites that let owners manage roles.
- The engine decides and the handlers enforce. Hiding a button doesn't enforce anything.

Reference: [`docs/access.md`](access.md) (Atoms, Roles, Documents: `documentAccess`, Catalogue validation, Who does
what).

## 4. Server

The content handlers put your store on the network behind `Access`. They take a Web `Request` and return a `Response`,
so they mount in anything that speaks the Fetch API. Create them once and mount them under `/api/content`. Reduced
from `examples/demo/tenants.ts`, `createTenant`, and the route table in `examples/demo/server.ts`:

```ts
import { createContentHandlers } from "@yl/editor/http";
import { access, registry, type Session } from "./content.ts";
import { store } from "./store.ts";

export const handlers = createContentHandlers({
  store,
  registry,
  access,
  locals: (request) => sessionOf(request), // your sign-in, whichever way you resolve it; may be async
  actor: (locals) => (locals as Session | null)?.actor, // recorded on revisions
});

// In the route table, before your own routes:
if (pathname.startsWith("/api/content/")) return handlers.handle(request);
```

The handlers own everything under `base`, so mount a catch-all. `docs/http.md` → Mounting shows Astro and SvelteKit.

### Who signs people in

You do. The handlers pass `locals` to `Access` and `actor` without looking inside. For a request with no session, return
`locals` that `atomsOf` maps to `null`, so every verdict denies. The demo's sign-in (`examples/demo/web.ts`,
`sessionOf`) reads a role from a cookie. It stands in for your sign-in and isn't a model for production.

### CSRF and `sameOrigin`

Two checks guard every route, so a hostile page can't ride your session cookie:

- Every request needs the header `X-Requested-With: yl-editor`. The chrome's client sends it, and so does
  `createContentClient` from `@yl/editor/client`; a script that calls the routes with plain `fetch` has to set it.
- With `sameOrigin` on (the default), the handlers refuse with `403 forbidden` a request whose `Sec-Fetch-Site` is
  `cross-site`, or whose `Origin` differs from the request URL's origin.

**The proxy caveat.** The `Origin` check compares against `new URL(request.url).origin`. Behind a proxy that rewrites
the host or the scheme, your framework can hand the handlers an internal URL, and every write then fails with `403`.
Make the `Request` carry the public URL, as the demo does from the `Host` header (`examples/demo/server.ts`,
`toRequest`). If you can't, set `sameOrigin: false` and rely on the header and your proxy. Test a write through the real
proxy before you ship.

### Conflicts

Every document has a `version`. A write that passes `expectedVersion` gets `409 conflict` when the stored version
differs, and the error's `current` holds the document as it is now. The chrome sends the version it last rendered, so
two editors never overwrite each other silently. A client of your own passes it too. Without it, the last write wins.

### Other options

- `onChange(event)` runs after every successful write. It's your activity-log seam.
- `publishDue: { authorize }` turns on `POST publish-due` for scheduled publishing. Call it from a timer or cron.
- `media: { store, maxBytes }` turns on the upload routes. Uploads need to reach the handlers as a stream, so a server
  that buffers bodies under its own cap refuses large files first. The demo streams `POST media` and buffers the rest
  (`examples/demo/server.ts`, `isMediaUpload`).

Reference: [`docs/http.md`](http.md) (Wire contract, Gating, The CSRF and same-origin guard, Errors, `onChange`,
Mounting, Client).

## 5. Page

`editable(docKey)(path, type, attrs)` returns the `data-edit-*` attributes the chrome looks for. Spread them on each
editable field, only for a signed-in editor. For everyone else pass `undefined`: `editable(undefined)` returns `{}`, so
a visitor's HTML carries no editor markup. Excerpt from `examples/demo/render.ts`, `homeField`. The demo spreads
attributes with its own `attributes()` helper, which escapes each value:

```ts
import { editable } from "@yl/editor";

const homeField = editable(editing ? "pages/home" : undefined);

`<h1${attributes(homeField("title", "text", { label: "Heading" }))}>${escapeHtml(title)}</h1>`;
`<div${attributes(homeField("lede", "richtext", { label: "Lede", headings: [2, 3] }))}>${lede}</div>`;
```

Decide `editing` once per request, on the server. From `examples/demo/server.ts`, `editing`:

```ts
const editing = url.searchParams.get("edit") === "1" && canEditAnything(session);
// Editors see drafts; visitors see what is live.
const read = (key: string) => tenant.store.get(key, { draft: editing, unvalidated: true, includeRetired: editing });
```

- Visitors read published payloads (`draft: false`, the default). Editors read drafts.
- Escape every plain-text value. Only a `richText` field is HTML, because its schema sanitises it.
- `editing` is the only switch. Don't hide the editor with CSS or a client-side check.
- Editors need a way in. The demo uses `?edit=1`, and a signed-in editor without it gets the visitor page.
- Lists, groups and media fields have their own helpers: `edit.list`, `edit.item`, `edit.itemFields` and `edit.group`.
  See [`docs/chrome.md`](chrome.md) (Lists, Groups, Media fields → Markup). For item paths that survive a reorder
  (`items[_key=abc].title`), see [`docs/paths.md`](paths.md).
- A `media` field stores `{ id, alt }`. Resolve ids to URLs at page render through `MediaStore.resolve`, as the demo
  does in `examples/demo/server.ts`, `resolveMedia`, and `examples/demo/render.ts`, `galleryField`.

### Check that visitors get no editor

Add one browser test to your own e2e suite. It catches a leak faster than anything else. This one is modelled on
`e2e/mount.spec.ts`, `editAttributes` and `expectNoEditor`, and reduced to plain Playwright. Swap `/editor.js` and
`/pkg/` for the paths your site serves the island and the stylesheet from, and `h1` for a heading your page always
renders.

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

Add the same check for a signed-in editor who didn't ask to edit. The demo tests both.

## 6. Chrome

The chrome is the editing layer editors see on the page: outlines on each field, a widget that opens when they select a
field, drafts that save as you go, and a bar with Done, Discard and Publish. It's a framework-free island plus one
stylesheet. Load both only on pages served to an editor, then call `mountEditor()`. The demo loads a module script that
reads its options from `data-*` attributes on `<body>`, so the page needs no inline script.
`examples/demo/public/editor.js`:

```js
import { mountEditor } from "/pkg/chrome/index.js";

const { actorLabel, scheduling, richtext, mediaJobTimeout } = document.body.dataset;
const widgets = richtext === "fallback" ? {} : { richtext: (await import("/richtext.js")).richTextWidget };
const media = mediaJobTimeout ? { jobTimeoutMs: Number(mediaJobTimeout) } : undefined;
const editor = mountEditor({ actorLabel, scheduling: scheduling === "1", widgets, media });
```

The demo serves `dist/` at `/pkg/` and imports from there. A real site bundles instead: `import { mountEditor } from
"@yl/editor/chrome"` and `import "@yl/editor/chrome/chrome.css"`, as in the Astro sample in `docs/chrome.md` → Mounting
it. Link the stylesheet in the page head for editors only, as the demo does (`examples/demo/render.ts`, `renderPage`).

`mountEditor` returns `{ api, ready, destroy }`. `ready` resolves when the first load finishes. `destroy()` gives your
markup back as it found it.

### Rich text

The rich text widget lets editors format text in place. Register it, or `richtext` fields fall back to a plain-text
input. It's built on TipTap, which `@yl/editor/chrome` never imports. From `docs/chrome.md` → Rich text:

```ts
import "@yl/editor/chrome/chrome.css";
import { mountEditor } from "@yl/editor/chrome";
import { richTextWidget } from "@yl/editor/richtext";

mountEditor({ widgets: { richtext: richTextWidget } });
```

`dist/richtext/` imports TipTap by bare name, and a strict CSP rules out the inline import map a page would need. So
bundle it: install the TipTap peers and let your bundler resolve them. If you load the chrome and the widget as two
bundles, keep one copy of the chrome, because the widget reads its strings from the copy `mountEditor` hands it. The
demo does this with rolldown (`examples/demo/richtext-bundle.ts`, `build`): it bundles
`dist/richtext/index.js` for the browser and marks the widget's `../chrome/*` imports as external, pointing at the
served chrome.

### Media fields

The default media widget lets editors upload and replace images in place. It needs the `media` option on the handlers
and a `MediaStore` (see [Store](#2-store)). Give the field `accept` and `maxBytes` hints. They only help the editor
refuse a file early, and the server decides. The demo's hero field (`examples/demo/render.ts`, `galleryField`):

```ts
galleryField("hero", "media", { label: "Hero image", accept: HERO_ACCEPT, maxBytes: HERO_MAX_BYTES });
```

The handlers option, from `examples/demo/server.ts`, `MEDIA_MAX_BYTES`: `media: { store, maxBytes: MEDIA_MAX_BYTES }`.

### Panels, strings and theming

- **Panels** add your own surfaces to the bar: `mountEditor({ panels: [myPanel] })`.
- **Strings.** Override any key of `defaultStrings` with `strings: { publish: "Make live" }`. Keep owner-facing
  wording in your own settings, not in code.
- **Theming.** Every colour, size and radius is a `--cms-*` custom property. Override them from a stylesheet loaded
  after `chrome.css`, on both `.cms-root` and `.cms-field`. If you set `--cms-bg` or `--cms-border`, set
  `--cms-input-border` too. `examples/themes/editorial.css` is an example.
- **Your markup comes back as found** when the editor selects Done. While nobody is editing, the chrome writes nothing
  to it.

### Strict CSP

The chrome has no inline scripts and no inline `style=` attributes, so a strict policy works. The demo's policy
(`examples/demo/web.ts`, `contentSecurityPolicy`), without its report endpoint:

```
default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; object-src 'none';
base-uri 'none'; frame-ancestors 'none'; form-action 'self'
```

`img-src blob:` is for the media widget's local preview. Without it the widget shows a plain tile until the server's
preview arrives. Serve the chrome and the stylesheet from your own origin. `e2e/fixtures.ts`, `Guard`, is a model for a
test that fails on any CSP violation or console error.

Reference: [`docs/chrome.md`](chrome.md) (Mounting it, Behaviour, Lists, Media fields, Strings, Widgets, Panels,
Theming, Accessibility, Content Security Policy). The chrome's own tests run in happy-dom, which doesn't prove browser
behaviour, so try your page in a real browser before you ship.

## 7. Upgrading

1. Read the [changelog](../CHANGELOG.md) from your pinned tag to the new one and look for **Breaking** and
   **Deprecated** marks. From 1.0 a breaking change comes only in a new major version, and what it replaces is marked
   **Deprecated** first. Some are host CSS changes, such as a token that now needs a unit or
   a rule you override that now needs `transform: none`, so check your theme too.
2. Look for new numbered files in `migrations/`. Apply them **before** you upgrade the code. The changelog says so for
   each one. Never edit a file that has shipped, in the package or in your copy.
3. Bump the tag in your `package.json`, reinstall, and run your suite, including the visitor check from
   [Page](#5-page) and your store's contract.
4. If you wrote your own store, the contract gains cases when the `ContentStore` seam grows. Rerun it, and port any new
   migration to your dialect.

Never edit `node_modules/@yl/editor`. A fix belongs in https://github.com/Forne14/yl-editor and comes back as a new tag.

## 8. Checklists by host shape

All three shapes follow sections 1 to 7. These lists show what differs.

### SQLite with the shipped store

One box, one file, nothing to write.

- [ ] Apply `migrations/` in name order, record what you applied, and set `foreign_keys = ON` on every connection.
- [ ] Build the store with `createSqliteContentStore(db, registry)`. Skip the contract: the package runs it.
- [ ] Call `POST publish-due` from a timer or cron, if you offer scheduled publishing.

### Postgres with its own store

The package ships no Postgres store (#6, a reference Postgres store running the contract suite, is planned after 1.0).

- [ ] Translate `migrations/` into your dialect: `jsonb` for payloads, a CHECK on the revision `action` values, the same
      columns. Port every new numbered file on each upgrade.
- [ ] Implement every `ContentStore` method. Make each write read, check `expectedVersion` and write in one
      transaction, so `ConflictError` is reliable.
- [ ] Run `runContentStoreContract` with `reopen`, and keep it in CI. It proves your translation is faithful.
- [ ] Write a `MediaStore` over object storage and run `runMediaStoreContract`, if you use `media` fields.

### PostgREST with row-level security

Your own store, over PostgREST, with row-level security (RLS) as a second line behind `Access`.

- [ ] Do everything in the Postgres list. The store calls PostgREST instead of a driver, so map its errors: a stale
      version becomes `ConflictError`, and a missing row is `null` from `get`.
- [ ] Treat `Access` as the first line. It runs in the handlers before any call. RLS is the second, so write policies
      that allow the same atoms, and a bug in one can't open the data.
- [ ] Pass the signed-in person's identity (a JWT) from `locals` to every PostgREST call, so RLS sees the person and not
      a service role.
- [ ] Keep the service role for `publishDue` and other tasks no person started. Authorise it with
      `publishDue.authorize`.
- [ ] Test a denied write at both lines: the handler answers `403`, and RLS refuses a direct PostgREST call.
