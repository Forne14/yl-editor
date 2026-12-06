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

export function landingEffects(state: MountState, landing: Landing): readonly LandingEffect[] {
  throw new Error(`not implemented: ${state} ${landing}`);
}

export function allows(state: MountState, landing: Landing, effect: LandingEffect): boolean {
  throw new Error(`not implemented: ${state} ${landing} ${effect}`);
}
