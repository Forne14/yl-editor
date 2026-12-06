// What a list write may still do when its outcome lands (#68, value lists contract: ruled in review round 1, C, and
// round 2). Pure: the shell asks before each effect.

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
    "needs-page": ["page", "dress", "toast"],
    nothing: ["put-back", "arrange", "page", "announce", "focus", "warn"],
    refused: ["put-back", "arrange", "toast"],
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
