// Which item shows its toolbar (#105): one named row per rule (T1 to T9, T11, T12; T10, bands take no press,
// is chrome.css's) and per cell of the lifecycle table in docs/specs/2026-12-105-item-toolbar-policy.md, then property
// tests over random event sequences: which item is active and its hold, and the bound on presses (T11). Pure: the clock
// is the test's, and boxes are numbers.
import { describe, expect, test } from "vitest";
import {
  cellAt,
  clickActs,
  CLOSER,
  HOLD_MS,
  inHull,
  initialTools,
  measures,
  needsItem,
  pressStep,
  toolsStep,
  type ItemBoxes,
  type ItemId,
  type Point,
  type Presses,
  type PressEvent,
  type Rect,
  type ToolsEvent,
  type ToolsState,
} from "./item-tools-core.ts";

const rect = (l: number, t: number, r: number, b: number): Rect => ({ l, t, r, b });

// A column of three 300 × 100 cells (the third item has no toolbar), and D in a second list 400px below. Each toolbar
// is centred on its cell's top edge, at the right, so half of it lies over the item above.
const [A, B, C, D] = [1, 2, 3, 4] as const;
const cellBoxes = (top: number, tools = true): ItemBoxes => ({
  item: rect(10, top + 20, 290, top + 80),
  cell: rect(0, top, 300, top + 100),
  tools: tools ? rect(200, top - 22, 300, top + 22) : undefined,
});
const LAYOUT: ReadonlyMap<ItemId, ItemBoxes> = new Map([
  [A, cellBoxes(0)],
  [B, cellBoxes(100)],
  [C, cellBoxes(200, false)],
  [D, cellBoxes(700)],
]);
const inA: Point = { x: 20, y: 50 };
const inB: Point = { x: 20, y: 150 };
const inC: Point = { x: 20, y: 250 };
const inD: Point = { x: 20, y: 750 };
const nowhere: Point = { x: 500, y: 500 };

const within = (box: Rect, { x, y }: Point) => x >= box.l && x <= box.r && y >= box.t && y <= box.b;

/** The shell's part, on numbers: it finds, measures, keeps the clock, and carries out the effects. */
class Sim {
  state: ToolsState = initialTools;
  layout = new Map(LAYOUT);
  focused: ItemId | undefined;
  hoverable = true;
  clock = 0;
  timer: { token: number; due: number } | undefined;
  /** Where the attribute is. */
  marked: ItemId | undefined;
  closed: ItemId[] = [];
  stops: ItemId[] = [];

  send(event: ToolsEvent): this {
    const { state, effects } = toolsStep(this.state, event, { focused: this.focused, hoverable: this.hoverable });
    this.state = state;
    for (const effect of effects) {
      if (effect.type === "active") this.marked = effect.id;
      else if (effect.type === "startTimer") this.timer = { token: effect.token, due: this.clock + effect.ms };
      else if (effect.type === "clearTimer") this.timer = undefined;
      else if (effect.type === "closeOpen") this.closed.push(effect.id);
      else this.stops.push(effect.id);
    }
    return this;
  }
  start(...ids: ItemId[]): this {
    return this.send({ type: "edit" }).register(...(ids.length > 0 ? ids : [A, B, C]));
  }
  register(...ids: ItemId[]): this {
    return this.send({ type: "register", ids, inside: undefined });
  }
  release(...ids: ItemId[]): this {
    return this.send({ type: "release", ids });
  }
  /** Released and dressed again in one task, with `ids` coming back. */
  redress(from: ItemId[], ids: ItemId[] = from): this {
    return this.release(...from)
      .register(...ids)
      .send({ type: "settle" });
  }
  find(point: Point): ItemId | undefined {
    const shown = this.marked === undefined ? undefined : this.layout.get(this.marked)?.tools;
    if (shown && within(shown, point)) return this.marked;
    const cells = [...this.state.cells].flatMap((id) => {
      const boxes = this.layout.get(id);
      return boxes ? [{ id, cell: boxes.cell }] : [];
    });
    return cellAt(point, cells, this.state.hovered);
  }
  pointer(point: Point, { press = false, touch = false } = {}): this {
    const input = { press, touch, point };
    const now = { focused: this.focused, hoverable: this.hoverable };
    const found = needsItem(this.state, input, now) ? this.find(point) : undefined;
    const boxes = new Map(
      measures(this.state, found).flatMap((id) => {
        // As the shell's: an item with no registered cell has no box.
        const box = this.state.cells.has(id) ? this.layout.get(id) : undefined;
        return box ? [[id, box] as const] : [];
      }),
    );
    const held = this.state.hovered === undefined ? undefined : this.layout.get(this.state.hovered)?.tools;
    const inTools = held !== undefined && this.marked === this.state.hovered && within(held, point);
    return this.send({ type: "pointer", ...input, found, boxes, inTools });
  }
  move(...points: Point[]): this {
    for (const point of points) this.pointer(point);
    return this;
  }
  press(point: Point, touch = false): this {
    return this.pointer(point, { press: true, touch });
  }
  /** Focus goes to an item, or to nowhere, with the events a browser gives. */
  focus(id: ItemId | undefined): this {
    this.focused = id;
    return this.send({ type: "focus", entered: id !== undefined });
  }
  key(escape = false, taken = false): this {
    return this.send({ type: "key", escape, taken });
  }
  escape(taken = false): this {
    return this.key(true, taken);
  }
  wait(ms: number): this {
    this.clock += ms;
    if (this.timer && this.clock >= this.timer.due) {
      const { token } = this.timer;
      this.timer = undefined;
      this.send({ type: "expire", token });
    }
    return this;
  }
}

/** Leaves B's cell upwards on the way to its toolbar, through A's cell: B is held. */
const heading = (sim: Sim) => sim.move({ x: 150, y: 104 }, { x: 170, y: 95 });

interface Row {
  name: string;
  run: (sim: Sim) => unknown;
  active: ItemId | undefined;
  hovered?: ItemId | undefined;
  held?: boolean;
  dismissed?: ItemId[];
}

function table(rows: readonly Row[]): void {
  test.each(rows)("$name", (row) => {
    const sim = new Sim();
    row.run(sim);
    expect(sim.marked).toBe(row.active);
    expect(sim.state.active).toBe(row.active);
    if ("hovered" in row) expect(sim.state.hovered).toBe(row.hovered);
    if (row.held !== undefined) {
      expect(sim.state.hold !== undefined).toBe(row.held);
      expect(sim.timer !== undefined).toBe(row.held);
    }
    if (row.dismissed) expect(sim.state.dismissed).toEqual(row.dismissed);
  });
}

describe("T2: the order", () => {
  table([
    { name: "nothing hovered or focused: none", run: (s) => s.start(), active: undefined },
    { name: "the hovered item wins over a focused one", run: (s) => s.start().focus(A).move(inB), active: B },
    { name: "focus after the pointer: the focused item", run: (s) => s.start().move(inB).focus(A), active: A },
    { name: "a key after the pointer: the focused item", run: (s) => s.start().focus(A).move(inB).key(), active: A },
    {
      name: "the pointer after the key: the hovered item",
      run: (s) => s.start().focus(A).move(inB).key().move({ x: 21, y: 150 }),
      active: B,
    },
    {
      name: "pointing at nothing: back to the focused item",
      run: (s) => s.start().focus(A).move(inB, nowhere),
      active: A,
    },
    {
      name: "without hover the open item wins over focus and the hovered one",
      run: (s) => {
        s.hoverable = false;
        s.start().move(inB).focus(C).send({ type: "open", id: A });
      },
      active: A,
    },
    {
      name: "with hover an open item counts for nothing",
      run: (s) => s.start().move(inB).send({ type: "open", id: A }),
      active: B,
    },
    {
      name: "the dragged item wins over the open one",
      run: (s) => {
        s.hoverable = false;
        s.start().send({ type: "open", id: A }).send({ type: "dragStart", id: B });
      },
      active: B,
    },
    {
      name: "an id whose cell isn't registered doesn't exist",
      run: (s) => s.start().focus(A).move(inB).release(B),
      active: A,
    },
  ]);
});

describe("T3: the item at a point", () => {
  const cells = [A, B].map((id) => ({ id, cell: LAYOUT.get(id)!.cell }));
  test.each([
    ["inside a cell", { x: 5, y: 5 }, undefined, A],
    ["where two cells meet, with neither current: the first", { x: 5, y: 100 }, undefined, A],
    ["where two cells meet: the current one", { x: 5, y: 100 }, B, B],
    ["outside every cell", { x: 301, y: 5 }, A, undefined],
  ] as const)("%s", (_name, point, current, found) => {
    expect(cellAt(point, cells, current)).toBe(found);
  });

  test("a cell with no box holds nothing, not even the corner it collapses to", () => {
    expect(cellAt({ x: 0, y: 0 }, [{ id: A, cell: rect(0, 0, 0, 0) }], A)).toBeUndefined();
  });
});

describe("T4: heading for the toolbar", () => {
  table([
    { name: "across a neighbour's corner the item keeps it", run: (s) => heading(s.start()), active: B, held: true },
    {
      name: "reaching the toolbar ends the hold on the item",
      run: (s) => heading(s.start()).move({ x: 210, y: 90 }),
      active: B,
      held: false,
    },
    {
      name: "away from the toolbar the neighbour shows at once",
      run: (s) => s.start().move({ x: 150, y: 104 }, { x: 100, y: 90 }),
      active: A,
      held: false,
    },
    {
      name: "leaving the hull ends the hold at once, on the item found",
      run: (s) => heading(s.start()).move({ x: 60, y: 60 }),
      active: A,
      held: false,
    },
    {
      name: "it holds against pointing at nothing too",
      run: (s) => s.start().move({ x: 298, y: 104 }, { x: 304, y: 100 }),
      active: B,
      held: true,
    },
    { name: `still held just before ${HOLD_MS} ms`, run: (s) => heading(s.start()).wait(299), active: B, held: true },
    {
      name: `over at ${HOLD_MS} ms, on the item found`,
      run: (s) => heading(s.start()).wait(300),
      active: A,
      held: false,
    },
    {
      name: "getting closer starts the limit again",
      run: (s) => heading(s.start()).wait(200).move({ x: 180, y: 95 }).wait(200),
      active: B,
      held: true,
    },
    {
      name: `closer by less than ${CLOSER} px doesn't`,
      run: (s) => heading(s.start()).wait(200).move({ x: 170.4, y: 95 }).wait(100),
      active: A,
      held: false,
    },
    {
      name: "small steps closer add up",
      run: (s) => heading(s.start()).wait(200).move({ x: 170.4, y: 95 }, { x: 170.8, y: 95 }).wait(200),
      active: B,
      held: true,
    },
    {
      name: "wandering back and forth doesn't renew it",
      run: (s) => heading(s.start()).wait(150).move({ x: 160, y: 98 }).wait(100).move({ x: 169, y: 95 }).wait(50),
      active: A,
      held: false,
    },
    {
      name: "a press outside the held toolbar ends it at once, at the same point",
      run: (s) => heading(s.start()).press({ x: 170, y: 95 }),
      active: A,
      held: false,
    },
    {
      name: "a touch press that doesn't count still ends it (P10)",
      run: (s) => {
        s.hoverable = false;
        heading(s.start()).press({ x: 170, y: 95 }, true);
      },
      active: undefined,
      hovered: A,
      held: false,
    },
    {
      name: "focus entering another item ends it (P10)",
      run: (s) => heading(s.start()).focus(C),
      active: C,
      hovered: A,
      held: false,
    },
    { name: "focus entering the held item doesn't", run: (s) => heading(s.start()).focus(B), active: B, held: true },
    {
      name: "the next pointer event after a scroll ends it, however close",
      run: (s) => heading(s.start()).send({ type: "scroll" }).move({ x: 180, y: 95 }),
      active: A,
      held: false,
    },
    {
      name: "the scroll alone doesn't",
      run: (s) => heading(s.start()).send({ type: "scroll" }),
      active: B,
      held: true,
    },
    {
      name: "the item moved away from under the last point: no hold (P1)",
      run: (s) => {
        s.start().move({ x: 150, y: 104 });
        s.layout.set(B, cellBoxes(400));
        s.move({ x: 170, y: 95 });
      },
      active: A,
      held: false,
    },
    {
      name: "an item with no toolbar has no hold",
      run: (s) => s.start().move({ x: 210, y: 210 }, { x: 210, y: 190 }),
      active: B,
      held: false,
    },
    {
      name: "a dismissed item has no hold",
      run: (s) => heading(s.start().move({ x: 150, y: 106 }).escape()),
      active: A,
      held: false,
    },
  ]);

  const tools = rect(200, 78, 300, 122);
  test.each([
    ["the point it left from", { x: 0, y: 300 }, true],
    ["on the straight line to the toolbar", { x: 120, y: 190 }, true],
    ["inside the 16 px around the toolbar", { x: 185, y: 63 }, true],
    ["beyond the 16 px", { x: 183, y: 62 }, false],
    ["behind the point it left from", { x: -10, y: 310 }, false],
    ["beside the hull", { x: 40, y: 200 }, false],
    ["past the toolbar", { x: 320, y: 60 }, false],
  ] as const)("the hull: %s", (_name, point, inside) => {
    expect(inHull(point, { x: 0, y: 300 }, tools)).toBe(inside);
  });

  test("the hull from a point in line with an edge of the box doesn't run on along that line", () => {
    expect(inHull({ x: 500, y: 62 }, { x: 0, y: 62 }, tools)).toBe(false);
    expect(inHull({ x: 100, y: 62 }, { x: 0, y: 62 }, tools)).toBe(true);
  });
});

describe("T5: pointer events that count", () => {
  table([
    {
      name: "a move at the last coordinates is ignored: a scroll under a still mouse changes nothing",
      run: (s) => {
        s.start().move(inB);
        s.layout.set(A, cellBoxes(100)).set(B, cellBoxes(0));
        s.move(inB);
      },
      active: B,
    },
    {
      name: "a press counts at the last coordinates too",
      run: (s) => s.start().move(inB).focus(A).press(inB),
      active: B,
    },
    { name: "a touch move never counts", run: (s) => s.start().pointer(inB, { touch: true }), active: undefined },
    { name: "a touch press counts with hover", run: (s) => s.start().press(inB, true), active: B },
    {
      name: "a touch press doesn't count without hover",
      run: (s) => {
        s.hoverable = false;
        s.start().press(inB, true);
      },
      active: undefined,
    },
    {
      name: "a mouse leaving the document clears the hovered item, and a hold",
      run: (s) => heading(s.start()).send({ type: "leave" }),
      active: undefined,
      hovered: undefined,
      held: false,
    },
  ]);
});

describe("T6: keys and focus", () => {
  table([
    {
      name: "focus leaving for nowhere: the hovered item",
      run: (s) => s.start().move(inB).focus(A).focus(undefined),
      active: B,
    },
    {
      name: "the end of a dressing reads focus without putting it first",
      run: (s) => {
        s.start().move(inB);
        s.focused = A;
        s.send({ type: "focus", entered: false });
      },
      active: B,
    },
    { name: "a key with focus in no item changes nothing", run: (s) => s.start().move(inB).key(), active: B },
  ]);
});

describe("T7: Escape", () => {
  table([
    {
      name: "hides the hovered item's toolbar",
      run: (s) => s.start().move(inB).escape(),
      active: undefined,
      dismissed: [B],
    },
    {
      name: "moving inside the cell keeps it hidden",
      run: (s) => s.start().move(inB).escape().move({ x: 150, y: 110 }),
      active: undefined,
      dismissed: [B],
    },
    {
      name: "over its hidden toolbar, in the neighbour: the neighbour shows, and it stays dismissed (P8)",
      run: (s) => s.start().move(inB).escape().move({ x: 210, y: 90 }),
      active: A,
      dismissed: [B],
    },
    {
      name: "outside both and back in: it shows again",
      run: (s) => s.start().move(inB).escape().move(inA, inB),
      active: B,
      dismissed: [],
    },
    {
      name: "a focused item elsewhere is active meanwhile",
      run: (s) => s.start().focus(A).move(inB).escape(),
      active: A,
      hovered: B,
      dismissed: [B],
    },
    {
      name: "with focus inside the hovered item it does nothing",
      run: (s) => s.start().focus(B).move(inB).escape(),
      active: B,
      dismissed: [],
    },
    {
      name: "when the hovered item isn't the active one it dismisses nothing",
      run: (s) => s.start().move(inB).focus(A).escape(),
      active: A,
      dismissed: [],
    },
    { name: "something else uses it: nothing", run: (s) => s.start().move(inB).escape(true), active: B, dismissed: [] },
    {
      name: "a drag uses it: nothing",
      run: (s) => s.start().move(inB).send({ type: "dragStart", id: B }).escape(),
      active: B,
      dismissed: [],
    },
    {
      name: "an open chip uses it: nothing",
      run: (s) => {
        s.hoverable = false;
        s.start().move(inB).send({ type: "open", id: B }).escape();
      },
      active: B,
      dismissed: [],
    },
    {
      name: "during a hold the item last found is dismissed and the hold ends",
      run: (s) => heading(s.start()).escape(),
      active: undefined,
      hovered: A,
      held: false,
      dismissed: [A],
    },
    {
      name: "a mouse leaving the document is outside it: it shows on the way back",
      run: (s) => s.start().move(inB).escape().send({ type: "leave" }).move({ x: 21, y: 150 }),
      active: B,
    },
  ]);
});

test("T7: an Escape that dismisses isn't also a key of T6 (P7); one that doesn't is", () => {
  const sim = new Sim().start().focus(A).move(inB).escape();
  expect(sim.state.focusFirst).toBe(false);
  expect(sim.escape().state.focusFirst).toBe(true);
});

describe("T8: a drag", () => {
  table([
    {
      name: "pointer events only update the last point",
      run: (s) => s.start().move(inA).send({ type: "dragStart", id: A }).move(inB, inC),
      active: A,
      hovered: A,
    },
    {
      name: "after it the dragged item is the hovered one, and a move at the drop's point is ignored",
      run: (s) =>
        s
          .start()
          .move(inA)
          .send({ type: "dragStart", id: A })
          .move(inC)
          .send({ type: "dragEnd", touch: false })
          .move(inC),
      active: A,
    },
    {
      name: "until the next pointer event that counts",
      run: (s) =>
        s
          .start()
          .send({ type: "dragStart", id: A })
          .move(inC)
          .send({ type: "dragEnd", touch: false })
          .move({ x: 21, y: 250 }),
      active: C,
    },
    {
      name: "by touch with hover: still the hovered one",
      run: (s) => s.start().send({ type: "dragStart", id: A }).send({ type: "dragEnd", touch: true }),
      active: A,
    },
    {
      name: "by touch without hover: no hovered item (P3)",
      run: (s) => {
        s.hoverable = false;
        s.start().send({ type: "dragStart", id: A }).send({ type: "dragEnd", touch: true });
      },
      active: undefined,
      hovered: undefined,
    },
    {
      name: "a mouse leaving the document during it changes nothing",
      run: (s) =>
        s.start().send({ type: "dragStart", id: A }).send({ type: "leave" }).send({ type: "dragEnd", touch: false }),
      active: A,
    },
  ]);
});

describe("T9: touch", () => {
  test("opening one closes the other open one, in whichever list, and closing one closes nothing else", () => {
    const sim = new Sim();
    sim.hoverable = false;
    sim.start(A, B, D).send({ type: "open", id: A }).send({ type: "open", id: D });
    expect(sim.closed).toEqual([A]);
    expect(sim.marked).toBe(D);
    sim.send({ type: "close", id: D });
    expect(sim.closed).toEqual([A]);
    expect(sim.marked).toBeUndefined();
  });

  test("hover starting to match: nothing closes, the order is worked out again, and focus on a chip goes to its Tab stop (P13)", () => {
    const sim = new Sim();
    sim.hoverable = false;
    sim.start().move(inB).send({ type: "open", id: A });
    expect(sim.marked).toBe(A);
    sim.hoverable = true;
    sim.send({ type: "hover", chip: A });
    expect(sim.closed).toEqual([]);
    expect(sim.stops).toEqual([A]);
    expect(sim.marked).toBe(B);
  });

  test("hover ending moves no focus: the chip is what shows then", () => {
    const sim = new Sim();
    sim.start();
    sim.hoverable = false;
    sim.send({ type: "hover", chip: A });
    expect(sim.stops).toEqual([]);
  });
});

describe("T11: a press must begin in the toolbar", () => {
  const press = (
    pointer: number,
    tools: ItemId | undefined,
    { kind = "mouse", primary = true, button = 0 } = {},
  ): PressEvent => ({ type: "press", pointer, kind, tools, primary, button });
  const click = (pointer?: number): PressEvent => ({ type: "click", byPointer: true, pointer });
  /** A key's click, or `click()`'s. */
  const keyClick: PressEvent = { type: "click", byPointer: false, pointer: undefined };
  const touch = { kind: "touch" };

  // `acts`: for each click in turn, whether it would act on a button in A's toolbar. `left`: the pointers still kept.
  test.each<{ name: string; events: PressEvent[]; acts: boolean[]; left?: number[] }>([
    { name: "begun in this toolbar: acts", events: [press(1, A), click(1)], acts: [true], left: [] },
    { name: "begun outside every toolbar: doesn't", events: [press(1, undefined), click(1)], acts: [false], left: [] },
    { name: "begun in another item's toolbar: doesn't", events: [press(1, B), click(1)], acts: [false] },
    { name: "no press before it: acts", events: [click(1)], acts: [true] },
    {
      name: "a press goes with its click, so the next click has none",
      events: [press(1, undefined), click(1), click()],
      acts: [false, true],
    },
    {
      name: "a key's click acts whatever was pressed, and doesn't use the press up",
      events: [press(1, undefined), keyClick, click(1)],
      acts: [true, false],
    },
    {
      name: "the middle button's press isn't kept",
      events: [press(1, undefined, { button: 1 }), click()],
      acts: [true],
    },
    { name: "nor the right one's", events: [press(1, undefined, { button: 2 }), click()], acts: [true] },
    {
      name: "a click is judged by its own pointer's press, whichever pressed last",
      events: [press(5, A, touch), press(1, undefined), click(5), click(1)],
      acts: [true, false],
    },
    ...[undefined, 0, -1].map((id) => ({
      name: `a click with no usable id (${id}) is judged by the last press`,
      events: [press(5, A, touch), press(1, undefined), click(id)],
      acts: [false],
      left: [5],
    })),
    {
      name: "0 is usable where a press has it (Firefox's mouse)",
      events: [press(0, A), press(5, undefined, touch), click(0)],
      acts: [true],
      left: [5],
    },
    {
      name: "a click whose own pointer never pressed acts, and uses no other's press up",
      events: [press(1, undefined), click(9)],
      acts: [true],
      left: [1],
    },
    {
      name: "a cancel forgets its own pointer's press only",
      events: [press(5, A, touch), press(1, undefined), { type: "cancel", pointer: 5 }],
      acts: [],
      left: [1],
    },
    {
      name: "any key forgets them all",
      events: [press(5, A, touch), press(1, A), { type: "key" }],
      acts: [],
      left: [],
    },
    { name: "Done forgets them all", events: [press(5, A, touch), press(1, A), { type: "done" }], acts: [], left: [] },
    {
      name: "a newer press of the same pointer replaces it, and is the last",
      events: [press(1, undefined), press(5, undefined, touch), press(1, A), click()],
      acts: [true],
      left: [5],
    },
    {
      name: "a primary press forgets the older ones of its type, and only those",
      events: [press(1, A), press(5, A, touch), press(6, A, touch)],
      acts: [],
      left: [1, 6],
    },
    {
      name: "a second finger's press forgets none",
      events: [press(5, A, touch), press(6, A, { ...touch, primary: false })],
      acts: [],
      left: [5, 6],
    },
  ])("$name", ({ events, acts, left }) => {
    let presses: Presses = [];
    const answers: boolean[] = [];
    for (const event of events) {
      const next = pressStep(presses, event);
      presses = next.presses;
      if (event.type === "click") answers.push(clickActs(event.byPointer, next.judge, A));
      else expect(next.judge).toBeUndefined();
    }
    expect(answers).toEqual(acts);
    if (left) expect(presses.map(({ pointer }) => pointer)).toEqual(left);
  });
});

describe("T12: without hover the hovered item is never the active one", () => {
  const hoverless = (run: (sim: Sim) => unknown) => (sim: Sim) => {
    sim.hoverable = false;
    run(sim);
  };
  table([
    { name: "a mouse or pen over an item", run: hoverless((s) => s.start().move(inB)), active: undefined, hovered: B },
    { name: "it leaves the focused item active", run: hoverless((s) => s.start().focus(A).move(inB)), active: A },
    {
      name: "a drag by mouse there leaves no item active once it ends",
      run: hoverless((s) => s.start().send({ type: "dragStart", id: A }).send({ type: "dragEnd", touch: false })),
      active: undefined,
    },
    {
      name: "hover ending takes it off",
      run: (s) => {
        s.start().move(inB);
        s.hoverable = false;
        s.send({ type: "hover", chip: undefined });
      },
      active: undefined,
    },
  ]);
});

describe("lists dressed while a refresh loads work as at any time", () => {
  /** A refresh undresses the lists; Done then Edit dresses them before the load ends. */
  const loading = (sim: Sim) => sim.start().send({ type: "undress" }).release(A, B, C).send({ type: "settle" });
  const editedAgain = (sim: Sim) => loading(sim).send({ type: "done" }).start();
  table([
    { name: "a pointer event finds the hovered item", run: (s) => editedAgain(s).move(inB), active: B },
    { name: "heading for the toolbar holds it", run: (s) => heading(editedAgain(s)), active: B, held: true },
    {
      name: "a dismissed item shows again after leaving and coming back",
      run: (s) => editedAgain(s).move(inB).escape().move(inA, inB),
      active: B,
      dismissed: [],
    },
    {
      name: "an item removed and put back by Undo isn't hovered",
      run: (s) => editedAgain(s).move(inB).redress([A, B, C], [A, C]).redress([A, C], [A, B, C]),
      active: undefined,
      hovered: undefined,
    },
    {
      name: "an item removed while dismissed is no longer dismissed when Undo puts it back",
      run: (s) => editedAgain(s).move(inB).escape().redress([A, B, C], [A, C]).redress([A, C], [A, B, C]),
      active: undefined,
      dismissed: [],
    },
    {
      name: "with no cell registered, a pointer event after the focus puts the hovered item first",
      run: (s) => {
        loading(s).focus(A).move(inC);
        s.register(A, B, C).send({ type: "dressed", found: C });
      },
      active: C,
      hovered: C,
    },
    {
      name: "with no cell registered, focus after the last pointer event puts the focused item first",
      run: (s) => {
        // The shell reads no focused item while none is registered.
        loading(s).move(inB).send({ type: "focus", entered: true });
        s.focused = A;
        s.register(A, B, C).send({ type: "dressed", found: B });
      },
      active: A,
      hovered: B,
    },
    {
      name: "with no cell registered, a key after the last pointer event puts the focused item first",
      run: (s) => {
        loading(s).move(inB).send({ type: "key", escape: false, taken: false });
        s.focused = A;
        s.register(A, B, C).send({ type: "dressed", found: B });
      },
      active: A,
      hovered: B,
    },
    {
      name: "with no cell registered, a pointer event leaves the dismissed items alone",
      run: (s) => {
        s.start().move(inB).escape().send({ type: "undress" }).release(A, B, C).move(inC);
        s.register(A, B, C).send({ type: "dressed", found: C });
      },
      active: C,
      dismissed: [B],
    },
  ]);
});

describe("the lifecycle table", () => {
  table([
    { name: "Edit: the focused item, if any", run: (s) => ((s.focused = A), s.start()), active: A, hovered: undefined },
    {
      name: "Done: everything cleared",
      run: (s) => heading(s.start()).send({ type: "done" }),
      active: undefined,
      hovered: undefined,
      held: false,
      dismissed: [],
    },
    {
      name: "Done with a dismissed item: cleared",
      run: (s) => s.start().move(inB).escape().send({ type: "done" }),
      active: undefined,
      dismissed: [],
    },
    {
      name: "not editing, no event is acted on",
      run: (s) => s.start().send({ type: "done" }).move(inB).focus(A).key().send({ type: "dragStart", id: A }),
      active: undefined,
      hovered: undefined,
    },
    {
      name: "Edit again: none hovered until a pointer event, even at the point it was left",
      run: (s) => s.start().move(inB).send({ type: "done" }).send({ type: "edit" }),
      active: undefined,
    },
    {
      name: "Edit again: a pointer event at that point counts",
      run: (s) => s.start().move(inB).send({ type: "done" }).send({ type: "edit" }).move(inB),
      active: B,
    },
    {
      name: "a re-dress on the same elements: hovered kept",
      run: (s) => s.start().move(inB).redress([A, B, C]),
      active: B,
    },
    {
      name: "a re-dress: dismissed kept",
      run: (s) => s.start().move(inB).escape().redress([A, B, C]),
      active: undefined,
      dismissed: [B],
    },
    {
      name: "a re-dress: the hold ends on the item found",
      run: (s) => heading(s.start()).redress([A, B, C]),
      active: A,
      held: false,
    },
    {
      name: "a re-dress of another list ends a hold too",
      run: (s) => heading(s.start().register(D)).redress([D]),
      active: A,
      held: false,
    },
    {
      name: "a refresh under a still pointer: active again as soon as its cells register (P6)",
      run: (s) =>
        s.start().move(inB).send({ type: "undress" }).release(A, B, C).send({ type: "settle" }).register(A, B, C),
      active: B,
    },
    {
      name: "a refresh: pointer events update only the last point; the hovered item is found once dressed",
      run: (s) => {
        s.start().move(inB).send({ type: "undress" }).release(A, B, C).move(inA).register(A, B, C);
        expect(s.marked).toBeUndefined();
        s.send({ type: "dressed", found: s.find(s.state.last!) });
      },
      active: A,
    },
    {
      name: "a refresh: an item the last target is in is active before its list's first paint",
      run: (s) =>
        s
          .start()
          .send({ type: "undress" })
          .release(A, B, C)
          .move(inA)
          .send({ type: "register", ids: [A, B, C], inside: A }),
      active: A,
    },
    {
      name: "a refresh: dismissed kept by element",
      run: (s) =>
        s
          .start()
          .move(inB)
          .escape()
          .send({ type: "undress" })
          .release(A, B, C)
          .send({ type: "settle" })
          .register(A, B, C)
          .send({ type: "dressed", found: B }),
      active: undefined,
      dismissed: [B],
    },
    {
      name: "a refresh: a hold is cleared",
      run: (s) => heading(s.start()).send({ type: "undress" }).release(A, B, C),
      active: undefined,
      held: false,
    },
    {
      name: "a swap: none hovered until a pointer event counts, the focused item active",
      run: (s) => {
        s.start().move(inB).escape().release(A, B, C);
        s.layout.set(11, cellBoxes(0)).set(12, cellBoxes(100));
        s.focused = 11;
        s.register(11, 12).send({ type: "settle" }).move(inB);
      },
      active: 11,
      hovered: undefined,
      dismissed: [],
    },
    {
      name: "the active item is removed: none hovered, and Undo bringing its element back doesn't hover it",
      run: (s) => s.start().move(inB).redress([A, B, C], [A, C]).redress([A, C], [A, B, C]),
      active: undefined,
      hovered: undefined,
    },
    {
      name: "Discard of a never-published document: hovered, dismissed and its own hold go with its cells",
      run: (s) => heading(s.start()).release(A, B, C).send({ type: "settle" }),
      active: undefined,
      hovered: undefined,
      held: false,
      dismissed: [],
    },
    {
      name: "Discard of another document leaves a hold alone",
      run: (s) => heading(s.start().register(D)).release(D).send({ type: "settle" }),
      active: B,
      held: true,
    },
    {
      name: "a drag starts: the dragged item is hovered, its dismissal and any hold cleared",
      run: (s) => s.start().move(inB).escape().send({ type: "dragStart", id: B }),
      active: B,
      hovered: B,
      held: false,
      dismissed: [],
    },
    {
      name: "a popover, sheet or overlay under the pointer: none hovered, the focused item active",
      run: (s) =>
        s
          .start()
          .focus(A)
          .move(inB)
          .send({
            type: "pointer",
            press: false,
            touch: false,
            point: { x: 20, y: 151 },
            found: undefined,
            boxes: LAYOUT,
            inTools: false,
          }),
      active: A,
      hovered: undefined,
    },
    {
      name: "a cleared timer's callback: no effect",
      run: (s) => {
        heading(s.start());
        const { token } = s.timer!;
        s.move({ x: 180, y: 95 }).send({ type: "expire", token });
      },
      active: B,
      held: true,
    },
  ]);
});

// ---------- Invariants, over random event sequences ----------

/** A small seeded generator (mulberry32): the same seed gives the same sequence. */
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

describe("invariants over random event sequences", () => {
  const LISTS = [[A, B, C], [D]] as const;
  /** In B, just under the line it shares with A, left of its toolbar: a short move on from here can start a hold. */
  const belowTheLine: Point = { x: 150, y: 104 };

  test.each(Array.from({ length: 12 }, (_, seed) => seed))("seed %i", (seed) => {
    const next = random(seed);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
    const sim = new Sim().start();
    let at: Point = inB;
    /** When the running hold started, or its pointer last got closer: kept here, apart from the core's own timer. */
    let since = 0;
    let nearest = Infinity;
    let holds = 0;
    let renewals = 0;
    let expiries = 0;

    for (let count = 0; count < 5000; count += 1) {
      // Back to a dressed, editing mount now and then: the random lifecycle events mostly leave it.
      if (next() < 0.1) sim.start(...LISTS.flat()).send({ type: "dressed", found: undefined });
      const before = sim.state.hold;
      // A hold sees mostly moves and time, and one event in five of any kind.
      const kind = next() * (before && next() < 0.8 ? 0.65 : 1);
      // Mostly short moves, so that holds start and go on.
      if (kind < 0.5) {
        const jump = next() < 0.2;
        // While a toolbar is held, mostly towards it (B's), sometimes back: that is what renews a hold.
        const along = next() * 0.4 - 0.1;
        if (jump) at = pick([inA, inB, inC, inD, nowhere, belowTheLine, belowTheLine]);
        else if (before || at === belowTheLine) at = { x: at.x + (250 - at.x) * along, y: at.y + (80 - at.y) * along };
        else at = { x: at.x + next() * 24 - 6, y: at.y + next() * 24 - 14 };
        sim.pointer(at, { press: next() < 0.05, touch: next() < 0.05 });
      } else if (kind < 0.65) {
        sim.wait(next() * 400);
        if (before && !sim.state.hold) expiries += 1;
      } else if (kind < 0.7) sim.focus(pick([A, B, C, D, undefined]));
      else if (kind < 0.75) sim.key(next() < 0.6, next() < 0.2);
      else if (kind < 0.8) sim.redress([...pick(LISTS)]);
      else if (kind < 0.82) sim.release(...pick(LISTS)).send({ type: "settle" });
      else if (kind < 0.86) sim.register(...pick(LISTS));
      else {
        sim.send(
          pick<ToolsEvent>([
            { type: "scroll" },
            { type: "leave" },
            { type: "done" },
            { type: "edit" },
            { type: "edit" },
            { type: "undress" },
            { type: "dressed", found: pick([A, B, undefined]) },
            { type: "dragStart", id: pick([A, D]) },
            { type: "dragEnd", touch: next() < 0.5 },
            { type: "open", id: pick([A, D]) },
            { type: "close", id: pick([A, D]) },
            { type: "expire", token: Math.floor(next() * 20) },
          ]),
        );
      }

      const { hold, active, editing, cells } = sim.state;
      // At most one active: the attribute is where the state says, on a registered cell.
      expect(sim.marked).toBe(active);
      if (active !== undefined) expect(cells.has(active)).toBe(true);
      // Nothing active, held or timed after Done.
      if (!editing) expect([sim.marked, hold, sim.timer]).toEqual([undefined, undefined, undefined]);
      // One timer, exactly while a hold runs.
      expect(sim.timer !== undefined).toBe(hold !== undefined);
      expect(sim.timer?.token).toBe(hold?.token);
      // No hold outlives its bound, counted from its start or from the last time its pointer got closer.
      if (hold && (!before || hold.near < nearest)) {
        if (before) {
          expect(hold.near).toBeLessThanOrEqual(nearest - CLOSER);
          renewals += 1;
        } else holds += 1;
        since = sim.clock;
      }
      nearest = hold?.near ?? Infinity;
      if (hold) expect(sim.clock - since).toBeLessThan(HOLD_MS);
    }
    sim.send({ type: "done" });
    expect(sim.marked).toBeUndefined();
    expect(sim.timer).toBeUndefined();
    // Not a vacuous pass: holds started, were renewed and ran out.
    expect(Math.min(holds, renewals, expiries)).toBeGreaterThan(0);
  });
});

test.each([1, 2, 3, 4, 5])("the bound on presses, over random event sequences (seed %i)", (seed) => {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const KINDS = ["mouse", "touch", "pen"] as const;
  let presses: Presses = [];
  /** Per type, the pointers that pressed since its last primary press, that one included: kept apart from the core. */
  const since = new Map<string, Set<number>>();
  let most = 0;
  for (let count = 0; count < 2000; count += 1) {
    const kind = pick(KINDS);
    // A pointer id belongs to one type.
    const pointer = KINDS.indexOf(kind) * 10 + Math.floor(next() * 5);
    const roll = next();
    if (roll < 0.7) {
      const [primary, button] = [next() < 0.3, pick([0, 0, 0, 1, 2])];
      if (button === 0) since.set(kind, new Set([...(primary ? [] : (since.get(kind) ?? [])), pointer]));
      presses = pressStep(presses, {
        type: "press",
        pointer,
        kind,
        primary,
        button,
        tools: pick([A, undefined]),
      }).presses;
      // The latest is the last.
      if (button === 0) expect(presses.at(-1)?.pointer).toBe(pointer);
    } else {
      const before = presses;
      const event = pick<PressEvent>([
        { type: "click", byPointer: true, pointer: pick([pointer, undefined]) },
        { type: "click", byPointer: false, pointer: undefined },
        { type: "cancel", pointer },
        ...(next() < 0.1 ? [{ type: "key" } as const, { type: "done" } as const] : []),
      ]);
      const { presses: after, judge } = pressStep(before, event);
      // Nothing but a press adds one, and a click takes away exactly the press it is judged by.
      expect(before).toEqual(expect.arrayContaining([...after]));
      if (event.type === "click") expect(after).toEqual(before.filter((one) => one !== judge));
      presses = after;
    }
    expect(new Set(presses.map((one) => one.pointer)).size).toBe(presses.length);
    for (const one of presses) expect(since.get(one.kind)?.has(one.pointer)).toBe(true);
    most = Math.max(most, presses.length);
  }
  // Not a vacuous pass: several were kept at once.
  expect(most).toBeGreaterThan(3);
});
