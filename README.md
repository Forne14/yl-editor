<div align="center">

# @yl/editor

**In-place editing for server-rendered sites.** Editors change the text on the live page and publish it. Drafts and
revisions sit underneath.

[![verify](https://github.com/Forne14/yl-editor/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/Forne14/yl-editor/actions/workflows/verify.yml)
[![tag](https://img.shields.io/github/v/tag/Forne14/yl-editor?sort=semver&label=tag)](https://github.com/Forne14/yl-editor/tags)
[![licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
![Node >=24](https://img.shields.io/badge/node-%3E%3D24-339933)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6)
![Tested on Chromium, Firefox and WebKit](https://img.shields.io/badge/tested%20on-Chromium%20%C2%B7%20Firefox%20%C2%B7%20WebKit-555)
![WCAG 2.2 AA target](https://img.shields.io/badge/WCAG-2.2%20AA%20target-0a7)

<img src="docs/images/editing.png" width="800" alt="The editor chrome on the demo page: dashed outlines on each field, a text field open, and the bar with Done, Discard and Publish">

</div>

**Working as an agent in a host repo?** Start with [`docs/agents.md`](docs/agents.md): the task to API table, the rules that bite and how to check your work.

## Why

- **Edit where the content lives.** Editors select a field on the page, change it, and see the result. No separate
  admin screen for copy.
- **Drafts and publishing.** Visitors see the published version. Editors see the draft. Every publish keeps a revision.
- **Safe by default.** Every write is checked against the document it touches. Visitors get no editor markup, script
  or stylesheet.
- **Your storage, your sign-in.** The package keeps the content model. You bring the database, the roles and the page.
- **Works under a strict CSP.** The chrome uses no inline scripts or styles.

> Editing a page happens in place. Anything list-shaped, person-shaped or number-shaped belongs in a back office.

## What's in the box

| Import                         | What it gives you                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `@yl/editor`                   | The `ContentStore`, `SchemaRegistry` and `Access` seams, prototype-safe path operations and `editable()` field addressing |
| `@yl/editor/sqlite`            | `createSqliteContentStore()`, a store for apps on one box; its SQL lives in `migrations/`                                 |
| `@yl/editor/contract`          | `runContentStoreContract()`, the store lifecycle suite to run against your own store (needs `vitest`)                     |
| `@yl/editor/access`            | Permission atoms, a catalogue, a role engine and `documentAccess()`, which maps document types to atoms                   |
| `@yl/editor/http`              | `createContentHandlers()`, framework-neutral `Request` to `Response` edit endpoints, and the zod schemas of their bodies  |
| `@yl/editor/client`            | `createContentClient()`, a typed client for those endpoints, with the wire types; free of zod, for the browser            |
| `@yl/editor/chrome`            | `mountEditor()`, the framework-free in-page editing island                                                                |
| `@yl/editor/chrome/chrome.css` | The chrome's stylesheet                                                                                                   |
| `@yl/editor/richtext`          | The rich text widget, built on TipTap (optional peer dependencies); see `docs/chrome.md`                                  |

The core depends on zod and TypeScript only. The package ships the `MediaStore` interface, its contract suite
(`runMediaStoreContract`) and the media routes, but no storage. You write that store over your own storage (see
`docs/store.md`).

## How the pieces fit

The server renders each editable field with `editable()`, only for a signed-in editor. The chrome finds those fields
and talks to the handlers you mount at `/api/content`. The handlers ask `Access` before every write, then call your
store.

```mermaid
flowchart LR
  V["Visitor"] --> PV["Your page<br/>published, no editor bytes"]
  E["Editor"] --> PE["Your page<br/>draft, editable() attributes"]
  PE --> CH["Chrome island<br/>(package)"]
  CH -->|"/api/content"| HD["Content handlers<br/>(package)"]
  HD --> AC["Access<br/>(your catalogue)"]
  HD --> CS["ContentStore<br/>(shipped SQLite, or yours)"]
  HD --> MS["MediaStore<br/>(yours)"]
```

`@yl/editor/sqlite` ships a `ContentStore` for sites on one box. Any other store you write yourself and test with the
contract suite.

## Install

Releases are git tags, and nothing is on the npm registry. Pin a tag, never a branch. Tags carry the built `dist/`, so
installing needs no build step and runs no install scripts.

```json
"@yl/editor": "github:Forne14/yl-editor#v2.1.0"
```

You need Node 24 or later. `zod` is a required peer. The others are optional: `better-sqlite3` (for
`@yl/editor/sqlite`), `vitest` (for `@yl/editor/contract`) and TipTap 3 (`@tiptap/core`, `@tiptap/pm`,
`@tiptap/starter-kit`, for `@yl/editor/richtext`).

## Quick start

[`docs/adopting.md`](docs/adopting.md) takes a host site from install to a working editor: store, access, server, page
and chrome, then upgrades. It ends with a checklist for each kind of host. The demo site in `examples/demo/` shows the
same steps running.

## Documentation

- [`docs/agents.md`](docs/agents.md): the page an agent reads first, with a task to API table and the rules that bite
- [`docs/adopting.md`](docs/adopting.md): adopting the package in a host site, from install to upgrades
- [`docs/store.md`](docs/store.md): the `ContentStore` lifecycle and writing your own store
- [`docs/access.md`](docs/access.md): permission atoms, roles and the `Access` seam
- [`docs/http.md`](docs/http.md): the edit endpoints and their wire format
- [`docs/chrome.md`](docs/chrome.md): mounting the editing chrome
- [`docs/paths.md`](docs/paths.md): the path grammar and stable item keys
- [`docs/diff.md`](docs/diff.md): `diffPayloads`, a structural draft-vs-published diff
- [`CHANGELOG.md`](CHANGELOG.md) and [`SECURITY.md`](SECURITY.md)

## Commands

| Command                     | What it does                                         |
| --------------------------- | ---------------------------------------------------- |
| `npm install`               | Installs dev dependencies                            |
| `npm run verify`            | Lint, check and test; needs to pass before a tag     |
| `npm run build`             | `tsc` to `dist/`, then copies stylesheets alongside  |
| `npm run release -- vX.Y.Z` | Verifies, builds and tags a release carrying `dist/` |
| `npm run test:e2e`          | Builds, then runs the Playwright specs on the demo   |
| `npm run format`            | Prettier, writing changes                            |

## Releasing

Tag, never publish. The `release` workflow makes the tag on GitHub, so nobody runs the suite or the build on a laptop.

1. In one `chore: release X.Y.Z` commit on `main`: bump `version` in `package.json` and `package-lock.json`, put the
   `Unreleased` entries of [`CHANGELOG.md`](CHANGELOG.md) under a `## [X.Y.Z] - YYYY-MM-DD` heading, and update the
   pinned version here and in [`docs/adopting.md`](docs/adopting.md).
2. Wait until that commit's `verify` run is green, e2e included. Merge nothing else until the tag is pushed: the
   workflow only releases the tip of `main`.
3. Rehearse. This does everything except the push, and its summary lists the commits that will ship:

```sh
sha="$(gh api repos/Forne14/yl-editor/commits/main --jq .sha)"
gh workflow run release --ref main -f tag=vX.Y.Z -f sha="$sha"
```

4. When the rehearsal is green and its list is right, release the same commit, in the same shell:

```sh
gh workflow run release --ref main -f tag=vX.Y.Z -f sha="$sha" -f dry_run=false
```

5. Watch each run with `gh run watch`, then check the tag: `git ls-remote --tags origin vX.Y.Z`.

The workflow runs `npm run release`. It refuses unless the tree is clean, the tag matches `package.json`, the tag is new and the changelog
has the version's section. It runs `verify` and a clean `build`, then adds a release commit with `dist/` on top of
`HEAD` and tags it. The branch doesn't move, and `dist/` stays untracked on branches. `--dry-run` does everything
except create the tag. The script itself never pushes.

Keep `version` in `package.json` equal to the latest tag. A change that breaks a consumer is a minor tag while below
1.0, and the tag message says so. Consumers upgrade by bumping the tag in their own `package.json`.

## Licence

MIT. See [`LICENSE`](LICENSE).
