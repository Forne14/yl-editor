// The tags widget's key core (#81): one named row per cell of the table at the top of tags-core.ts, then a property
// test of random event sequences against its invariants. Pure: no DOM, no timers.
import { describe, expect, test } from "vitest";
import {
  absorb,
  initialTags,
  readTags,
  stepTags,
  type TagsEffect,
  type TagsEvent,
  type TagsState,
} from "./tags-core.ts";

const FOUR = ["design", "local", "print", "zine"];
const at = (active: number, tags: readonly string[] = FOUR): TagsState => ({ tags, active });
const chipKey = (index: number, key: string, modified = false, repeat = false): TagsEvent => ({
  type: "chipKey",
  index,
  key,
  modified,
  repeat,
});
const inputKey = (key: string, value = "", modified = false, repeat = false): TagsEvent => ({
  type: "inputKey",
  key,
  value,
  modified,
  repeat,
});

interface Row {
  name: string;
  state: TagsState;
  event: TagsEvent;
  next: TagsState;
  effects: TagsEffect[];
  handled: boolean;
}

const unchanged = (name: string, state: TagsState, event: TagsEvent): Row => ({
  name,
  state,
  event,
  next: state,
  effects: [],
  handled: false,
});

const ROWS: Row[] = [
  // Moving between chips
  {
    name: "← on a chip after the first focuses the previous one",
    state: at(2),
    event: chipKey(2, "ArrowLeft"),
    next: at(1),
    effects: [{ type: "focusChip", index: 1 }],
    handled: true,
  },
  {
    name: "← on the first chip stays there (no wrap)",
    state: at(0),
    event: chipKey(0, "ArrowLeft"),
    next: at(0),
    effects: [{ type: "focusChip", index: 0 }],
    handled: true,
  },
  {
    name: "→ on a chip before the last focuses the next one",
    state: at(1),
    event: chipKey(1, "ArrowRight"),
    next: at(2),
    effects: [{ type: "focusChip", index: 2 }],
    handled: true,
  },
  {
    name: "→ on the last chip stays there (no wrap)",
    state: at(3),
    event: chipKey(3, "ArrowRight"),
    next: at(3),
    effects: [{ type: "focusChip", index: 3 }],
    handled: true,
  },
  // Each chip is its own grid row, so ↑ and ↓ move between rows as ← and → do (PR #85 review round 2).
  {
    name: "↑ on a chip after the first focuses the previous one",
    state: at(2),
    event: chipKey(2, "ArrowUp"),
    next: at(1),
    effects: [{ type: "focusChip", index: 1 }],
    handled: true,
  },
  {
    name: "↓ on a chip before the last focuses the next one",
    state: at(1),
    event: chipKey(1, "ArrowDown"),
    next: at(2),
    effects: [{ type: "focusChip", index: 2 }],
    handled: true,
  },
  {
    name: "Home on a chip focuses the first",
    state: at(2),
    event: chipKey(2, "Home"),
    next: at(0),
    effects: [{ type: "focusChip", index: 0 }],
    handled: true,
  },
  {
    name: "End on a chip focuses the last",
    state: at(1),
    event: chipKey(1, "End"),
    next: at(3),
    effects: [{ type: "focusChip", index: 3 }],
    handled: true,
  },

  // Removing by key
  {
    name: "Delete on a chip before the last removes it, announces once and focuses the next",
    state: at(1),
    event: chipKey(1, "Delete"),
    next: at(1, ["design", "print", "zine"]),
    effects: [
      { type: "announceRemoved", tag: "local" },
      { type: "focusChip", index: 1 },
    ],
    handled: true,
  },
  {
    name: "Backspace on a chip before the last removes it like Delete",
    state: at(0),
    event: chipKey(0, "Backspace"),
    next: at(0, ["local", "print", "zine"]),
    effects: [
      { type: "announceRemoved", tag: "design" },
      { type: "focusChip", index: 0 },
    ],
    handled: true,
  },
  {
    name: "Delete on the last chip of several removes it and focuses the previous",
    state: at(3),
    event: chipKey(3, "Delete"),
    next: at(2, ["design", "local", "print"]),
    effects: [
      { type: "announceRemoved", tag: "zine" },
      { type: "focusChip", index: 2 },
    ],
    handled: true,
  },
  {
    name: "Backspace on the only chip removes it and focuses the input",
    state: at(0, ["design"]),
    event: chipKey(0, "Backspace"),
    next: at(0, []),
    effects: [{ type: "announceRemoved", tag: "design" }, { type: "focusInput" }],
    handled: true,
  },
  unchanged("Delete on a chip with a modifier is left to the browser", at(1), chipKey(1, "Delete", true)),
  unchanged("Backspace on a chip with a modifier is left to the browser", at(1), chipKey(1, "Backspace", true)),
  unchanged("an arrow on a chip with a modifier is left to the browser", at(1), chipKey(1, "ArrowRight", true)),
  unchanged("Enter on a chip does nothing", at(1), chipKey(1, "Enter")),
  unchanged("Esc on a chip is left to the popover (Cancel)", at(1), chipKey(1, "Escape")),
  unchanged("Tab on a chip is left to the browser", at(1), chipKey(1, "Tab")),
  unchanged("a letter on a chip does nothing", at(1), chipKey(1, "a")),
  unchanged("a key on a chip that is gone does nothing", at(0, ["design"]), chipKey(3, "Delete")),
  // A held key repeats, and the repeats land wherever focus has moved: only a fresh press removes (PR #85 review).
  {
    name: "a held Delete on a chip (a repeat) removes nothing, and its default is held back",
    state: at(1),
    event: chipKey(1, "Delete", false, true),
    next: at(1),
    effects: [],
    handled: true,
  },
  {
    name: "a held Backspace on a chip (a repeat) removes nothing, and its default is held back",
    state: at(3),
    event: chipKey(3, "Backspace", false, true),
    next: at(3),
    effects: [],
    handled: true,
  },
  {
    name: "a held arrow on a chip (a repeat) still moves",
    state: at(1),
    event: chipKey(1, "ArrowRight", false, true),
    next: at(2),
    effects: [{ type: "focusChip", index: 2 }],
    handled: true,
  },

  // The input
  {
    name: "Backspace in the empty input focuses the last chip without removing it",
    state: at(0),
    event: inputKey("Backspace"),
    next: at(3),
    effects: [{ type: "focusChip", index: 3 }],
    handled: true,
  },
  unchanged("Backspace in the empty input with no tags is left to the browser", at(0, []), inputKey("Backspace")),
  unchanged("Backspace in an input with text deletes text", at(0), inputKey("Backspace", "ry")),
  unchanged(
    "Backspace in the empty input with a modifier is left to the browser",
    at(0),
    inputKey("Backspace", "", true),
  ),
  unchanged(
    "a held Backspace that empties the input (a repeat) stays in the input",
    at(0),
    inputKey("Backspace", "", false, true),
  ),
  unchanged("Delete in the empty input does nothing to the chips", at(0), inputKey("Delete")),
  unchanged("Esc in the input is left to the popover (Cancel)", at(0), inputKey("Escape")),
  {
    name: "Enter in an input with text adds it as a tag and empties the input",
    state: at(2),
    event: inputKey("Enter", " rye "),
    next: at(2, [...FOUR, "rye"]),
    effects: [{ type: "setInput", value: "" }],
    handled: true,
  },
  // An Enter that confirms an IME composition arrives with isComposing, folded into `modified` by the shell.
  unchanged(
    "Enter with a modifier or during an IME composition is left to the browser",
    at(2),
    inputKey("Enter", "とうきょう", true),
  ),
  unchanged("Enter with a modifier in a blank input does not commit", at(2), inputKey("Enter", "", true)),
  {
    name: "Enter in a blank input commits",
    state: at(2),
    event: inputKey("Enter", "  "),
    next: at(2),
    effects: [{ type: "commit" }],
    handled: true,
  },

  // Typing
  {
    name: "typing a comma adds each new, non-blank part before it and keeps the rest typed",
    state: at(1),
    event: { type: "typed", value: "rye, , local,spelt,sou" },
    next: at(1, [...FOUR, "rye", "spelt"]),
    effects: [{ type: "setInput", value: "sou" }],
    handled: false,
  },
  unchanged("typing with no comma changes nothing", at(1), { type: "typed", value: "rye" }),

  // The ×
  {
    name: "a click on a ×, focus input; the roving stop stays on its chip when that chip is after the removed one",
    state: at(3),
    event: { type: "removeClick", index: 1 },
    next: at(2, ["design", "print", "zine"]),
    effects: [{ type: "announceRemoved", tag: "local" }, { type: "focusInput" }],
    handled: false,
  },
  {
    name: "a click on the × of the roving chip, the last, moves the stop to the new last chip",
    state: at(3),
    event: { type: "removeClick", index: 3 },
    next: at(2, ["design", "local", "print"]),
    effects: [{ type: "announceRemoved", tag: "zine" }, { type: "focusInput" }],
    handled: false,
  },
  {
    name: "a click on the only chip's × leaves no tags and focuses the input",
    state: at(0, ["design"]),
    event: { type: "removeClick", index: 0 },
    next: at(0, []),
    effects: [{ type: "announceRemoved", tag: "design" }, { type: "focusInput" }],
    handled: false,
  },
  unchanged("a click on the × of a chip that is gone does nothing", at(0, ["design"]), {
    type: "removeClick",
    index: 2,
  }),

  // Focus
  {
    name: "a chip taking focus becomes the roving tab stop",
    state: at(0),
    event: { type: "chipFocus", index: 2 },
    next: at(2),
    effects: [],
    handled: false,
  },
];

describe("the tags key table", () => {
  test.each(ROWS.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    const result = stepTags(row.state, row.event);
    expect(result.state).toEqual(row.next);
    expect(result.effects).toEqual(row.effects);
    expect(result.handled).toBe(row.handled);
  });
});

describe("helpers", () => {
  test("initialTags starts the roving stop on the first chip", () => {
    expect(initialTags(["a", "b"])).toEqual({ tags: ["a", "b"], active: 0 });
    expect(initialTags([])).toEqual({ tags: [], active: 0 });
  });

  test("absorb skips blanks and tags already there, and keeps what follows the last comma", () => {
    expect(absorb(["a"], "b, ,a, c ,d")).toEqual({ tags: ["a", "b", "c"], remainder: "d" });
    expect(absorb(["a"], "no comma")).toEqual({ tags: ["a"], remainder: "no comma" });
  });

  test("readTags adds what is still typed to the list a commit writes", () => {
    expect(readTags(at(0, ["a"]), " b ")).toEqual(["a", "b"]);
    expect(readTags(at(0, ["a"]), "")).toEqual(["a"]);
  });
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

const KEYS = ["ArrowLeft", "ArrowRight", "Home", "End", "Delete", "Backspace", "Enter", "Escape", "Tab", "x"];
const WORDS = ["", "rye", "a,", "b, c,", " , ", "d,e"];

/** Where focus is, as the shell would see it: a chip, the input, or (never) somewhere else. */
type Focus = { on: "chip"; index: number } | { on: "input" };

function randomEvent(next: () => number, state: TagsState, focus: Focus): TagsEvent {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  // Mostly events on where focus really is; sometimes a stale index, as a late event after a re-render could carry.
  const index = next() < 0.1 ? Math.floor(next() * 6) : focus.on === "chip" ? focus.index : 0;
  const modified = next() < 0.1;
  switch (pick(["key", "key", "key", "input", "typed", "click", "focus"] as const)) {
    case "key":
      return focus.on === "chip" ? chipKey(index, pick(KEYS), modified) : inputKey(pick(KEYS), pick(WORDS), modified);
    case "input":
      return inputKey(pick(KEYS), pick(WORDS), modified);
    case "typed":
      return { type: "typed", value: pick(WORDS) };
    case "click":
      return { type: "removeClick", index: Math.floor(next() * Math.max(1, state.tags.length + 1)) };
    case "focus":
      return { type: "chipFocus", index: Math.floor(next() * Math.max(1, state.tags.length)) };
  }
}

describe("invariants over random event sequences", () => {
  test.each(Array.from({ length: 40 }, (_, index) => index + 1))("seed %i: 300 events keep every invariant", (seed) => {
    const next = random(seed);
    let state = initialTags(["one", "two", "three"]);
    let focus: Focus = { on: "input" };
    for (let n = 0; n < 300; n++) {
      const event = randomEvent(next, state, focus);
      // The shell only sends chipFocus for a chip that exists.
      if (event.type === "chipFocus" && event.index >= state.tags.length) continue;
      const before = state;
      const { state: after, effects } = stepTags(state, event);
      state = after;
      const why = `seed ${seed}, event ${n}: ${JSON.stringify(event)} on ${JSON.stringify(before)}`;

      // Exactly one chip holds tabindex="0" whenever there are chips.
      if (state.tags.length > 0) {
        expect(state.active, why).toBeGreaterThanOrEqual(0);
        expect(state.active, why).toBeLessThan(state.tags.length);
      } else expect(state.active, why).toBe(0);

      // Tags stay unique and non-blank.
      expect(new Set(state.tags).size, why).toBe(state.tags.length);
      expect(
        state.tags.every((tag) => tag.trim() === tag && tag !== ""),
        why,
      ).toBe(true);

      const focuses = effects.filter((effect) => effect.type === "focusChip" || effect.type === "focusInput");
      const announces = effects.filter((effect) => effect.type === "announceRemoved");
      const removed = before.tags.length - state.tags.length;
      if (removed > 0) {
        // A removal takes one tag, announces it once, and always moves focus.
        expect(removed, why).toBe(1);
        expect(announces, why).toHaveLength(1);
        expect(focuses, why).toHaveLength(1);
      } else expect(announces, why).toHaveLength(0);
      expect(focuses.length, why).toBeLessThanOrEqual(1);

      for (const effect of focuses) {
        if (effect.type === "focusChip") {
          expect(effect.index, why).toBeLessThan(state.tags.length);
          expect(effect.index, why).toBe(state.active);
          focus = { on: "chip", index: effect.index };
        } else focus = { on: "input" };
      }
      if (event.type === "chipFocus") focus = { on: "chip", index: event.index };

      // Focus always lands on a chip that exists or on the input.
      if (focus.on === "chip") expect(focus.index, why).toBeLessThan(state.tags.length);
    }
  });
});
