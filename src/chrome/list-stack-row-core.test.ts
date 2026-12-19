// Which stacked list the editing bar's row shows, and when (#83, D7): one named row per cell of the rules at the top of
// list-stack-row-core.ts, then a property test of random sequences (scroll ratios, focus moves, presses, removals and
// their Undo expiring, the phone layout, Done and Edit) against its invariants. Pure: the observer, the focus and the
// media query are the mount's (list-stack.test.ts, e2e/lists-stack.spec.ts).
import { describe, expect, test } from "vitest";
import {
  initialRow,
  LEAVE_UNDER,
  onScreen,
  rowStep,
  SHOW_AT,
  type RowEffect,
  type RowEvent,
  type RowState,
} from "./list-stack-row-core.ts";

/** Runs `events` from `state`, returning the last state and every effect on the way. */
function run(events: readonly RowEvent[], state: RowState = initialRow): { state: RowState; effects: RowEffect[] } {
  const effects: RowEffect[] = [];
  for (const event of events) {
    const step = rowStep(state, event);
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects };
}

const edit = (
  lists: readonly string[] = ["x"],
  extra: Partial<Extract<RowEvent, { type: "edit" }>> = {},
): RowEvent => ({
  type: "edit",
  lists,
  focus: undefined,
  typing: false,
  compact: false,
  ...extra,
});
const ratio = (id: string, value: number): RowEvent => ({ type: "ratio", id, ratio: value });
const focus = (id: string | undefined, typing = false): RowEvent => ({ type: "focus", id, typing });

describe("on screen (B19)", () => {
  test("B19: the visible height over the list's own height, for a list shorter than the window", () => {
    expect(onScreen(100, 400, 800)).toBe(0.25);
  });

  test("B19: over the window's height for a list taller than the window: a full-height view is all of it", () => {
    expect(onScreen(800, 2400, 800)).toBe(1);
    expect(onScreen(80, 2400, 800)).toBe(0.1);
  });

  test("B19: a box with no height, or nothing visible, is 0, never a division by zero", () => {
    expect(onScreen(0, 0, 800)).toBe(0);
    expect(onScreen(10, 0, 800)).toBe(0);
    expect(onScreen(0, 400, 800)).toBe(0);
  });
});

describe("when the row shows (B3, two thresholds)", () => {
  test("B9, Q2: Edit with focus in a stacked list shows it at once, before any ratio is read", () => {
    const { state, effects } = run([edit(["x", "y"], { focus: "y" })]);
    expect(state.shown).toBe("y");
    expect(effects).toEqual([{ type: "show", id: "y", was: undefined }]);
  });

  test("B3: Edit with no focus shows nothing until a quarter of a list is on screen", () => {
    expect(run([edit()]).state.shown).toBeUndefined();
    expect(run([edit(), ratio("x", 0.2)]).state.shown).toBeUndefined();
    expect(run([edit(), ratio("x", SHOW_AT)]).state.shown).toBe("x");
  });

  test("B3: once shown it stays down to a tenth, and leaves under it", () => {
    const shown = run([edit(), ratio("x", 0.5), ratio("x", 0.15)]).state;
    expect(shown.shown).toBe("x");
    expect(run([ratio("x", LEAVE_UNDER)], shown).state.shown).toBe("x");
    const gone = run([ratio("x", 0.09)], shown);
    expect(gone.state.shown).toBeUndefined();
    expect(gone.effects).toEqual([{ type: "show", id: undefined, was: "x" }]);
  });

  test("B3: after leaving, it needs a quarter again to come back (no flicker between the thresholds)", () => {
    const gone = run([edit(), ratio("x", 0.5), ratio("x", 0.05), ratio("x", 0.2)]).state;
    expect(gone.shown).toBeUndefined();
    expect(run([ratio("x", 0.3)], gone).state.shown).toBe("x");
  });

  test("B3: focus inside a list keeps it shown whatever its ratio, and it leaves once focus goes", () => {
    const focused = run([edit(), ratio("x", 0.5), focus("x"), ratio("x", 0)]).state;
    expect(focused.shown).toBe("x");
    expect(run([focus(undefined)], focused).state.shown).toBeUndefined();
  });

  test("B3: a ratio for a list that isn't dressed changes nothing", () => {
    const state = run([edit()]).state;
    expect(rowStep(state, ratio("z", 1))).toEqual({ state, effects: [] });
  });
});

describe("which list (B2, B20)", () => {
  test("B2: nothing engaged, the list with the most on screen", () => {
    expect(run([edit(["x", "y"]), ratio("x", 0.4), ratio("y", 0.9)]).state.shown).toBe("y");
  });

  test("B2: a tie goes to the first in page order", () => {
    expect(run([edit(["x", "y"]), ratio("y", 1), ratio("x", 1)]).state.shown).toBe("x");
  });

  test("B2: a focus in another stacked list switches to it", () => {
    const { state, effects } = run([edit(["x", "y"]), ratio("x", 1), ratio("y", 1), focus("y")]);
    expect(state.shown).toBe("y");
    expect(effects.at(-1)).toEqual({ type: "show", id: "y", was: "x" });
  });

  test("B20: a press in another stacked list switches to it too", () => {
    const state = run([edit(["x", "y"]), ratio("x", 1), ratio("y", 1), { type: "press", id: "y" }]).state;
    expect(state.shown).toBe("y");
  });

  test("B20: sticky: a list engaged stays chosen when another has more on screen", () => {
    const state = run([
      edit(["x", "y"]),
      ratio("x", 1),
      focus("x"),
      focus(undefined),
      ratio("x", 0.3),
      ratio("y", 1),
    ]).state;
    expect(state.shown).toBe("x");
  });

  test("B20: the engaged list scrolled away, focus outside: the row falls back to the most visible list passing B3", () => {
    const { state, effects } = run([
      edit(["x", "y", "z"]),
      ratio("x", 1),
      focus("x"),
      focus(undefined),
      ratio("y", 0.3),
      ratio("z", 0.6),
      ratio("x", 0.05),
    ]);
    expect(state.shown).toBe("z");
    expect(state.engaged).toBe("x");
    expect(effects.at(-1)).toEqual({ type: "show", id: "z", was: "x" });
  });

  test("B20: the engaged list scrolled away and no other list passing B3: the row hides", () => {
    const state = run([edit(["x", "y"]), focus("x"), focus(undefined), ratio("y", 0.2), ratio("x", 0.05)]).state;
    expect(state.shown).toBeUndefined();
    expect(state.engaged).toBe("x");
  });

  test("B20: the engaged list scrolled away keeps the row while focus is inside it", () => {
    const state = run([edit(["x", "y"]), focus("x"), ratio("y", 1), ratio("x", 0)]).state;
    expect(state.shown).toBe("x");
  });

  test("B20: the engaged list passing B3 again takes the row back: sticky to the last list engaged", () => {
    const state = run([
      edit(["x", "y"]),
      focus("x"),
      focus(undefined),
      ratio("y", 1),
      ratio("x", 0.05),
      ratio("x", 0.3),
    ]).state;
    expect(state.shown).toBe("x");
  });

  test("B20: after the fall back, a press in the list shown engages it", () => {
    const state = run([
      edit(["x", "y"]),
      focus("x"),
      focus(undefined),
      ratio("y", 1),
      ratio("x", 0.05),
      { type: "press", id: "y" },
      ratio("x", 1),
    ]).state;
    expect(state.engaged).toBe("y");
    expect(state.shown).toBe("y");
  });

  test("B20: focus moving out of every list (to the page, the bar) keeps the engaged list", () => {
    const state = run([edit(["x", "y"]), ratio("x", 1), ratio("y", 1), focus("y"), focus(undefined)]).state;
    expect(state.engaged).toBe("y");
    expect(state.shown).toBe("y");
  });

  test("B20: a press in a list that isn't dressed changes nothing", () => {
    const state = run([edit(["x"]), ratio("x", 1)]).state;
    expect(rowStep(state, { type: "press", id: "z" })).toEqual({ state, effects: [] });
  });
});

describe("an undoable removal keeps the row (B11)", () => {
  const held = () =>
    run([edit(["x", "y"]), ratio("x", 1), ratio("y", 1), focus("x"), { type: "undoable", ids: ["x"] }]);

  test("B11: a focus in another list doesn't switch away while Undo is offered", () => {
    expect(run([focus("y")], held().state).state.shown).toBe("x");
  });

  test("B11: scrolling the list away doesn't hide it while Undo is offered", () => {
    expect(run([focus(undefined), ratio("x", 0)], held().state).state.shown).toBe("x");
  });

  test("B11: once Undo is used or expires, the row moves on to where the editor is", () => {
    const moved = run([focus("y"), { type: "undoable", ids: [] }], held().state);
    expect(moved.state.shown).toBe("y");
    expect(moved.effects.at(-1)).toEqual({ type: "show", id: "y", was: "x" });
  });

  test("B11: an undoable removal in a list the row doesn't show holds nothing: the row falls back to it as to any (B20)", () => {
    const state = run([
      edit(["x", "y"]),
      ratio("x", 1),
      ratio("y", 1),
      focus("x"),
      { type: "undoable", ids: ["y"] },
    ]).state;
    expect(state.shown).toBe("x");
    expect(run([focus(undefined), ratio("x", 0)], state).state.shown).toBe("y");
    expect(run([focus(undefined), ratio("y", 0), ratio("x", 0)], state).state.shown).toBeUndefined();
  });
});

describe("the phone layout (B12, B23)", () => {
  test("B12: on the phone the row hides while a text field has focus, and returns when it loses it", () => {
    const phone = run([edit(["x"], { compact: true }), ratio("x", 1)]).state;
    const typing = run([focus("x", true)], phone);
    expect(typing.state.shown).toBeUndefined();
    expect(typing.effects).toEqual([{ type: "show", id: undefined, was: "x" }]);
    expect(run([focus("x", false)], typing.state).state.shown).toBe("x");
  });

  test("B12: on a wide window typing keeps the row", () => {
    expect(run([edit(["x"]), ratio("x", 1), focus("x", true)]).state.shown).toBe("x");
  });

  test("B23: turning compact while typing hides the row; turning wide brings it back", () => {
    const typing = run([edit(["x"]), ratio("x", 1), focus("x", true)]).state;
    const phone = run([{ type: "compact", on: true }], typing).state;
    expect(phone.shown).toBeUndefined();
    expect(run([{ type: "compact", on: false }], phone).state.shown).toBe("x");
  });

  test("B12: hidden while typing, the row keeps its list: it comes back on the same one", () => {
    const state = run([edit(["x", "y"], { compact: true }), ratio("x", 1), ratio("y", 1), focus("y", true)]).state;
    expect(state.chosen).toBe("y");
    expect(run([focus("y", false)], state).state.shown).toBe("y");
  });
});

describe("lifecycle (B9, B17, Q9)", () => {
  test("Q9: a list that is undressed leaves the row, its engagement with it", () => {
    const shown = run([edit(["x", "y"]), ratio("x", 1), focus("x")]).state;
    const gone = run([{ type: "lists", lists: ["y"] }], shown);
    expect(gone.state.shown).toBeUndefined();
    expect(gone.state.engaged).toBeUndefined();
    expect(gone.effects).toEqual([{ type: "show", id: undefined, was: "x" }]);
  });

  test("B1: the same lists dressed again (a swap) keep the row where it was", () => {
    const shown = run([edit(["x"]), ratio("x", 1)]).state;
    expect(run([{ type: "lists", lists: ["x"] }], shown)).toEqual({ state: shown, effects: [] });
  });

  test("B17: Done hides the row and gives back everything but the layout", () => {
    const shown = run([edit(["x"], { compact: true }), ratio("x", 1), focus("x")]).state;
    const done = run([{ type: "done" }], shown);
    expect(done.state).toEqual({ ...initialRow, compact: true });
    expect(done.effects).toEqual([{ type: "show", id: undefined, was: "x" }]);
  });

  test("B9: the next Edit starts afresh: nothing engaged, no ratio kept", () => {
    const again = run([edit(["x", "y"]), ratio("x", 1), focus("x"), { type: "done" }, edit(["x", "y"])]).state;
    expect(again.engaged).toBeUndefined();
    expect(again.shown).toBeUndefined();
  });

  test("B9: not editing, nothing shows, whatever is measured", () => {
    expect(run([ratio("x", 1), focus("x"), { type: "lists", lists: ["x"] }]).state.shown).toBeUndefined();
  });
});

// ---------- Invariants, over random sequences ----------

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const POOL = ["x", "y", "z"];

function randomEvent(next: () => number): RowEvent {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const some = () => POOL.filter(() => next() < 0.6);
  const kind = pick([
    "edit",
    "lists",
    "ratio",
    "ratio",
    "ratio",
    "focus",
    "focus",
    "press",
    "undoable",
    "compact",
    "done",
  ] as const);
  switch (kind) {
    case "edit":
      return {
        type: "edit",
        lists: some(),
        focus: next() < 0.4 ? pick(POOL) : undefined,
        typing: next() < 0.3,
        compact: next() < 0.5,
      };
    case "lists":
      return { type: "lists", lists: some() };
    case "ratio":
      return { type: "ratio", id: pick(POOL), ratio: pick([0, 0.05, 0.1, 0.15, 0.25, 0.5, 1]) };
    case "focus":
      return { type: "focus", id: next() < 0.6 ? pick(POOL) : undefined, typing: next() < 0.4 };
    case "press":
      return { type: "press", id: pick(POOL) };
    case "undoable":
      return { type: "undoable", ids: next() < 0.5 ? [] : [pick(POOL)] };
    case "compact":
      return { type: "compact", on: next() < 0.5 };
    default:
      return { type: "done" };
  }
}

describe("invariants over random sequences", () => {
  test.each(Array.from({ length: 40 }, (_, index) => index + 1))(
    "seed %i: 300 events: one list or none, never one off screen and unfocused unless Undo holds it",
    (seed) => {
      const next = random(seed);
      let state = initialRow;
      for (let step = 0; step < 300; step += 1) {
        const event = randomEvent(next);
        const before = state;
        const result = rowStep(state, event);
        state = result.state;
        // Cheap on purpose (no JSON per step): the seed and the step replay the sequence.
        const label = () => `seed ${seed}, step ${step}: ${event.type}`;
        const { shown } = state;
        if (shown !== undefined) {
          // One dressed list, while editing, never on the phone while a text field has focus (B12).
          expect(state.lists, label()).toContain(shown);
          expect(state.editing, label()).toBe(true);
          expect(state.compact && state.typing, label()).toBe(false);
          // Never a list under a tenth with no focus, unless a removal from it can be undone and it was chosen (B11).
          const off = (state.ratios[shown] ?? 0) < LEAVE_UNDER && state.focus !== shown;
          if (off) {
            expect(state.undoable, label()).toContain(shown);
            expect(before.chosen, label()).toBe(shown);
          }
        }
        // B20: unless Undo holds the list shown (B11), the engaged list while it passes B3 (near or focused), else the
        // most visible list passing B3 (the first in page order on a tie), else none; and never while not editing.
        const held = shown !== undefined && state.undoable.includes(shown) && before.chosen === shown;
        if (state.editing && !held && !(state.compact && state.typing)) {
          const passes = (id: string) => state.near.includes(id) || state.focus === id;
          const eligible = state.lists.filter(passes);
          let best: string | undefined;
          for (const id of eligible)
            if (best === undefined || (state.ratios[id] ?? 0) > (state.ratios[best] ?? 0)) best = id;
          const engaged = state.engaged !== undefined && eligible.includes(state.engaged) ? state.engaged : undefined;
          expect(shown, label()).toBe(engaged ?? best);
        }
        if (!state.editing) expect(shown, label()).toBeUndefined();
        // The one effect says exactly that what shows changed, and from what.
        expect(result.effects, label()).toEqual(
          before.shown === shown ? [] : [{ type: "show", id: shown, was: before.shown }],
        );
        if (event.type === "done")
          expect(state, label()).toEqual({ ...initialRow, compact: before.compact, undoable: before.undoable });
      }
    },
    // A seed runs in milliseconds; the margin is for a machine loaded by parallel suites (one seed once took 11s).
    20_000,
  );
});
