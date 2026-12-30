# @yl/editor

In-place editing core: draft/publish `ContentStore`, schema registry, path ops, `editable()`, HTTP handlers and browser chrome. Once production ready, sites will consume it as a git tag and bring their own storage. Details are in `docs/`: `store.md`, `http.md`, `chrome.md`, `access.md`, `paths.md`, `diff.md`.

## Commands

- `npm run verify` runs lint, typecheck and unit tests. It must pass before a PR.
- `npm run build` builds `dist/`. CI runs it too.
- `npm run format` applies Prettier.
- `npx vitest run <file>` runs one test file.
- `npm run test:e2e` builds, then runs the Playwright specs in `e2e/` on Chromium, Firefox and WebKit against the demo
  site in `examples/demo/` (see its README). Install browsers once with `npx playwright install`. `verify` stays
  browser-free. The full run belongs to CI; locally, run only the specs a change touches.
- CI (GitHub Actions, billed by the minute) runs `verify` and `build` on every PR and on `main`, and e2e only when
  `scripts/ci-scope.ts` finds a changed file that can affect it. A new push cancels the PR's running checks.
  A branch with no PR gets no CI; run it by hand with `gh workflow run verify --ref <branch>`.
- Node >=24.

## Design changes need a prototype first

Any change to the visual interface or design needs a hi-fidelity prototype in an HTML file first. Keep prototypes in `docs/specs/artefacts/`. Show it to Yassine and get his approval before building. Decide from the rendered page, not from a text description.

A chrome prototype also settles the host contract, ruled with the look before anything is built: what decides what the
chrome dresses (markup, not layout), what it adds to host markup and how Done gives it back, host CSS it can't support,
interactions with lists, groups and fields, every lifecycle event (Edit, Done, `destroy()`, Discard, Restore, catch-up,
list swap, refresh, a late save), its console warnings, and the known limits. `/next-ticket` §0 has the checklist.
Anything it leaves open is a question for Yassine, never a default picked during the build.

## Public surface

- Public means exports, wire shapes, documented attributes such as `data-edit-value`, and `defaultStrings` keys.
- Since 1.0, a breaking change needs a new major version and Yassine's ruling. Prefer additive changes: mark the old
  export or attribute **Deprecated** in the changelog and keep it until the next major. Semver: a new export, attribute
  or `defaultStrings` key is a minor release; a fix is a patch.
- The four sites adopt from `v1.0.0` through #9 (Adopt in portfolio), #10 (Adopt in the Postgres site), #11 (Adopt
  in the Supabase/PostgREST site) and #91 (Adopt in Coxoe Ink), worked in their own repos: `~/Repos/portfolio`,
  `~/Repos/southoftheriver`, `~/Repos/Tego/skinmenu` and `~/Repos/coxoe`. Don't change them from here; read them only
  as reference. Real-browser testing happens in this repo. Who runs which version is on the ticket board
  (`/next-ticket` §4).
- Every user-visible change goes in `CHANGELOG.md` under `[Unreleased]`. Mark real breaks as **Breaking**. Update the matching doc in `docs/` in the same PR.
- Consumers never edit `node_modules/@yl/editor`. Fixes land here and go back as a new tag.

## Code rules

- `src/http/client.ts`, `src/http/wire-types.ts` and `src/http/limits.ts` must stay free of zod and `src/types.ts` (enforced by `client-isolation.test.ts`). Chrome code ships to the browser too, so don't pull zod into it at runtime.
- `WireDocument` must stay identical to `StoredDocument` (compile-time guard in `src/http/wire.ts`).
- Custom stores must pass the contract suite (`src/contract.ts`). Store behaviour changes go there as well.
- Schema changes are new numbered files in `migrations/`. Never edit a shipped migration. Say in the changelog that it must be applied before upgrading.
- Chrome text goes through `src/chrome/strings.ts` so hosts can override it.
- Hosts run strict CSPs, so chrome output has no inline `style=` attributes or inline scripts. Dynamic positions are set only as CSS custom properties through `style.setProperty` (`fields.ts`, `widgets.ts`), which CSP allows.
- Chrome must meet WCAG 2.2 AA: full keyboard operation and visible focus.
- Chrome geometry is read from rendered boxes, never parsed from CSS. Custom properties compute to their unresolved
  token (`1rem`, `calc()`), so read a pad from where the frame is drawn, a border or outline from its real computed
  property (`border-left-width`, `outline-offset`), and measure in the host element's padding box (`clientLeft`,
  `clientWidth`). Measure after the classes that style it are on. Layout positions things; it never decides what the
  chrome dresses (which fields, groups or items): that is decided from the markup at scan, attach, swap and refresh.
- Host markup comes back exactly as found. Done and `destroy()` restore every class, attribute and child the chrome
  added, including a `class` attribute the host never had, whichever part lets go first. While not editing, the
  chrome writes no classes or attributes to host markup (content renders are the only writes). Chrome nodes added to
  host elements are documented, with any `:first-child` / `:last-child` effect.
- Chrome rules in `chrome.css` that style the chrome's own surfaces are scoped to `.cms-root`, so they never match a
  host element that carries the same class.
- Chrome tests run in happy-dom, which doesn't prove browser behaviour. Say so when reporting chrome work unless it was run in a real browser.
- Test logic changes. Use descriptive names. Comment only a non-obvious why. Never commit secrets or `.env` files.

## Testing: one layer per kind of claim

Rules go in a functional core, the browser in a thin shell (pilot: #64, the media field lifecycle). Test each claim once,
at the lowest layer that can prove it:

- **Rules** (what a field, list or task does on each lifecycle event) live in pure functions,
  `(state, event) → { state, effects }`, with no DOM, timers or `fetch`. Test them table-driven, one named row per cell
  of the approved lifecycle table, plus a property test over random event sequences against the invariants.
- **The shell** (DOM wiring, effects carried out, host markup restored exactly) gets happy-dom tests. Each covers a
  kind of effect, never a lifecycle permutation.
- **Real-browser facts** (geometry, focus, keyboard, CSP, drag and drop, axe) get e2e, a few specs per contract.
- Every test names the rule it guards. A test that repeats a lower layer's proof is deleted. New code with a lifecycle
  table starts as a core; existing code moves there when a ticket touches it.

## Git and release

- Work is tracked in GitHub issues. Branch from `main` and PR back to `main`. Use `Closes #n` only when the issue is really finished. Commits are `type(scope): summary`.
- CI `verify` is the automated gate. There is no CodeRabbit here: run the `code-review` skill on any PR that changes code before merging, and again after each round of fixes, until a round finds no severe or major issues and at most a few minor ones. If two or three rounds keep finding the same kind of bug, take the product decision behind it to Yassine as an in-situ artefact instead of patching further. Pre-existing bugs a review finds in code the PR touches are fixed in the same PR, but listed apart: they don't decide whether a round is clean.
- Release: bump the version and date the changelog in a `chore: release X.Y.Z` commit on `main`, wait for that commit's CI to be green, then start the `release` workflow on it: first a rehearsal, `gh workflow run release --ref main -f tag=vX.Y.Z`, then the same with `-f dry_run=false`, which tags and pushes. It runs `scripts/release.mjs`, so nobody runs the suite or the build on a laptop. Branches never track `dist/`; it exists only on the tag.
