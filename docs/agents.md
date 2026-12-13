# Agents: start here

You are an agent working in a host repo that installed `@yl/editor`. Read this page first. It tells you which API to
use for a task, which rules bite, and how to check your work.

## What this package is

In-place editing for server-rendered sites. The server marks editable fields with `editable()`. A browser island
(`mountEditor()`) lets signed-in editors change them. Content handlers put your `ContentStore` on the network behind
`Access`. The package keeps the content model. The host brings storage, sign-in, roles and the page.

## Task to API to doc

| Task                       | Use                                                                                   | Read                                                          |
| -------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Add an editable field      | `editable(docKey)(path, type, attrs)` from `@yl/editor`                               | `docs/adopting.md` → 5. Page; `docs/chrome.md` → Mounting it  |
| Add a list                 | `edit.list`, `edit.item`, `edit.itemFields`; `keyedItems`, `addListKeys`              | `docs/chrome.md` → Lists; `docs/paths.md`                     |
| Add a group of fields      | `edit.group()`                                                                        | `docs/chrome.md` → Groups                                     |
| Add a media field          | `editable(...)(path, "media", { accept, maxBytes })`, a `MediaStore`, `media` option  | `docs/chrome.md` → Media fields; `docs/store.md` → Media      |
| Write a custom store       | implement `ContentStore`, run `runContentStoreContract` from `@yl/editor/contract`    | `docs/store.md` → Running the contract against your own store |
| Map a new document type    | a `RegistryEntry` in your `SchemaRegistry`, plus an entry in `documentAccess`'s `map` | `docs/access.md` → Documents: `documentAccess`                |
| Mount the handlers         | `createContentHandlers` from `@yl/editor/http`                                        | `docs/http.md` → Mounting; `docs/adopting.md` → 4. Server     |
| Call the routes yourself   | `createContentClient` from `@yl/editor/client`                                        | `docs/http.md` → Client                                       |
| Mount the chrome           | `mountEditor` from `@yl/editor/chrome`, plus `@yl/editor/chrome/chrome.css`           | `docs/chrome.md` → Mounting it                                |
| Theme the chrome           | `--cms-*` custom properties, loaded after `chrome.css`                                | `docs/chrome.md` → Theming                                    |
| Override chrome text       | `mountEditor({ strings })`; keys of `defaultStrings`                                  | `docs/chrome.md` → Strings                                    |
| Rich text                  | `richText` schema from `@yl/editor`, `richTextWidget` from `@yl/editor/richtext`      | `docs/chrome.md` → Rich text                                  |
| Add a role or a permission | `createAccessEngine`, a `Catalogue`                                                   | `docs/access.md`                                              |
| Show a draft against live  | `diffPayloads`                                                                        | `docs/diff.md`                                                |
| Upgrade to a new tag       | the changelog, then `migrations/`, then the tag                                       | `docs/adopting.md` → 7. Upgrading                             |

## The smallest working shapes

A field, a keyed list and a group, as the server renders them. `attrs` here is any helper that writes an object as
escaped HTML attributes:

```ts
import { editable } from "@yl/editor";

const edit = editable(editing ? "pages/home" : undefined); // undefined for visitors: every helper returns {}

`<h1 ${attrs(edit("title", "text", { label: "Heading" }))}>${escapeHtml(title)}</h1>`;

`<ul ${attrs(edit.list("artists", { label: "Artists", noun: "artist", min: 1 }))}>
  <li ${attrs(edit.item("artists", artist, index))}>
    <h3 ${attrs(edit.itemFields("artists", artist, index)("name", "text"))}>${escapeHtml(artist.name)}</h3>
  </li>
</ul>`;

`<section ${attrs(edit.group())}>…fields…</section>`;
```

A list needs a starting value for Add, which the page can't carry. It comes from the island:
`mountEditor({ lists: { "pages/home:artists": { newItem: () => ({ name: "New artist" }) } } })`.

Wire the server once, and mount the island only on pages served to an editor:

```ts
import { createContentHandlers } from "@yl/editor/http";

const handlers = createContentHandlers({ store, registry, access, locals, actor });
// route table, before your own routes: if (pathname.startsWith("/api/content/")) return handlers.handle(request);
```

## The rules that bite

1. **Visitors get no editor.** Pass `undefined` to `editable()` for everyone who isn't editing: `editable(undefined)`
   returns `{}`. Decide `editing` once per request, on the server. Never hide the editor with CSS.
2. **Map every document type in `documentAccess`.** A type with no entry in `map` is denied for everyone, the owner
   included. It looks like a permissions bug and it is a missing line.
3. **Every request needs `X-Requested-With: yl-editor`, reads included.** The chrome's client sends it. A script of
   your own must set it, or it gets `403`. With `sameOrigin` on (the default), behind a proxy that rewrites host or
   scheme, every write fails with `403` (it carries an `Origin` that no longer matches) until the `Request` carries the
   public URL. Reads keep working, so the symptom is writes only. See `docs/adopting.md` → CSRF and `sameOrigin`.
4. **Apply new migrations before you upgrade the code.** The package never runs `migrations/`. Never edit a file that
   shipped. A custom store ports each new file to its own dialect.
5. **Never edit `node_modules/@yl/editor`.** A fix belongs in https://github.com/Forne14/yl-editor and comes back as a
   new tag. Pin a tag, never a branch.
6. **Strict CSP.** The chrome adds no inline `style=` attributes and no inline scripts, and yours must not either.
   Positions go through `style.setProperty`, which CSP allows. Serve the island and the stylesheet from your own
   origin. Allow `img-src blob:` for the media preview.
7. **Chrome text goes through strings.** Change wording with `strings: { publish: "Make live" }`. Don't patch the DOM.
   Keep owner-facing wording in your own settings, not in code.
8. **Read the changelog for Breaking and Deprecated marks.** From 1.0 a breaking change comes only in a new major
   version, after a **Deprecated** mark. Some are host CSS changes, so check your theme too.
9. **Escape plain text.** Only a `richText` field is HTML, because its schema sanitises it. Item paths that must
   survive a reorder use keys: `items[_key=abc].title`.
10. **The chrome gives your markup back as found** after Done or `destroy()`, and writes nothing to it while nobody
    is editing. Style chrome classes only from the stable list in `docs/chrome.md` → Stable classes.

## How to verify your work

- **Your store:** run `runContentStoreContract` (and `runMediaStoreContract` for a `MediaStore`) from
  `@yl/editor/contract` in your test suite, with `reopen` too. Keep it in CI.
- **Visitor zero-bytes:** add the browser test in `docs/adopting.md` → Check that visitors get no editor. A visitor
  page must carry no `data-edit*` attribute, no editor script and no editor stylesheet. Run it for a signed-in editor
  who didn't ask to edit too.
- **Console and CSP:** use the `Guard` pattern. It fails a test on any console error or CSP violation. The model is
  `e2e/fixtures.ts`, `Guard`, in the repo (see the last section).
- **A real browser:** the package's own chrome tests run in happy-dom, which doesn't prove browser behaviour. Open your
  page in a real browser before you ship: a field, a list, Done, Discard, Publish.
- **Access:** test a denied write returns `403` and an allowed one succeeds, for each document type you map.
- **Console warnings** from the chrome start with `[yl-editor]`, and most name a section of `docs/chrome.md`. Read that
  section, then fix the markup.

## Where things are in node_modules/@yl/editor

| Path               | What is there                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `docs/`            | These pages: `adopting.md`, `store.md`, `access.md`, `http.md`, `chrome.md`, `paths.md`, `diff.md` |
| `CHANGELOG.md`     | What changed, with **Breaking** marks                                                              |
| `src/`             | The TypeScript source, without tests                                                               |
| `dist/` (`*.d.ts`) | The built code and its types: read these for exact signatures                                      |
| `migrations/`      | The SQLite schema, numbered, applied in name order                                                 |
| `README.md`        | The overview and the list of import paths                                                          |

`examples/` (the demo host site and the example theme, `examples/themes/editorial.css`), `e2e/` (the Playwright
specs) and `docs/specs/` (the approved design prototypes some docs cite) live only in the repository, not in the
package. Read them at your tag, for example
`https://github.com/Forne14/yl-editor/tree/<tag>/examples/demo`, with `<tag>` the tag your `package.json` pins.

Imports: `@yl/editor`, `@yl/editor/sqlite`, `@yl/editor/contract`, `@yl/editor/access`, `@yl/editor/http`,
`@yl/editor/client`, `@yl/editor/chrome`, `@yl/editor/chrome/chrome.css`, `@yl/editor/richtext`. The chrome, the client
and the rich text widget run in the browser. The rest run on your server.
