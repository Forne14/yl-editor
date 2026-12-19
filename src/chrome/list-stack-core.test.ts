// The stacked list's core (#83): one named test per cell of the state × event table at the top of list-stack-core.ts,
// the placement math with numbers, then a property test of random event sequences against the invariants. Pure.
import { describe, expect, test } from "vitest";
import {
  chipCues,
  chooseDock,
  clipInset,
  clippingChain,
  formsContainingBlock,
  frameArea,
  initialStack,
  isCompact,
  placeStrip,
  scaleOf,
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
  return { ids, current, epoch: 1, started: true, toolsOpen: false, held: false, ...extra };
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
    ["Discard", IDS],
    ["Restore", ["a", "c", "e"]],
    ["catch-up", ["c", "a"]],
    ["swap", IDS],
    ["refresh", ["e", "d", "c", "b", "a"]],
  ])("D1: %s re-dresses the list with no write from the tools: the tools close, the item stays", (_name, ids) => {
    const next = run(open(), { type: "dress", ids });
    expect(next.state.toolsOpen).toBe(false);
    expect(next.state.current).toBe("c");
  });

  test("D1: a write pressed in the open tools keeps them open through its re-dresses (Earlier three times)", () => {
    let state = open("d");
    for (const ids of [
      ["a", "b", "d", "c", "e"],
      ["a", "d", "b", "c", "e"],
      ["d", "a", "b", "c", "e"],
    ]) {
      state = run(state, { type: "toolsPress" }).state;
      expect(state.held).toBe(true);
      // Every copy of the list is dressed again: each re-dress keeps them.
      state = run(state, { type: "dress", ids }).state;
      state = run(state, { type: "dress", ids }).state;
      expect(state.toolsOpen).toBe(true);
      expect(state.current).toBe("d");
      state = run(state, { type: "toolsWritten" }).state;
      expect(state.held).toBe(false);
      expect(state.toolsOpen).toBe(true);
    }
  });

  test("D1: Remove and Duplicate pressed in the tools keep them open on the item they land on", () => {
    let state = run(open("b"), { type: "toolsPress" }).state;
    state = run(state, { type: "dress", ids: ["a", "c", "d", "e"] }).state;
    state = run(state, { type: "removed", ids: ["a", "c", "d", "e"], id: "b" }).state;
    expect(state.current).toBe("c");
    expect(state.toolsOpen).toBe(true);
    state = run(run(state, { type: "toolsWritten" }).state, { type: "toolsPress" }).state;
    const ids = ["a", "c", "n", "d", "e"];
    state = run(state, { type: "dress", ids }).state;
    state = run(state, { type: "landed", kind: "duplicate", ids, id: "n", epoch: state.epoch, focusFree: true }).state;
    expect(state.current).toBe("n");
    expect(state.toolsOpen).toBe(true);
  });

  test("D1: a write that has settled holds nothing: the next re-dress closes the tools", () => {
    let state = run(open(), { type: "toolsPress" }).state;
    state = run(state, { type: "toolsWritten" }).state;
    expect(run(state, { type: "dress", ids: IDS }).state.toolsOpen).toBe(false);
  });

  test("D1: a press with the tools closed (the wide strip) holds nothing and opens nothing", () => {
    const next = run(at("c"), { type: "toolsPress" });
    expect(next.state.held).toBe(false);
    expect(run(next.state, { type: "dress", ids: IDS }).state.toolsOpen).toBe(false);
  });

  test("D1: the editor closes the tools or flips the layout while the write runs: its re-dress leaves them closed", () => {
    const held = run(open(), { type: "toolsPress" }).state;
    for (const event of [{ type: "closeTools" }, { type: "flip" }, { type: "switch", id: "a" }] as const) {
      const closed = run(held, event).state;
      expect(run(closed, { type: "dress", ids: IDS }).state.toolsOpen, event.type).toBe(false);
    }
  });

  test("D1: a settled write on a list not started yet (after Done) changes nothing", () => {
    expect(run(initialStack, { type: "toolsWritten" })).toEqual({ state: initialStack, effects: [] });
    expect(run(initialStack, { type: "toolsPress" })).toEqual({ state: initialStack, effects: [] });
  });

  test("D1: Done lets go of a held write with everything else", () => {
    expect(run(run(open(), { type: "toolsPress" }).state, { type: "done" }).state).toEqual({
      ...initialStack,
      epoch: 1,
    });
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
  test("a clip's inset is the list pad, or 0.3 of a rounded clip's radius when that is more (P13)", () => {
    expect(clipInset(12, 0)).toBe(12);
    expect(clipInset(12, 20)).toBe(12);
    expect(clipInset(12, 60)).toBe(18);
  });

  test("a scaled box is divided out by rect.width over offsetWidth, and a zero box divides by nothing (P12, F7)", () => {
    expect(scaleOf(500, 1000)).toBe(0.5);
    expect(scaleOf(0, 0)).toBe(1);
    expect(scaleOf(10, 0)).toBe(1);
  });

  const viewport = rect(0, 0, 1280, 800);
  const margin = rect(12, 12, 12, 12);

  test("a full-bleed hero: the frame is the clip less the pad, the margin and the bar (P12)", () => {
    const hero = rect(0, 0, 1280, 800);
    const got = frameArea({
      list: hero,
      clips: [{ box: hero, pad: 12, radius: 0 }],
      viewport,
      margin,
      gap: 12,
      bar: rect(240, 724, 1040, 788),
    });
    expect(got?.area).toEqual(rect(12, 12, 1268, 712));
    // Without the viewport and the bar: where the strip sits when the list is mostly scrolled away.
    expect(got?.home).toEqual(rect(12, 12, 1268, 788));
  });

  test("every clipping ancestor counts, not only the nearest (F7)", () => {
    const got = frameArea({
      list: rect(0, 0, 1000, 600),
      clips: [
        { box: rect(100, 0, 900, 600), pad: 12, radius: 0 },
        { box: rect(0, 50, 1000, 550), pad: 12, radius: 0 },
      ],
      viewport,
      margin,
      gap: 12,
      bar: undefined,
    });
    expect(got?.area).toEqual(rect(112, 62, 888, 538));
  });

  test("a hero taller than the window is clamped to the window (Q6)", () => {
    const got = frameArea({
      list: rect(0, -480, 1280, 1320),
      clips: [{ box: rect(0, -480, 1280, 1320), pad: 12, radius: 0 }],
      viewport,
      margin,
      gap: 12,
      bar: rect(240, 724, 1040, 788),
    });
    expect(got?.area).toEqual(rect(12, 12, 1268, 712));
    expect(got?.home).toEqual(rect(12, -468, 1268, 1308));
  });

  test("a bar at the top of the window pushes the frame down (the bar's side is read from its place)", () => {
    const got = frameArea({
      list: viewport,
      clips: [],
      viewport,
      margin,
      gap: 12,
      bar: rect(240, 12, 1040, 76),
    });
    expect(got?.area).toEqual(rect(12, 88, 1268, 788));
  });

  test("a rounded clip insets by 0.3 of its radius", () => {
    const hero = rect(0, 0, 800, 600);
    const got = frameArea({
      list: hero,
      clips: [{ box: hero, pad: 12, radius: 100 }],
      viewport,
      margin,
      gap: 12,
      bar: undefined,
    });
    expect(got?.home).toEqual(rect(30, 30, 770, 570));
  });

  test("code review round 3 finding 1, P13: a list that clips its own content is a clip of its own box, radius included", () => {
    // `ul { overflow: hidden; border-radius: 60px }` and no clipping ancestor: the frame is inset by 0.3 x 60 = 18, so
    // the halo drawn outside the frame is not cut off by the list's own rounded edge.
    const list = rect(100, 100, 900, 700);
    const got = frameArea({ list, own: { pad: 12, radius: 60 }, clips: [], viewport, margin, gap: 12, bar: undefined });
    expect(got?.home).toEqual(rect(118, 118, 882, 682));
    // A list that doesn't clip is no clip: the frame is its box (the ancestors' clips and the window cut it).
    expect(frameArea({ list, clips: [], viewport, margin, gap: 12, bar: undefined })?.home).toEqual(list);
  });

  test("a list with no box draws nothing, measured again on the next paint (F7)", () => {
    expect(frameArea({ list: rect(0, 0, 0, 0), clips: [], viewport, margin, gap: 12, bar: undefined })).toBeUndefined();
    expect(
      frameArea({
        list: rect(0, 0, 100, 100),
        clips: [{ box: rect(300, 300, 400, 400), pad: 0, radius: 0 }],
        viewport,
        margin,
        gap: 12,
        bar: undefined,
      }),
    ).toBeUndefined();
  });

  const strip = { w: 600, h: 56 };
  test("the strip sits at the bottom centre of the visible frame, 12px above its edge (R2)", () => {
    const placed = placeStrip({
      area: rect(12, 12, 1268, 712),
      home: rect(12, 12, 1268, 788),
      strip,
      gap: 12,
      dock: "bottom",
      topClear: 0,
    });
    expect(placed).toEqual({ left: 340, top: 644, maxWidth: 1232, pinned: true });
  });

  test("D3: docked at the top it clears the tag (Q4)", () => {
    const placed = placeStrip({
      area: rect(12, 12, 1268, 712),
      home: rect(12, 12, 1268, 788),
      strip,
      gap: 12,
      dock: "top",
      topClear: 27,
    });
    expect(placed.top).toBe(12 + 12 + 27);
  });

  test("a strip wider than the frame is capped to it and starts at its edge", () => {
    const placed = placeStrip({
      area: rect(0, 0, 400, 600),
      home: rect(0, 0, 400, 600),
      strip: { w: 900, h: 56 },
      gap: 12,
      dock: "bottom",
      topClear: 0,
    });
    expect(placed.left).toBe(12);
    expect(placed.maxWidth).toBe(376);
  });

  test("when the visible part is shorter than the strip it sits at the list's own edge and scrolls away with it (P14, Q6)", () => {
    const placed = placeStrip({
      area: rect(12, 12, 1268, 60),
      home: rect(12, -400, 1268, 300),
      strip,
      gap: 12,
      dock: "bottom",
      topClear: 0,
    });
    expect(placed).toEqual({ left: 340, top: 232, maxWidth: 1232, pinned: false });
  });

  // Code review round 4 finding 4, D3: docked at the top the strip starts `topClear` below the area's top, so it is
  // pinned to the area only when the area holds the tag's clearance, the strip and a gap at each end. Area 12..(12 + h).
  test.each([
    { dock: "bottom", height: 80, pinned: true },
    { dock: "bottom", height: 79, pinned: false },
    { dock: "top", height: 107, pinned: true },
    { dock: "top", height: 106, pinned: false },
    { dock: "top", height: 80, pinned: false },
  ] as const)(
    "$dock dock in an area $height tall (strip 56, gap 12, topClear 27): pinned $pinned",
    ({ dock, height, pinned }) => {
      const placed = placeStrip({
        area: rect(12, 12, 1268, 12 + height),
        home: rect(12, -400, 1268, 300),
        strip,
        gap: 12,
        dock,
        topClear: 27,
      });
      expect(placed.pinned).toBe(pinned);
      if (pinned) {
        // Pinned, the strip and its gaps lie inside the area.
        expect(placed.top).toBeGreaterThanOrEqual(12 + 12);
        expect(placed.top + strip.h).toBeLessThanOrEqual(12 + height - 12);
      }
    },
  );

  test("D3 decides once per list from every item's fields: any field under the bottom strip docks it at the top", () => {
    const bottom = rect(340, 644, 940, 700);
    const top = rect(340, 49, 940, 105);
    const caption = rect(40, 650, 400, 690);
    const heading = rect(40, 100, 400, 140);
    expect(chooseDock(bottom, top, [caption])).toBe("top");
    expect(chooseDock(bottom, top, [])).toBe("bottom");
    expect(chooseDock(bottom, top, [rect(40, 300, 400, 340)])).toBe("bottom");
    // Covered at both ends: the bottom is kept (a documented limit).
    expect(chooseDock(bottom, top, [caption, heading])).toBe("bottom");
  });

  test("a field only touching the strip's edge is not covered", () => {
    expect(chooseDock(rect(0, 100, 100, 200), rect(0, 0, 100, 50), [rect(0, 50, 100, 100)])).toBe("bottom");
  });

  test("the strip is compact on touch, or when the frame is narrower than the strip's full row", () => {
    expect(isCompact(1232, 900, false)).toBe(false);
    expect(isCompact(390, 900, false)).toBe(true);
    expect(isCompact(1232, 900, true)).toBe(true);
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

describe("what clips a positioned list (P12, code review round 4 finding 3)", () => {
  const none = {
    transform: "none",
    filter: "none",
    perspective: "none",
    contain: "none",
    willChange: "auto",
    backdropFilter: "none",
    translate: "none",
    rotate: "none",
    scale: "none",
    containerType: "normal",
  };
  test.each([
    { why: "nothing set", style: {}, forms: false },
    { why: "transform", style: { transform: "matrix(1, 0, 0, 1, 0, 0)" }, forms: true },
    { why: "filter", style: { filter: "blur(2px)" }, forms: true },
    { why: "perspective", style: { perspective: "400px" }, forms: true },
    { why: "contain: layout", style: { contain: "layout" }, forms: true },
    { why: "contain: paint", style: { contain: "paint" }, forms: true },
    { why: "contain: strict", style: { contain: "strict" }, forms: true },
    { why: "contain: content", style: { contain: "content" }, forms: true },
    { why: "contain: size only", style: { contain: "size" }, forms: false },
    { why: "will-change: transform", style: { willChange: "transform" }, forms: true },
    { why: "will-change: opacity", style: { willChange: "opacity" }, forms: false },
    { why: "backdrop-filter", style: { backdropFilter: "blur(4px)" }, forms: true },
    { why: "translate", style: { translate: "10px" }, forms: true },
    { why: "container-type: inline-size", style: { containerType: "inline-size" }, forms: true },
    { why: "unset properties an engine doesn't know", style: { translate: "", containerType: "" }, forms: false },
  ])("$why forms a containing block for fixed and absolute descendants: $forms", ({ style, forms }) => {
    expect(formsContainingBlock({ ...none, ...style })).toBe(forms);
  });

  // Ancestors parent first (html excluded): `p` its position, `c` it clips, `b` it forms a containing block.
  const a = (p: string, c = false, b = false) => ({ position: p, clips: c, containing: b });
  test.each([
    {
      why: "an in-flow list: every clipping ancestor",
      position: "static",
      chain: [a("static", true), a("static", true)],
      found: [0, 1],
    },
    {
      why: "a fixed list with no containing block: none (the viewport)",
      position: "fixed",
      chain: [a("relative", true), a("static", true)],
      found: [],
    },
    {
      why: "a fixed list in a transformed clip: that clip, and what clips it",
      position: "fixed",
      chain: [a("static", true), a("static", true, true), a("static", true)],
      found: [1, 2],
    },
    {
      why: "a fixed list skips positioned ancestors that form no containing block",
      position: "fixed",
      chain: [a("relative", true), a("static", false, true), a("static", true)],
      found: [2],
    },
    {
      why: "an absolute list skips the clips below its positioned block",
      position: "absolute",
      chain: [a("static", true), a("relative", true), a("static", true)],
      found: [1, 2],
    },
    {
      why: "an absolute list in a filtered, unpositioned block",
      position: "absolute",
      chain: [a("static", true), a("static", true, true), a("static", true)],
      found: [1, 2],
    },
    {
      why: "an absolute list with no block: none",
      position: "absolute",
      chain: [a("static", true), a("static", true)],
      found: [],
    },
    {
      why: "a block that is itself absolute escapes the clips below its own block",
      position: "absolute",
      chain: [a("absolute", false), a("static", true), a("relative", false), a("static", true)],
      found: [3],
    },
    {
      why: "an in-flow list in an absolute ancestor: that ancestor's clips, then its block's",
      position: "relative",
      chain: [a("absolute", true), a("static", true), a("relative", true)],
      found: [0, 2],
    },
    {
      why: "an in-flow list in a fixed ancestor with no block above: nothing past it",
      position: "static",
      chain: [a("fixed", true), a("static", true)],
      found: [0],
    },
  ])("$why", ({ position, chain, found }) => {
    expect(clippingChain(position, chain)).toEqual(found);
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
    "toolsPress",
    "toolsWritten",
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
  test.each(Array.from({ length: 40 }, (_, index) => index + 1))("seed %i: 300 events keep every invariant", (seed) => {
    const next = random(seed);
    let state = initialStack;
    for (let step = 0; step < 300; step += 1) {
      const event = randomEvent(next, state);
      const before = state;
      const result = stackStep(state, event);
      state = result.state;
      const label = `${JSON.stringify(event)} from ${JSON.stringify(before)}`;
      // Current is one of the ids, and only an empty list has none (once the stack has started).
      if (state.started) {
        expect(state.current === undefined, label).toBe(state.ids.length === 0);
        if (state.current !== undefined) expect(state.ids, label).toContain(state.current);
      }
      // The tools are open only for an item, and never opened on a list without canAct (S4).
      if (state.toolsOpen) expect(state.current, label).toBeDefined();
      // D1: a flip closes the tools; a re-dress keeps them only while a write pressed in them is held.
      if (event.type === "flip") expect(state.toolsOpen, label).toBe(false);
      if (event.type === "dress" && before.started && !before.held) expect(state.toolsOpen, label).toBe(false);
      // Only a press in the open tools holds a write, and only its settling (or Done, or Edit) lets go.
      if (state.held && !before.held) expect(event.type === "toolsPress" && before.toolsOpen, label).toBe(true);
      if (event.type === "toolsWritten") expect(state.held, label).toBe(false);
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
  });
});
