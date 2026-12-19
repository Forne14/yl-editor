// The stacked list's core (#83): one named test per cell of the state × event table at the top of list-stack-core.ts,
// the placement math with numbers, then a property test of random event sequences against the invariants. Pure.
import { describe, expect, test } from "vitest";
import {
  chipCues,
  initialStack,
  roundInset,
  scrollDelta,
  stackStep,
  type Rect,
  type StackEffect,
  type StackEvent,
  type StackState,
} from "./list-stack-core.ts";

const IDS = ["a", "b", "c", "d", "e"];
const rect = (l: number, t: number, r: number, b: number): Rect => ({ l, t, r, b });

/** A started stack on `current`, with the epoch the editor has reached. */
function at(current: string | undefined, ids: readonly string[] = IDS, extra: Partial<StackState> = {}): StackState {
  return { ...initialStack, ids, current, epoch: 1, started: true, toolsOpen: false, ...extra };
}

function run(state: StackState, event: StackEvent): { state: StackState; effects: StackEffect[] } {
  return stackStep(state, event);
}

describe("what is current (P20 to P23, F4, F5, Q2)", () => {
  test("Edit: the item holding a focused field is current", () => {
    const next = run(initialStack, { type: "edit", ids: IDS, focused: "c" });
    expect(next.state.current).toBe("c");
    expect(next.effects).toContainEqual({ type: "show", id: "c" });
  });

  test("Edit: with no focused field the first item is current (Q2)", () => {
    expect(run(initialStack, { type: "edit", ids: IDS }).state.current).toBe("a");
  });

  test("Edit: a focused id the list doesn't hold is no focus: the first item", () => {
    expect(run(initialStack, { type: "edit", ids: IDS, focused: "zz" }).state.current).toBe("a");
  });

  test("Edit: an empty list has no current item", () => {
    const next = run(initialStack, { type: "edit", ids: [] });
    expect(next.state.current).toBeUndefined();
    expect(next.state.started).toBe(true);
  });

  test("Edit counts as an editor choice: it moves the epoch on", () => {
    expect(run(initialStack, { type: "edit", ids: IDS }).state.epoch).toBe(initialStack.epoch + 1);
  });

  test("code review round 4 finding 1, F4: Done keeps the epoch, so the next Edit's is past every epoch of the session before", () => {
    const chosen = at("c", IDS, { epoch: 3 });
    const done = run(chosen, { type: "done" }).state;
    expect(done.epoch).toBe(3);
    expect(done.started).toBe(false);
    const again = run(done, { type: "edit", ids: IDS }).state;
    expect(again.epoch).toBe(4);
    // An Add pressed in the first session at epoch 1 (its first Edit) lands in the second: it never takes the item.
    const first = run(run(initialStack, { type: "edit", ids: IDS }).state, { type: "done" }).state;
    const second = run(first, { type: "edit", ids: IDS }).state;
    const ids = [...IDS, "n"];
    const landed = run(second, { type: "landed", kind: "add", ids, id: "n", epoch: 1, focusFree: true });
    expect(landed.state.current).toBe("a");
  });

  test("a re-dress before any Edit starts the stack like Edit", () => {
    expect(run(initialStack, { type: "dress", ids: IDS }).state.current).toBe("a");
  });

  test("Switch: the chosen item becomes current, announced, and the old item's open widget closes (P18, P28)", () => {
    const next = run(at("a"), { type: "switch", id: "d" });
    expect(next.state.current).toBe("d");
    expect(next.effects).toEqual([{ type: "show", id: "d" }, { type: "close-widget" }, { type: "announce", id: "d" }]);
  });

  test("Switch: an editor choice moves the epoch on, so a write that began earlier can't take the item (F4)", () => {
    expect(run(at("a"), { type: "switch", id: "d" }).state.epoch).toBe(2);
  });

  test("code review round 5 finding 3, F4: Switch to the current item is no choice: the epoch stays, and an Add pressed before it still lands", () => {
    const next = run(at("b", IDS, { toolsOpen: true }), { type: "switch", id: "b" });
    expect(next.state.current).toBe("b");
    expect(next.effects).toEqual([]);
    expect(next.state.epoch).toBe(1);
    // Today's rest of it stays: the phone's tools close.
    expect(next.state.toolsOpen).toBe(false);
    const ids = [...IDS, "n"];
    const landed = run(next.state, { type: "landed", kind: "add", ids, id: "n", epoch: 1, focusFree: true });
    expect(landed.state.current).toBe("n");
  });

  test("Switch to an item the list doesn't hold is ignored", () => {
    const state = at("a");
    expect(run(state, { type: "switch", id: "zz" })).toEqual({ state, effects: [] });
  });

  test("Switch closes the phone's open tools", () => {
    expect(run(at("a", IDS, { toolsOpen: true }), { type: "switch", id: "b" }).state.toolsOpen).toBe(false);
  });

  test.each(["add", "duplicate", "undo"] as const)(
    "%s landing: the new item becomes current when focus is free and the editor hasn't acted since (F4)",
    (kind) => {
      const ids = [...IDS, "n"];
      const next = run(at("b"), { type: "landed", kind, ids, id: "n", epoch: 1, focusFree: true });
      expect(next.state.current).toBe("n");
      expect(next.effects).toEqual([{ type: "show", id: "n" }]);
      // A write-caused switch is no editor choice: no announcement, no epoch change.
      expect(next.state.epoch).toBe(1);
    },
  );

  test("Add landing: the editor switched since pressing Add, so current stays", () => {
    const ids = [...IDS, "n"];
    const next = run(at("d", IDS, { epoch: 3 }), {
      type: "landed",
      kind: "add",
      ids,
      id: "n",
      epoch: 2,
      focusFree: true,
    });
    expect(next.state.current).toBe("d");
    expect(next.effects).toEqual([]);
  });

  test("Add landing: focus is elsewhere (a field the editor opened), so current stays", () => {
    const ids = [...IDS, "n"];
    expect(run(at("b"), { type: "landed", kind: "add", ids, id: "n", epoch: 1, focusFree: false }).state.current).toBe(
      "b",
    );
  });

  test("Add landing on an empty list makes the new item current when nothing was current", () => {
    const next = run(at(undefined, []), {
      type: "landed",
      kind: "add",
      ids: ["n"],
      id: "n",
      epoch: 1,
      focusFree: false,
    });
    expect(next.state.current).toBe("n");
  });

  test("Add landing: an id the list doesn't show keeps current on its key", () => {
    expect(
      run(at("b"), { type: "landed", kind: "add", ids: IDS, id: "n", epoch: 1, focusFree: true }).state.current,
    ).toBe("b");
  });

  test("Remove of the current item: the next item becomes current, whatever the epoch (F4)", () => {
    const next = run(at("b"), { type: "removed", ids: ["a", "c", "d", "e"], id: "b" });
    expect(next.state.current).toBe("c");
    expect(next.effects).toEqual([{ type: "show", id: "c" }]);
  });

  test("Remove of the last item: the previous one becomes current", () => {
    expect(run(at("e"), { type: "removed", ids: ["a", "b", "c", "d"], id: "e" }).state.current).toBe("d");
  });

  test("Remove of the only item: nothing is current", () => {
    const next = run(at("a", ["a"]), { type: "removed", ids: [], id: "a" });
    expect(next.state.current).toBeUndefined();
    expect(next.effects).toEqual([{ type: "show", id: undefined }]);
  });

  test("Remove of another item: current stays on its key", () => {
    const next = run(at("d"), { type: "removed", ids: ["a", "b", "c", "d"], id: "e" });
    expect(next.state.current).toBe("d");
    expect(next.effects).toEqual([]);
  });

  test("Move and drop: current stays on its key, wherever the key went", () => {
    const next = run(at("b"), { type: "moved", ids: ["b", "a", "c", "d", "e"] });
    expect(next.state.current).toBe("b");
    expect(next.state.ids).toEqual(["b", "a", "c", "d", "e"]);
    expect(next.effects).toEqual([]);
  });

  test("A refused or failed write puts the order back: current stays on its key if it exists (P22)", () => {
    expect(run(at("c"), { type: "refused", ids: IDS }).state.current).toBe("c");
  });

  test("A refused write whose key is gone: the nearest index", () => {
    expect(run(at("d"), { type: "refused", ids: ["a", "b", "c", "e"] }).state.current).toBe("e");
  });

  test.each([
    ["Discard", ["a", "b", "c", "d", "e"], "c"],
    ["Restore", ["a", "c", "e"], "c"],
    ["catch-up", ["c", "a"], "c"],
    ["swap", IDS, "c"],
    ["refresh", ["e", "d", "c", "b", "a"], "c"],
  ])("%s: current stays on its key when the content still has it (P23)", (_name, ids, expected) => {
    expect(run(at("c"), { type: "dress", ids }).state.current).toBe(expected);
  });

  test("a re-dress whose key is gone: the nearest index, clamped to the end", () => {
    expect(run(at("e"), { type: "dress", ids: ["a", "b"] }).state.current).toBe("b");
    expect(run(at("c"), { type: "dress", ids: ["x", "y", "z"] }).state.current).toBe("z");
  });

  test("a re-dress to an empty list: nothing is current", () => {
    const next = run(at("c"), { type: "dress", ids: [] });
    expect(next.state.current).toBeUndefined();
    expect(next.effects).toEqual([{ type: "show", id: undefined }]);
  });

  test("a re-dress of an empty list that now has items: the first is current", () => {
    expect(run(at(undefined, []), { type: "dress", ids: ["x", "y"] }).state.current).toBe("x");
  });

  test("a re-dress keeps the epoch: it is no editor choice", () => {
    expect(run(at("c"), { type: "dress", ids: IDS }).state.epoch).toBe(1);
  });

  test("Done and destroy: everything but the epoch is given back and the next Edit starts afresh (F4)", () => {
    const next = run(at("c", IDS, { toolsOpen: true }), { type: "done" });
    expect(next.state).toEqual({ ...initialStack, epoch: 1 });
    expect(next.effects).toEqual([{ type: "release" }]);
  });

  test("the phone's tools open and close, and only with a current item", () => {
    expect(run(at("a"), { type: "openTools", canAct: true }).state.toolsOpen).toBe(true);
    expect(run(at("a", IDS, { toolsOpen: true }), { type: "closeTools" }).state.toolsOpen).toBe(false);
    expect(run(at(undefined, []), { type: "openTools", canAct: true }).state.toolsOpen).toBe(false);
  });

  test("S4: a list without canAct has no tools to open, so the core refuses as the shell does", () => {
    const next = run(at("a"), { type: "openTools", canAct: false });
    expect(next.state.toolsOpen).toBe(false);
    expect(next.effects).toEqual([]);
  });

  test("an empty list closes the tools it had open", () => {
    expect(run(at("a", ["a"], { toolsOpen: true }), { type: "removed", ids: [], id: "a" }).state.toolsOpen).toBe(false);
  });
});

describe("what survives a rebuild: the item, not the view (D1)", () => {
  const open = (current = "c") => at(current, IDS, { toolsOpen: true });

  test("D1: a layout flip (compact to wide or back) closes the phone's tools", () => {
    const next = run(open(), { type: "flip" });
    expect(next.state.toolsOpen).toBe(false);
    expect(next.state.current).toBe("c");
    expect(next.effects).toEqual([]);
  });

  test("D1: a flip with the tools closed changes nothing", () => {
    const state = at("c");
    expect(run(state, { type: "flip" })).toEqual({ state, effects: [] });
  });

  test.each([
    ["a write's swap", ["a", "b", "d", "c", "e"]],
    ["Discard", IDS],
    ["Restore", ["a", "c", "e"]],
    ["catch-up", ["c", "a"]],
    ["refresh", ["e", "d", "c", "b", "a"]],
  ])("B24: %s re-dresses the list and the phone's tools stay as they were: the row is never rebuilt", (_name, ids) => {
    const next = run(open(), { type: "dress", ids });
    expect(next.state.toolsOpen).toBe(true);
    expect(next.state.current).toBe("c");
    expect(run(at("c"), { type: "dress", ids }).state.toolsOpen).toBe(false);
  });

  test("B24, D1: Earlier three times from the open tools keeps them open through every re-dress", () => {
    let state = open("d");
    for (const ids of [
      ["a", "b", "d", "c", "e"],
      ["a", "d", "b", "c", "e"],
      ["d", "a", "b", "c", "e"],
    ]) {
      state = run(state, { type: "dress", ids }).state;
      state = run(state, { type: "moved", ids }).state;
      expect(state.toolsOpen).toBe(true);
      expect(state.current).toBe("d");
    }
  });

  test("B24: the tools-hold is gone: the state has no `held`", () => {
    expect(Object.keys(run(open(), { type: "dress", ids: IDS }).state)).not.toContain("held");
    expect(Object.keys(initialStack)).not.toContain("held");
  });
});

describe("copies share one current item (D2)", () => {
  // The mount keys one state by the list's document and path: every copy's re-dress and choice steps that one state.
  test("D2: a choice in one copy is the current item when the other copy is dressed again", () => {
    let state = at("a");
    state = run(state, { type: "switch", id: "d" }).state;
    const second = run(state, { type: "dress", ids: IDS });
    expect(second.state.current).toBe("d");
    expect(second.effects).toEqual([]);
  });

  test("D2: the epoch is per list: an Add pressed in one copy doesn't take the item after a choice in the other", () => {
    const pressed = at("b");
    const chosen = run(pressed, { type: "switch", id: "d" }).state;
    const ids = [...IDS, "n"];
    const landed = run(chosen, { type: "landed", kind: "add", ids, id: "n", epoch: pressed.epoch, focusFree: true });
    expect(landed.state.current).toBe("d");
  });
});

describe("placement math", () => {
  // B10: the frame is the list's box inset by max(pad, 0.3 × the list's own radius). CSS takes the max with the pad
  // token; the chrome hands it 0.3 of the largest corner radius, read from the list's computed corners.
  test("B10, P13: 0.3 of the list's largest corner radius, in px", () => {
    expect(roundInset(["60px", "0px", "20px 40px", "0px"], 800, 500)).toBe(18);
    expect(roundInset(["0px", "0px", "0px", "0px"], 800, 500)).toBe(0);
  });

  // Review round 7 finding 2: the radius is the one CSS draws. A horizontal radius is of the box's width and a vertical
  // one of its height (a percentage too); a corner's second value is its vertical radius; when two radii on one side
  // add up to more than that side, every radius scales down by the same factor f = min(1, side / sum) (CSS
  // Backgrounds 3, "corner overlap"). The inset is 0.3 of the largest drawn radius, horizontal or vertical.
  const P = "9999px";
  test.each([
    { name: "a pill on an 800 × 500 box draws half the short side", corners: [P, P, P, P], inset: 75 },
    { name: "a pill on a 500 × 500 box draws half of it", corners: [P, P, P, P], width: 500, inset: 75 },
    {
      name: "an ellipse counts its larger radius, the vertical one",
      corners: ["10px 80px", "0px", "0px", "0px"],
      inset: 24,
    },
    {
      name: "an ellipse counts its larger radius, the horizontal one",
      corners: ["80px 10px", "0px", "0px", "0px"],
      inset: 24,
    },
    {
      name: "a percentage is of the width horizontally and of the height vertically",
      corners: ["10%", "0px", "0px", "0px"],
      inset: 24,
    },
    { name: "50% everywhere draws half the width, unscaled", corners: ["50%", "50%", "50%", "50%"], inset: 120 },
    {
      name: "an ellipse over a whole side scales down to the side",
      corners: ["10px 1000px", "0px", "0px", "0px"],
      inset: 150,
    },
    {
      // The left side holds 9999px + 0: f = 500 / 9999, applied to every corner: the pill corner draws 500 high.
      name: "mixed corners: one pill corner scales the others with it",
      corners: [P, "0px", "20px 40px", "0px"],
      inset: 150,
    },
    {
      name: "two corners sharing a side that overflows split it",
      corners: ["600px", "600px", "0px", "0px"],
      inset: 120,
    },
    {
      name: "a box with no size draws no radius",
      corners: ["60px", "60px", "60px", "60px"],
      width: 0,
      height: 0,
      inset: 0,
    },
  ])("B10, P13: $name", ({ corners, width = 800, height = 500, inset }) => {
    expect(roundInset(corners, width, height)).toBeCloseTo(inset, 6);
  });

  test("B10: a corner the engine gives no length for counts as 0, and a box with no size divides by nothing", () => {
    expect(roundInset(["", "auto", "0px", "0px"], 800, 500)).toBe(0);
    expect(roundInset(["50%", "0px", "0px", "0px"], 0, 0)).toBe(0);
  });

  test("the current chip is scrolled in with the previous one peeking out, in either direction (Q7)", () => {
    expect(scrollDelta(rect(300, 0, 400, 40), rect(10, 0, 380, 56), 46, false)).toBe(244);
    expect(scrollDelta(rect(10, 0, 100, 40), rect(10, 0, 380, 56), 46, false)).toBe(-46);
    expect(scrollDelta(rect(10, 0, 100, 40), rect(10, 0, 380, 56), 46, true)).toBe(-234);
  });

  // Q7, code review round 2 finding 2: in RTL `scrollLeft` runs 0..-max, so the start is scrolled to the right edge and
  // what is hidden lies to the left. A row 1000 wide in a 400 box: max 600.
  test.each([
    { dir: "LTR", at: "start", scrollLeft: 0, left: false, right: true },
    { dir: "LTR", at: "middle", scrollLeft: 300, left: true, right: true },
    { dir: "LTR", at: "end", scrollLeft: 600, left: true, right: false },
    { dir: "RTL", at: "start", scrollLeft: 0, left: true, right: false },
    { dir: "RTL", at: "middle", scrollLeft: -300, left: true, right: true },
    { dir: "RTL", at: "end", scrollLeft: -600, left: false, right: true },
  ])("the chips' fade, $dir at the $at: left $left, right $right (Q7)", ({ dir, scrollLeft, left, right }) => {
    expect(chipCues({ scrollLeft, scrollWidth: 1000, clientWidth: 400, rtl: dir === "RTL", threshold: 1 })).toEqual({
      left,
      right,
    });
  });

  test("a row that fits shows no fade, and a sub-pixel scroll is under the threshold (Q7)", () => {
    for (const rtl of [false, true]) {
      expect(chipCues({ scrollLeft: 0, scrollWidth: 400, clientWidth: 400, rtl, threshold: 1 })).toEqual({
        left: false,
        right: false,
      });
      expect(
        chipCues({ scrollLeft: rtl ? -0.5 : 0.5, scrollWidth: 400.5, clientWidth: 400, rtl, threshold: 1 }),
      ).toEqual({ left: false, right: false });
    }
  });
});

// ---------- Invariants, over random event sequences ----------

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

function randomIds(next: () => number): string[] {
  const pool = ["a", "b", "c", "d", "e", "f", "g"];
  return pool.filter(() => next() < 0.6).sort(() => next() - 0.5);
}

function randomEvent(next: () => number, state: StackState): StackEvent {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const ids = randomIds(next);
  const kind = pick([
    "edit",
    "dress",
    "switch",
    "landed",
    "removed",
    "moved",
    "refused",
    "openTools",
    "closeTools",
    "flip",
    "done",
  ] as const);
  switch (kind) {
    case "edit":
      return { type: "edit", ids, focused: next() < 0.5 ? pick(["a", "b", "z"]) : undefined };
    case "switch":
      return { type: "switch", id: pick(["a", "b", "c", "d", "z"]) };
    case "landed":
      return {
        type: "landed",
        kind: pick(["add", "duplicate", "undo"] as const),
        ids,
        id: pick(["a", "b", "c", "n"]),
        epoch: Math.max(0, state.epoch - Math.floor(next() * 2)),
        focusFree: next() < 0.6,
      };
    case "removed": {
      // What a removal leaves: the list without the removed item.
      const id = pick(["a", "b", "c", "d"]);
      return { type: "removed", ids: ids.filter((other) => other !== id), id };
    }
    case "dress":
    case "moved":
    case "refused":
      return { type: kind, ids };
    case "openTools":
      return { type: "openTools", canAct: next() < 0.7 };
    default:
      return { type: kind };
  }
}

describe("invariants over random event sequences", () => {
  // A seed runs in milliseconds; the explicit timeout is for a machine loaded by parallel suites (one seed once took 11s).
  test.each(Array.from({ length: 40 }, (_, index) => index + 1))(
    "seed %i: 300 events keep every invariant",
    (seed) => {
      const next = random(seed);
      let state = initialStack;
      for (let step = 0; step < 300; step += 1) {
        const event = randomEvent(next, state);
        const before = state;
        const result = stackStep(state, event);
        state = result.state;
        // Cheap on purpose (no JSON per step): the seed and the step replay the sequence.
        const label = `seed ${seed}, step ${step}: ${event.type}`;
        // Current is one of the ids, and only an empty list has none (once the stack has started).
        if (state.started) {
          expect(state.current === undefined, label).toBe(state.ids.length === 0);
          if (state.current !== undefined) expect(state.ids, label).toContain(state.current);
        }
        // The tools are open only for an item, and never opened on a list without canAct (S4).
        if (state.toolsOpen) expect(state.current, label).toBeDefined();
        // D1: a flip closes the tools. B24: a re-dress never does; only an empty list leaves none open.
        if (event.type === "flip") expect(state.toolsOpen, label).toBe(false);
        if (event.type === "dress" && before.started)
          expect(state.toolsOpen, label).toBe(before.toolsOpen && state.current !== undefined);
        // A refused openTools changes nothing.
        if (event.type === "openTools" && (!event.canAct || before.current === undefined))
          expect(state, label).toEqual(before);
        // A show effect says exactly that current changed (an Edit always says where it landed).
        const shown = result.effects.filter((effect) => effect.type === "show");
        if (event.type === "edit") expect(shown, label).toHaveLength(1);
        else if (event.type !== "done") expect(shown.length > 0, label).toBe(before.current !== state.current);
        // Only editor choices move the epoch on, and nothing sends it back: Done resets all but the epoch (F4).
        if (event.type === "done") expect(state, label).toEqual({ ...initialStack, epoch: before.epoch });
        else if (event.type === "edit") expect(state.epoch, label).toBeGreaterThan(before.epoch);
        // A switch moves it on exactly when it changes the item: showing the current one again is no choice (round 5).
        else if (event.type === "switch")
          expect(state.epoch, label).toBe(before.epoch + (state.current !== before.current ? 1 : 0));
        else expect(state.epoch, label).toBe(before.epoch);
        // A write that began before the editor's last choice, or with focus taken, never takes the item.
        if (event.type === "landed" && before.started && before.current !== undefined && before.ids.length > 0) {
          const stale = event.epoch !== before.epoch || !event.focusFree;
          if (stale && event.ids.includes(before.current)) expect(state.current, label).toBe(before.current);
        }
        // A re-dress, move or refusal never changes which item is current while its key is still there.
        if ((event.type === "dress" || event.type === "moved" || event.type === "refused") && before.started) {
          if (before.current !== undefined && event.ids.includes(before.current))
            expect(state.current, label).toBe(before.current);
        }
        // Every effect names an id the list holds, or says there is none.
        for (const effect of result.effects) {
          if (effect.type === "announce") expect(state.ids, label).toContain(effect.id);
          if (effect.type === "show" && effect.id !== undefined) expect(state.ids, label).toContain(effect.id);
        }
      }
    },
    20_000,
  );
});

describe("review round 10 finding 3, F5: duplicate ids, the first match wins", () => {
  const DUPS = ["a", "a", "b"];

  test("Edit on a list with a duplicate id lands on it once: current is the id, which the shell resolves to its first item", () => {
    const next = run(initialStack, { type: "edit", ids: DUPS });
    expect(next.state.current).toBe("a");
    expect(next.effects).toEqual([{ type: "show", id: "a" }]);
  });

  test("Switch to the duplicate's id from another item makes the id current (its first item); to itself, no choice", () => {
    const next = run(at("b", DUPS), { type: "switch", id: "a" });
    expect(next.state.current).toBe("a");
    const again = run(next.state, { type: "switch", id: "a" });
    expect(again.effects).toEqual([]);
    expect(again.state.epoch).toBe(next.state.epoch);
  });

  test("Remove of the current id's first item: the next item, the duplicate, is current by the same id", () => {
    const next = run(at("a", DUPS), { type: "removed", ids: ["a", "b"], id: "a" });
    expect(next.state.current).toBe("a");
  });

  test("a re-dress that drops the duplicate keeps current on its id", () => {
    expect(run(at("a", DUPS), { type: "dress", ids: ["a", "b"] }).state.current).toBe("a");
  });
});
