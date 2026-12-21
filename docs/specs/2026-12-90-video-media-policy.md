# #90 video media: build policy (ruled 2026-12-21)

Ticket: #90 (Chrome: render and edit video media values, a still plus a loop). Approved board:
`docs/specs/artefacts/2026-12-video-media.html`, **option A** (not the board's B), picks recorded on the issue
(2026-12-15). This file turns the board's host contract (§5), its lifecycle and ownership tables (§6) and its browser
facts (§7) into build rules, adapts the preview rules to option A, and lists what the board leaves open. Code reviews
take every **ruled** line as settled. A finding that contradicts one goes to Yassine; nobody patches around it.

Gate question: does anything finish later, or get shared? **Yes.** Later: the upload and its job poll (unchanged, the
image rules), `play()` promises on the preview, the poster and video loads, a content render landing after a newer one.
Shared: the session render cache and the upload task (unchanged), the session-wide blob-preview switch (a second one,
for video). New owned things: the preview's blob URL and the preview's playback (the popover's), and one write into
the host's `<video>` (poster, sources, one `load()`). The host keeps the page's playback.

## Ruled (the board and the picks)

- **R1 Markup decides.** A video field is a `<video>`, or a wrapper holding exactly one `<video>` and no other
  candidate (`findTarget` already returns kind `video`). Never layout. The chrome never creates a `<video>`: an empty
  wrapper stays an image field and still inserts an `<img>`. The host sizes an empty `<video>` (documented host duty).
- **R2 What a render writes** (only on the `<video>`, only when a render lands, `media-render.ts`):
  - `poster` from `render.poster`; removed when the render has none (allowed, one warning per field per mount).
  - With `<source>` children: each existing `<source>` gets `src` and `type` from `render.sources[i]` in order, in
    place; surplus entries are added after the last source or removed. A video source keeps **one URL in
    `sources[i].srcset`** (no wire change), written as `<source src>`. The video's own `src` is never added.
  - Without `<source>` children: `src` from `render.src`. With both: `src` wins by the spec, the chrome writes `src`,
    leaves the children and warns once.
  - Then **`load()` once, only when a URL changed**. A video paused before the write is paused after (`pause()` right
    after `load()`). The chrome **never calls `play()` on host markup**; a playing video plays again through the
    host's own `autoplay`.
  - Never touched: `muted`, `loop`, `playsinline`, `autoplay`, `controls`, `preload`, `width`, `height`, `class`,
    `style`, `crossorigin`, `<track>`, aria, any other element. URLs only into `poster`, `src`, `<source src>`.
  - The widget's `blob:` preview never reaches host markup. **Nothing is written to the page until Done** (as images).
- **R3 Giving it back.** While editing, the field carries what every field carries; Done and `destroy()` take it off,
  including a `class` attribute the host never had. The content render stays after Done, as for images. Discard,
  Restore, Esc-after-save and Take theirs restore the host's markup through the render record: each attribute's
  before-value and each inserted or removed `<source>` with its place, undone in reverse (an attribute the host never
  had is removed), then the same one-`load()` and paused-stays-paused rule. A second restore does nothing.
- **R4 Alt.** A video field is decorative with no Alt field: the widget stores `{ id, alt: "", decorative: true }`.
  No "no alt text" publish note for a video field.
- **R5 Popover wording follows the target**: a `<video>` target, else a field whose `accept` tokens are all `video/*`
  or video extensions. New `defaultStrings` keys (board §4): `mediaAddVideo`, `mediaEmptyVideo`, `mediaChooseVideo`,
  `mediaDropHintVideo`, `mediaRemoveVideo`, `mediaPlayVideo` ("Play loop"), `mediaPauseVideo` ("Pause loop"),
  `mediaVideoProcessing` (the processing line stays), `mediaPlayHint` ("Hover to play"), `mediaTapHint` ("Tap to play").
  The type-name table shows `video/quicktime` as `MOV`, as the board says (today `QuickTime`). A video field shows no `mediaAcceptsSize`.
- **R6 Local preview.** Only for a type the engine can play (`canPlayType` not `""`) and at most **50 MB**, else the
  plain tile and `mediaNoPreview`. Proven by e2e with a 40 MB file. CSP needs `media-src blob:`; the first `error` or
  `securitypolicyviolation` (`media-src`) on a video preview turns **video** previews off for the session (a switch
  separate from the image one).
- **R7 Warnings** (one per field element per kind per mount, re-checked on refresh and swap). Removed: "video fields get
  no content render yet". New: a lazy loader (`data-src` on the video or a `<source>`); `src` plus `<source>`
  children; `autoplay` without `muted`; `<source media>` (art direction); a render kind that doesn't match the target
  (image render on a video, video render on an image: nothing written, `cms:change` only); a ready video with no
  poster.
- **R8 Known limits** (rulings, not to be re-raised): a still and a loop stacked in one box (the top one takes the
  click, the other is reached by Tab); no transcoding, codec detection or duration (the row shows
  `{name} · {w} × {h}`); a render without a poster shows the browser's first frame; real iOS is untested (Playwright
  WebKit is desktop); `prefers-reduced-motion` does not stop a host's `autoplay` (measured in all three engines), so
  honouring it on the page is the host's; CSS `background-image` posters and `data-src` loaders render from
  `cms:change`; `display: none` videos are skipped; `pointer-events: none` or a covering overlay is the host's to lift.
- **R9 Lifecycle and ownership**: the board's §6 tables stand as written for the upload task, the job poll, the session
  cache, the host's playback and the loads (no change from the image rules; a video job just takes longer). The blob
  URL is the popover's, revoked at close on every path. Only the preview's playback changes for option A (below).

## Option A: the preview's playback (ruled, with the WCAG 2.2.2 build condition)

The popover owns the preview `<video>`, always `muted`, `loop`, `playsinline`, `preload="metadata"`, never `autoplay`.
Rules live in a pure core, `src/chrome/media-video-core.ts`, `(state, event) → { state, effects }`.

- **Inputs that decide the mode**, read when the preview mounts and on change: `(hover: hover)` and
  `prefers-reduced-motion: reduce`. **Hover mode**: hover-capable and motion allowed. **Button mode**: no hover, or
  reduced motion.
- **Hover mode**: poster first, the chip says `mediaPlayHint`. A mouse or pen `pointerenter` on the preview plays;
  `pointerleave` stops. Keyboard focus on the preview's control plays; `blur` stops. While it plays, a **visible pause
  control** is shown (the control's pause state, named `mediaPauseVideo`); pressing it, or Space or Enter on it,
  pauses and keeps it paused until the pointer and focus have both left (M17). A touch `pointerenter` (hybrid device) never
  plays: a tap goes through the control as in button mode.
- **Button mode** (B's control): poster first; touch shows the `mediaTapHint` chip, reduced motion shows no chip. Only
  a press plays; the control turns to pause; a press pauses. Leaving the preview does not stop it in button mode,
  because the owner started it.
- **Stop** means pause and show the poster again. Every mode stops on: popover close (every path), leaving ready
  (Replace, an upload starts), a hidden tab (`visibilitychange`), reduced motion turning on, an `error` event
  (then `mediaNoPreview`).
- **Promises.** Each `play()` carries a generation. A result that isn't the newest, and any `AbortError`, changes
  nothing. `NotAllowedError` puts the control back to "Play loop" and switches that preview to button mode.
- **Cleanup** (the popover's): `pause()`, remove `src`, `load()` to free the decoder, remove the element, revoke the
  blob URL. It never outlives the popover; a task handed to the background carries no playback.

## Plan review rules (mechanical, 2026-12-21)

The plan review (reviewer, 37 items, 4 claims spot-checked by the lead, all true) added these. Numbers are the review's.

Host write and restore:

- **M1 Paused intent.** Never read from `paused` alone: `load()` sets it with no event. Per host video the chrome
  keeps a weak note `held`, set when it re-paused the video, cleared the first time the video is seen not paused.
  Re-pause after `load()` only if `held`, or `paused && !ended && (!autoplay || played.length > 0 || readyState === 4)`.
  Read it after `cms:change` and the ticket re-check, immediately before the first write (M12). e2e: two renders back
  to back on a playing autoplay video leave it playing; a held video stays held across two renders.
- **M3 One `load()` per restore.** `restoreRender` stays DOM-only. `restore()` reads paused intent once, undoes all
  writes, then calls `load()` at most once, only if `src` or the source list changed, and only on a video that is
  connected and still `findTarget(field).video`.
- **M4 Restore is per element.** A change whose element is no longer inside the field's current target video is
  skipped. A re-inserted `<source>` whose sibling is gone goes after the last remaining `<source>`, never after a
  `<track>`. A host change to `poster`, `src` or a source made after the chrome's write is overwritten by restore, as
  for images (documented). happy-dom rows: host removed an inserted source; host replaced the video; host added one.
- **M6 No value** (Remove, Discard of a never-published document): remove `poster`, the video's `src` and every direct
  `<source>` (recorded), then `load()`. The `<video>` element is never removed, in a wrapper too. Limit: the next
  render then takes the `src` branch (one format) until the host re-renders. Documented.
- **M8 Same id as last written: no write, no `load()`.**
- **M9 "A URL changed"** means the video's `src`, a `<source>`'s `src` or `type`, or the set of sources differs
  (attribute text). Never for a poster-only change. Limit: a relative host URL against an absolute render URL counts
  as a change once (documented).
- **M10 Sources are `:scope > source`.** Candidates inside a `<video>` (fallback content) are not counted by
  `findTarget`, so `<video>…<img></video>` in a wrapper is one video, not many.
- **M11** A video source whose trimmed `srcset` holds whitespace (several candidates, a descriptor) is skipped with one
  warning. The top-level `render.srcset` is ignored for video.
- **M13** A video playing without `autoplay` (host script, `controls`) stops at every render: documented (restart from
  `cms:change`, or `preventDefault()`). `ended` does not count as paused.
- **M14 Warnings.** One `MediaWarningKind` per warning. "autoplay without muted" tests the `muted` property, not the
  attribute (React). The `data-edit-item` warning covers a `<video>` that is itself an item.

Popover and preview:

- **M15 Focus.** A video field's primary control is never the preview control (focus plays in hover mode; nothing
  plays at open or at ready). Proposed: Done in running (aria-disabled) and ready, Replace in current (Q-F below).
- **M16** The preview sets `video.muted = true` as a property before `src`. e2e asserts `muted` and that an
  unactivated `play()` resolves.
- **M17 Hover-mode state** is `{ hover, focus, userPaused }`; it plays iff `(hover || focus) && !userPaused`.
  `userPaused` clears only when hover and focus are both false, or on a press (which plays). One table row per
  combination.
- **M18** A focus that arrives between a `pointerdown` on the control and its `click` is not a play trigger. A
  `pointerenter` from touch, or with a button down, never plays. Programmatic focus never plays.
- **M19** One persistent button for play and pause (label and icon swap). Before the preview is replaced or hidden,
  focus moves to the view's primary control. At rest in hover mode the control stays in the tab order (never
  `hidden` or `display: none`).
- **M21 Two switches, classified by `effectiveDirective`:** `img-src` flips the image switch, `media-src` the video
  switch, anything else neither. Only an element whose `src` is the blob can flip one. `resetMediaWidgetSession()`
  resets both. e2e on three engines, including the fallback from `default-src`.
- **M22 Teardown is not a failure.** Cleanup and every stop first bump the generation and detach `error`, then pause,
  remove `src`, `load()`, remove the element, revoke last. Any rejection other than `AbortError` and
  `NotAllowedError` puts the control back to "Play loop". Property invariant: no effect after close.
- **M23 Stop** is `pause()`, `currentTime = 0`, and showing a poster layer (`<img alt="">` over the video); with no
  poster, the first frame. Never `load()` on stop.
- **M24 Mode changes** (`(hover: hover)`, reduced motion either way, the `NotAllowedError` switch) stop and clear
  `userPaused`. Blur does not stop in button mode. After a hidden tab or window blur it stays stopped until a new
  enter, keyboard focus or press; focus regained by window activation does not play. The popover owns two
  `matchMedia` listeners, one `visibilitychange` and the preview's listeners, released in `destroy`. No `matchMedia`
  means button mode.
- **M26** A video field's file input falls back to `video/*`. A video field's popover handles no paste (it would abort a
  running upload). The "video extensions" of R5 are a fixed list: `.mp4`, `.m4v`, `.webm`, `.mov`, `.ogv`.
- **M28 One predicate, `isVideoField(field)`** (R5's rule), used for wording, hiding Alt, `decorative: true` on new
  values, and every alt-missing surface (chip, description, publish note), legacy `{ id }` values included.
- **M35** The row thumbnail of a local video is measured in all three engines; the plain thumb with the glyph if
  `loadeddata` has not fired.

Tests, demo, docs:

- **M34** Demo CSP gains `media-src 'self' blob:`. The 40 MB file is built at run time as `e2e/large-upload.ts` does
  (never committed, no ffmpeg in CI); the demo's `MEDIA_MAX_BYTES` takes it. Specs for M1, M16, M21, and a
  `<video controls>` field (a click or Space opens the popover, no playback toggle). Park the mouse off the preview
  before any "nothing plays" assertion.
- **M36** `docs/store.md` and `docs/http.md` define the video render: `src` a video URL, each `sources[i].srcset` one
  URL, `poster` optional. A contract row if the media contract covers render shape.
- **M37 Changelog:** the new keys; `QuickTime` becomes `MOV`; the "no content render yet" warning is gone; a
  `<video>` field is now written (opt out with `preventDefault()`); CSP needs `media-src blob:`.

## Rulings (Yassine, 2026-12-21: every question as recommended)

Ruled on the page https://claude.ai/artifact/XrFaToznk1jrAnZVjSxrNP. Each line below is now a rule, the recommendation as
written; Q-K's copy ships as drafted.

- **Q-A Pause control's look** (rendered frames in the board's §2.5): B's corner control in its pause state, the chip
  hidden while playing; at rest in hover mode the control shows beside "Hover to play". Focus lands on that control.
  Stop shows the poster. Recommend as drawn.
- **Q-B Paused in doubt** (review 2): a host video that hasn't started its `autoplay` yet reads as paused. Recommend
  **don't pause in doubt**, and document: a host that holds its loop paused removes `autoplay`, or pauses again on
  `cms:change`.
- **Q-C Render with no sources, or `src` not among them** (5). Recommend: with `<source>` children, write `sources` in
  order, then `render.src` as a last `<source>` (no `type`) unless already listed. Define `src` for video in the docs.
- **Q-D Hosts that followed today's warning** (7) now get the chrome's write too. Recommend a minor release with a
  "Changed" note pointing at `preventDefault()`.
- **Q-E Video previews off for the session** (20). Recommend only a `media-src` violation turns them off; an `error`
  (HEVC `.mov`, a corrupt or 0-byte file) tiles that one file.
- **Q-F First focus** (15): Done (running, ready) and Replace (current). Recommend yes.
- **Q-G Filled view's preview** (25): the host video's `currentSrc` and `poster`, no request; the resolved render when the
  host video has no source. Recommend yes.
- **Q-H `<video>` target with no `accept`** (27): implies `video/*` for the early refusal, so an image dropped on a
  loop is refused. Recommend yes. The preview follows `render.kind`.
- **Q-I Empty video field** (29, frame in §2.5): empty means no `src` and no `<source src>`; a wrapper gets
  `data-cms-empty` "Add video", a `<video>` field gets the description only. Recommend as drawn.
- **Q-J Remove** (30) on a `<video>` field too, not only a wrapper. Recommend yes.
- **Q-K New copy** (31): `mediaReadyAnnounceVideo` (no alt step), `mediaMissingVideo` ("The video saved here…"),
  `mediaAnyVideo` (for `video/*`), and a `.webm` → `WebM` entry. Copy is yours; drafts in the board's §2.5 if drawn.
- **Q-L The blob at ready** (32): torn down and revoked at ready; the preview uses only the render. Recommend yes.

## Build shape

- One brief, Opus (chrome, lifecycle). Owns `src/chrome/media-video-core.ts` (new), `media-render.ts`,
  `media-widget.ts`, `media-value.ts`, `strings.ts`, `chrome.css`, their tests, the demo (`?video=1` page with a still
  plus a loop, a demo `MediaStore` path for video that answers a job and a fixed poster, small committed MP4/WebM/WebP
  fixtures made with ffmpeg) and `e2e/media-video.spec.ts`. The lead writes `CHANGELOG.md` and `docs/chrome.md`.
- Tests, one layer per claim: the preview table and the render-plan rules (what to write, restore, when to `load()`
  and re-pause) in the pure core, table-driven plus a property test (any event sequence: at most one live `play()`
  generation, stopped after close, never `play()` on host markup); happy-dom for the shell's effects (attributes and
  sources written and restored exactly, blob revoked on every close path); e2e on three engines for browser facts
  (a render lands and the page's `<video>` switches source after `load()`, paused stays paused, hover and focus play
  and leave and blur stop in the preview, the 40 MB local preview, `media-src blob:` under the demo CSP).
