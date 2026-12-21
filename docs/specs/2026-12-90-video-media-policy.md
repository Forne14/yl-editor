# #90 video media: build policy (draft for plan review, 2026-12-21)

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
  pauses and keeps it paused until the pointer leaves or focus leaves. A touch `pointerenter` (hybrid device) never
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

## Open questions (for the plan review, then Yassine)

1. **A's focus target.** Reading above: one focusable control on the preview (B's 44 px corner control), which
   plays on focus in hover mode and shows the pause state while playing, so the pause and the focus are the same
   element and Tab-to-pause can't blur-stop it first. Alternative: the whole preview is focusable (`tabindex`, role
   button). Recommend the control.
2. **Stop shows the poster** (Live Photo), rather than freezing on the last frame. Recommend the poster.
3. **The pause control's look in hover mode**: B's corner control in its pause state, appearing while playing and
   replacing the "Hover to play" chip. The board drew A without it (the WCAG condition came with the pick).
   Recommend reusing B's control as drawn, no new visual.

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
