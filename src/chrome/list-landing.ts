// What a list write may still do when its outcome lands (#68, value lists contract: ruled in review round 1, C, and
// round 2). Pure: the shell asks before each effect.
//
// Invariants of the area (the table here, its consulting in mount.ts):
// - One rule. Every effect a list write's outcome or a catch-up can have (an arrange, a put-back, a re-dress, a page
//   request, a render, a field state, words, focus, a timer, a warning) is carried out only when `allows` says so. The
//   shell asks through `may` in mount.ts, which adds only the mount state; no branch of the shell decides it otherwise.
// - Each site asks the cell of what actually landed: a written move's arrange and re-dress ask `written`; a drop that
//   wrote nothing asks `nothing` or `refused` as `listWrite` reports it; a catch-up asks `caught-up`; a copy only the
//   page can show asks `needs-page`. A caller asks its own cell for `page` before it queues a swap; the swap run is then
//   a page landing and asks the `needs-page` row for what it does (the request, dressing what it brings, `listBusy`,
//   Reload). A field save, a task or a dressing is no landing: those paths ask `destroyed` alone.
// - `refused` covers every lifecycle action that fails (Publish, Discard, Restore, Unpublish and the list writes): they
//   share `lifecycle` in mount.ts, so after `destroy()` none of them shows a toast. The caller still gets the error.
// - After `destroy()` only content is written (arrange, put-back, render): never a page request, chrome, a field state,
//   words, focus, a timer or a warning. No mounted row is narrower than what the shell does while mounted.

/** Where the mount stands when the outcome lands. */
export type MountState = "mounted" | "destroyed";

/** What the write came to. */
export type Landing = "written" | "needs-page" | "nothing" | "refused" | "caught-up";

/** What the shell may do about it. */
export type LandingEffect =
  | "arrange"
  | "put-back"
  | "dress"
  | "page"
  | "render"
  | "field-state"
  | "announce"
  | "toast"
  | "focus"
  | "timer"
  | "warn";

/**
 * The table. Mounted, each landing does what the list's rules say (the contract's lifecycle table). After `destroy()`
 * the markup is the host's again, so a late write may only write content: arrange the copies in the stored order (a
 * written move, as Done does), put a drop's element back when nothing was written, render a catch-up's content. Never a
 * page request or swap, chrome dressed again, a field state, an announcement, a toast, focus, a timer or a warning; and
 * a written drop is not put back first, so a copy that can't be arranged keeps the order the editor dropped.
 */
const TABLE: Readonly<Record<MountState, Readonly<Record<Landing, readonly LandingEffect[]>>>> = {
  mounted: {
    written: ["put-back", "arrange", "dress", "announce", "focus", "toast", "timer", "warn"],
    "needs-page": ["page", "dress", "announce", "toast"],
    nothing: ["put-back", "arrange", "dress", "page", "announce", "focus", "warn"],
    refused: ["put-back", "arrange", "dress", "page", "toast"],
    "caught-up": ["render", "field-state", "page"],
  },
  destroyed: {
    written: ["arrange"],
    "needs-page": [],
    nothing: ["put-back"],
    refused: ["put-back"],
    "caught-up": ["render"],
  },
};

export function landingEffects(state: MountState, landing: Landing): readonly LandingEffect[] {
  return TABLE[state][landing];
}

export function allows(state: MountState, landing: Landing, effect: LandingEffect): boolean {
  return TABLE[state][landing].includes(effect);
}
