// What a list write may still do when it lands (#68, value lists contract, ruled in review round 1, C, and round 2):
// one named row per cell of mount state × landing. Pure: the shell's consulting of it is value-lists.test.ts's, one
// test per kind of effect.
import { describe, expect, test } from "vitest";
import { allows, landingEffects, type Landing, type LandingEffect, type MountState } from "./list-landing.ts";

interface Row {
  name: string;
  state: MountState;
  landing: Landing;
  effects: readonly LandingEffect[];
}

const rows: Row[] = [
  {
    name: "mounted, written: the drop goes back, every copy is arranged and dressed again, the editor hears and keeps focus",
    state: "mounted",
    landing: "written",
    effects: ["put-back", "arrange", "dress", "announce", "focus", "toast", "timer", "warn"],
  },
  {
    name: "mounted, a copy needs the page: it is requested and dressed; a drag it ends hears listBusy; a failed request offers Reload",
    state: "mounted",
    landing: "needs-page",
    effects: ["page", "dress", "announce", "toast"],
  },
  {
    name: "mounted, resolved to nothing: the drop goes back (else arranged and dressed, or the page), itemMoveGone, and the page catches up (D6)",
    state: "mounted",
    landing: "nothing",
    effects: ["put-back", "arrange", "dress", "page", "announce", "focus", "warn"],
  },
  {
    name: "mounted, refused (any lifecycle action's conflict or failure): its toast; a drop goes back, else is arranged and dressed, or the page",
    state: "mounted",
    landing: "refused",
    effects: ["put-back", "arrange", "dress", "page", "toast"],
  },
  {
    name: "mounted, caught up: the fields render the adopted content and show their state; the page redraws the lists",
    state: "mounted",
    landing: "caught-up",
    effects: ["render", "field-state", "page"],
  },
  {
    name: "destroyed, written: the copies are arranged as content, with no put-back first and no chrome",
    state: "destroyed",
    landing: "written",
    effects: ["arrange"],
  },
  {
    name: "destroyed, a copy needs the page: no page is requested, so it keeps the order on the page",
    state: "destroyed",
    landing: "needs-page",
    effects: [],
  },
  {
    name: "destroyed, resolved to nothing: the drop goes back, nothing else",
    state: "destroyed",
    landing: "nothing",
    effects: ["put-back"],
  },
  {
    name: "destroyed, refused (a list write, Publish, Discard, Restore or Unpublish): a drop goes back, with no toast",
    state: "destroyed",
    landing: "refused",
    effects: ["put-back"],
  },
  {
    name: "destroyed, caught up: the content renders, with no field state and no page",
    state: "destroyed",
    landing: "caught-up",
    effects: ["render"],
  },
];

const EFFECTS: readonly LandingEffect[] = [
  "arrange",
  "put-back",
  "dress",
  "page",
  "render",
  "field-state",
  "announce",
  "toast",
  "focus",
  "timer",
  "warn",
];

describe("landingEffects: mount state × landing", () => {
  test.each(rows)("$name", ({ state, landing, effects }) => {
    expect([...landingEffects(state, landing)].sort()).toEqual([...effects].sort());
    for (const effect of EFFECTS) expect(allows(state, landing, effect)).toBe(effects.includes(effect));
  });

  test("after destroy() every landing writes content only: no page, swap, chrome, field state, words or timer", () => {
    const content = new Set<LandingEffect>(["arrange", "put-back", "render"]);
    for (const landing of ["written", "needs-page", "nothing", "refused", "caught-up"] as const) {
      for (const effect of landingEffects("destroyed", landing)) expect(content.has(effect)).toBe(true);
    }
  });
});
