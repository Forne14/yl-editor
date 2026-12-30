/** Where the mount stands when the outcome lands. */
export type MountState = "mounted" | "destroyed";
/** What the write came to. */
export type Landing = "written" | "needs-page" | "nothing" | "refused" | "caught-up";
/** What the shell may do about it. */
export type LandingEffect = "arrange" | "put-back" | "dress" | "page" | "render" | "field-state" | "announce" | "toast" | "focus" | "timer" | "warn";
export declare function landingEffects(state: MountState, landing: Landing): readonly LandingEffect[];
export declare function allows(state: MountState, landing: Landing, effect: LandingEffect): boolean;
//# sourceMappingURL=list-landing.d.ts.map