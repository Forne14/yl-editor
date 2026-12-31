# Demo site

A small server-rendered page that uses the package the way a host would: the real SQLite store, content handlers and
document access, imported as `@yl/editor/*` (so they resolve to `dist/`), and the built chrome served from `dist/`
under a strict Content Security Policy. The Playwright specs in `e2e/` run against it. It is not part of the published
package.

## Run it

```sh
npm run build
DEMO_TEST_HOOKS=1 node examples/demo/server.ts   # PORT defaults to 4317
```

Open <http://127.0.0.1:4317/> for the visitor page, then <http://127.0.0.1:4317/__test/sign-in?role=editor> to sign
in and open the editor (`/?edit=1`; add `&scheduling=1` for "Publish at"). Roles: `anonymous`, `contributor` (edits
pages, can't publish), `editor` (edits and publishes pages), `owner` (everything, including the `settings/site`
footer that is locked for the others) and `cron` (may only run `POST /api/content/publish-due`). Rebuild after changing
`src/`; the server reads `dist/` on each request, so a reload picks up the new build.

## What's on the page

`pages/home` covers text, richtext, toggle, select, number, tags, date and url fields. `pages/about` has two text
fields, for multi-document publish and discard. `pages/team` is a keyed list (max 4, Duplicate on),
rendered only with `&lists=1` so the specs that walk the whole page are unaffected. `pages/crew` is a second keyed list (max 6, Duplicate on) laid out as a row that wraps into a grid on a narrow page, rendered only
with `&rowlist=1` (`/?edit=1&rowlist=1`): it shows the chrome drawing its lines on a row and a grid axis. `&valuelist=1` (`/?edit=1&valuelist=1`) renders the project cards, a value list (`keyBy: "value"`) in a three-column grid. `pages/projects` stores `project_order`, a `uniqueItems(z.string())` array of document keys, and each card is its own `pages/<slug>` document whose title is a text field, so any role that edits pages can use it. Stored order: `scout`, `ghost` (stored, no card), `atlas`, `harbor`, `kiln` (stored but rendered `inert`, as a host's filter would). `moss` has a card but isn't stored. A pinned lead, Lantern, comes first: the host's own card, with no `edit.item`. `&nolead=1` leaves Lantern out, so the first card is one the chrome orders (Scout). The chrome orders Scout, Atlas and Harbor only: Lantern, Kiln and Moss get no toolbar, and the bands beside them stop short of them. Move on the stored array leaves `ghost` and `kiln` where they are. `&groups=1` wraps the hero and the facts in `editable(docKey).group()` wrappers, so the chrome draws each as one outline with lines between its fields. `settings/site` has the footer, a type only `owner` may edit.
`&media=1` (`/?edit=1&media=1`) renders `pages/gallery` with the default media widget: a hero in a wrapper (`accept`
JPEG, PNG, WebP, AVIF, HEIC; `maxBytes` 8 MB; it can be emptied) and a card that is the `<img>` itself (no hints, no
Remove), plus the footer logo of `settings/site`, which only `owner` may edit (locked for the others). Their ids are
resolved through the media store's `resolve` at page render, as a host would. Every new media store first holds two
generated PNGs, `m1` and `m2`, which the gallery's seed names, so uploads get `m3` onwards. `&mediaJobTimeout=<ms>`
passes `media: { jobTimeoutMs }` to `mountEditor`, to reach the "still processing" give-up in seconds. `&heroMaxBytes=<n>` raises the hero's `maxBytes` hint, for a spec that needs a body larger than any socket buffer. Beside the
fields, `host-tools.js` adds the host's own drop zone, file input and a page image outside any field, which the
editor's drop guard must leave alone (each writes what it got into `#host-result`). The CSP allows
`img-src blob:` and `media-src 'self' blob:` for the widget's local previews.
`&video=1` (`/?edit=1&video=1`) renders `pages/cover` (#90): a cover box holding a still `<img>` field (`m1`) under a
`<video autoplay muted loop playsinline>` loop field with an MP4 and a WebM `<source>` and a poster (the store's
built-in `loop` id, files in `public/video/`, served with byte ranges), plus a wrapper field holding an empty `<video>`.
Video uploads (MP4, WebM, MOV, up to 60 MB; images keep 40 MB) always go through a job, which settles after the
store's `readyAfterPolls`, and answer a render of kind video: the uploaded file as its one source (`/media/v<n>`) and a
fixed poster. `public/video/other.mp4` is a second clip for the specs to upload. Visitors
see the published versions and no `data-edit-*` attributes, script or stylesheet; editors see drafts.

## Publish rule

`&publishrule=1` (`/?edit=1&publishrule=1`) renders `stories/atlas`, whose publish rule asks for both cover images, a
category (which the page doesn't show) and a role for each person in its credits (#84, #102). Nothing is seeded: a spec
seeds the story. The credits, a keyed list, are on the page only when the story has some.

## SEO panel

`&seo=1` (`/?edit=1&seo=1`) adds the host's own "SEO" panel to the bar (`public/seo-panel.js`, #98). It edits
`seoTitle` and `seoDescription` of `pages/about`, which the page doesn't show, and the About heading, which it does,
through `api.document`, `writeField` and `writeFields` with `basedOn`. A refused save keeps the typed text; after a
conflict the panel reads the page again and shows what is stored now beside each field that changed.

## Host theme

`&theme=editorial` (`/?edit=1&theme=editorial`) links `/themes/editorial.css`, the example host theme from
`examples/themes/editorial.css` (shown in `docs/chrome.md` → Theming), right after `chrome.css`, and only while editing.
It is the only value accepted: anything else is ignored, and the value is never put into the page. `/themes/` serves the
files of `examples/themes/`. The link is a same-origin stylesheet, so the CSP (`style-src 'self'`) needs no change.
`e2e/theme.spec.ts` runs axe on it across the chrome's states.

## Tenants

Each `demo-tenant` cookie value gets its own in-memory database, created with the default seed on first use. Without
the cookie you are on `default`. Restarting the server forgets everything.

## Test hooks

Only with `DEMO_TEST_HOOKS=1`, and the server listens on 127.0.0.1 only. They act on the request's tenant. Use them
through `e2e/fixtures.ts` rather than directly.

| Route                       | Does                                                                                                                                                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /__test/reset`        | `{ empty? }`: the default seed again, or an empty database                                                                                                                                                              |
| `POST /__test/drop`         | Forgets the tenant                                                                                                                                                                                                      |
| `POST /__test/role`         | `{ role }`: sets the `demo-role` cookie                                                                                                                                                                                 |
| `GET /__test/sign-in?role=` | Same, then redirects to `/?edit=1`                                                                                                                                                                                      |
| `GET /__test/whoami`        | `{ tenant, role }`                                                                                                                                                                                                      |
| `POST /__test/seed`         | `{ documents: [...] }`: raw SQL upsert, payloads as stored text, no checks                                                                                                                                              |
| `POST /__test/delete`       | `{ keys }`                                                                                                                                                                                                              |
| `GET /__test/doc?key=`      | The row as stored, with its revisions; `404` when absent                                                                                                                                                                |
| `GET /__test/csp-reports`   | CSP violation reports sent to `/__csp-report` for this tenant                                                                                                                                                           |
| `POST /__test/media`        | Switches for the tenant's test media store (202, ready after N polls, failed, busy), `throttleMs` (each upload chunk waits) and `holdAfterBytes` (an upload is read that far, then held until it is set back to `null`) |
| `GET /media/<id>`           | A file the test media store holds                                                                                                                                                                                       |
| `GET /__test/changes`       | Successful writes seen by the handlers' `onChange`                                                                                                                                                                      |
| `POST /__test/clock`        | `{ now }`: fixes the store clock (ISO), or `null` for real time                                                                                                                                                         |
| `GET /__test/csp-violation` | A page with an inline `style` attribute, for the guard's own test                                                                                                                                                       |
| `GET /__test/console-error` | A page that logs a console error and throws, for the guard's own test                                                                                                                                                   |

## Timeouts

Tests use Playwright's default 30s timeout, which leaves CI plenty of headroom. On a machine busy with other work,
raise it for a local run rather than in the specs, so a hung test still fails at 30s in CI:

```sh
npm run test:e2e -- --timeout=60000
```

## Firefox workers

The Firefox project runs on at most 2 workers (#24). With Playwright 1.65.0, Firefox's content process segfaults
when several Firefox workers start together on a loaded machine. It shows as `Page crashed` or `Target crashed`,
usually during an axe check, and a rerun passes. Every crash report from macOS is the same null write inside the
browser, so it is a browser bug there, not a chrome one.

Local runs default to half the cores, so the cap lowers the load there. CI already runs 2 workers in total, so the cap
changes nothing on CI. There the crash is rare: 2 in about 70 full suites, and none in 8 full suites plus about 12
suites' worth of Firefox-only axe checks run to reproduce it, so it could not be traced further (#24). If a CI job
fails this way, check that it is a crash, not an assertion failure, before rerunning it, and open an issue if it
starts turning up often. Locally, rerun the spec on its own
(`--project=firefox --workers=1`) rather than adding retries. Retest after a Playwright upgrade and drop the cap once
the crash is gone.
