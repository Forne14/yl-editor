// The value-list move rule (#68, contract D3), table-driven: one named row per case of the contract's Testing section,
// then a property test over random stored arrays and presses. Pure: no DOM, no timers.
import { describe, expect, test } from "vitest";
import { applyArrayOp } from "../path.ts";
import { resolveValueMove, type ValueMove, type ValuePlace } from "./value-move.ts";

/** The portfolio's case: a pinned lead stored first, a stale value the page doesn't show, four cards in stored order. */
const STORED = ["lead", "scout", "harbor", "old-pilot", "lumen", "orchard"];
const SHOWN = ["scout", "harbor", "lumen", "orchard"];

const without = (array: readonly string[], value: string) => array.filter((entry) => entry !== value);
const after = (stored: readonly unknown[], move: ValueMove): unknown[] =>
  "nothing" in move ? [...stored] : applyArrayOp({ list: [...stored] }, ["list"], { kind: "move", ...move }).list;

interface Row {
  name: string;
  stored: unknown;
  orderable: readonly string[];
  moved: string;
  place: ValuePlace;
  expected: ValueMove;
  /** The stored array once the move is applied, when there is one. */
  result?: readonly string[];
}

const rows: Row[] = [
  {
    name: "Move up goes before the previous shown item, past a hidden value",
    stored: STORED,
    orderable: SHOWN,
    moved: "lumen",
    place: "up",
    expected: { from: 4, to: 2 },
    result: ["lead", "scout", "lumen", "harbor", "old-pilot", "orchard"],
  },
  {
    name: "Move down goes after the next shown item, past a hidden value",
    stored: STORED,
    orderable: SHOWN,
    moved: "harbor",
    place: "down",
    expected: { from: 2, to: 4 },
    result: ["lead", "scout", "old-pilot", "lumen", "harbor", "orchard"],
  },
  {
    name: "Move up on the first shown item has no neighbour: the pinned lead is not one",
    stored: STORED,
    orderable: SHOWN,
    moved: "scout",
    place: "up",
    expected: { nothing: "no-neighbour" },
  },
  {
    name: "Move down on the last shown item has no neighbour",
    stored: STORED,
    orderable: SHOWN,
    moved: "orchard",
    place: "down",
    expected: { nothing: "no-neighbour" },
  },
  {
    name: "a drop first goes before the item it now precedes, and the lead keeps its place",
    stored: STORED,
    orderable: SHOWN,
    moved: "orchard",
    place: { before: "scout" },
    expected: { from: 5, to: 1 },
    result: ["lead", "orchard", "scout", "harbor", "old-pilot", "lumen"],
  },
  {
    name: "a drop last goes after the item it now follows",
    stored: STORED,
    orderable: SHOWN,
    moved: "scout",
    place: { after: "orchard" },
    expected: { from: 1, to: 5 },
    result: ["lead", "harbor", "old-pilot", "lumen", "orchard", "scout"],
  },
  {
    name: "a neighbour gone from the stored array resolves to nothing",
    stored: without(STORED, "lumen"),
    orderable: SHOWN,
    moved: "harbor",
    place: "down",
    expected: { nothing: "neighbour-gone" },
  },
  {
    name: "a moved value gone from the stored array resolves to nothing",
    stored: without(STORED, "lumen"),
    orderable: SHOWN,
    moved: "lumen",
    place: "up",
    expected: { nothing: "moved-gone" },
  },
  {
    name: "values only another copy shows are never named and keep their places",
    stored: STORED,
    orderable: ["scout", "lumen"],
    moved: "scout",
    place: "down",
    expected: { from: 1, to: 4 },
    result: ["lead", "harbor", "old-pilot", "lumen", "scout", "orchard"],
  },
  {
    name: "a value stored twice resolves to its first match",
    stored: ["b", "a", "c", "a"],
    orderable: ["b", "a", "c"],
    moved: "a",
    place: "down",
    expected: { from: 1, to: 2 },
    result: ["b", "c", "a", "a"],
  },
  {
    name: "a neighbour stored twice resolves to its first match",
    stored: ["a", "b", "a", "c"],
    orderable: ["a", "b", "c"],
    moved: "c",
    place: { after: "a" },
    expected: { from: 3, to: 1 },
    result: ["a", "c", "b", "a"],
  },
  {
    name: "a stored entry that isn't a string resolves to nothing",
    stored: ["a", 3, "b"],
    orderable: ["a", "b"],
    moved: "b",
    place: "up",
    expected: { nothing: "not-strings" },
  },
  {
    name: "a path that holds no array resolves to nothing",
    stored: { a: 1 },
    orderable: ["a", "b"],
    moved: "b",
    place: "up",
    expected: { nothing: "no-array" },
  },
  {
    name: "nothing stored at the path resolves to nothing",
    stored: undefined,
    orderable: ["a", "b"],
    moved: "b",
    place: "up",
    expected: { nothing: "no-array" },
  },
  {
    name: "a move the stored order already has (the page showed an older one) resolves to nothing",
    stored: ["a", "b"],
    orderable: ["b", "a"],
    moved: "b",
    place: "down",
    expected: { nothing: "in-place" },
  },
];

describe("resolveValueMove", () => {
  test.each(rows.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    const move = resolveValueMove(row.stored, row.orderable, row.moved, row.place);
    expect(move).toEqual(row.expected);
    if (row.result) expect(after(row.stored as unknown[], move)).toEqual(row.result);
  });
});

// ---------- Invariants, over random stored arrays and presses ----------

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

const POOL = ["a", "b", "c", "d", "e", "f", "g", "h"];

function shuffle<T>(next: () => number, values: readonly T[]): T[] {
  const copy = [...values];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(next() * (index + 1));
    [copy[index], copy[other]] = [copy[other] as T, copy[index] as T];
  }
  return copy;
}

function press(next: () => number) {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)] as T;
  // Mostly unique, sometimes a duplicate (a store without uniqueItems).
  const stored = shuffle(next, POOL).slice(0, Math.floor(next() * POOL.length) + 1);
  if (next() < 0.2) stored.splice(Math.floor(next() * stored.length), 0, pick(stored));
  // The page: some stored values, maybe one that isn't stored, in stored order or (a stale page) not.
  const shown = [...new Set(stored.filter(() => next() < 0.7))];
  if (next() < 0.2) shown.push(pick(POOL));
  const orderable = [...new Set(next() < 0.3 ? shuffle(next, shown) : shown)];
  const moved = orderable.length > 0 ? pick(orderable) : pick(POOL);
  const others = orderable.filter((value) => value !== moved);
  const place: ValuePlace =
    next() < 0.5 || others.length === 0
      ? pick(["up", "down"] as const)
      : next() < 0.5
        ? { after: pick(others) }
        : { before: pick(others) };
  return { stored, orderable, moved, place };
}

describe("invariants over random presses", () => {
  test.each(Array.from({ length: 30 }, (_, index) => index + 1))(
    "seed %i: 200 presses keep every invariant",
    (seed) => {
      const next = random(seed);
      for (let index = 0; index < 200; index += 1) {
        const { stored, orderable, moved, place } = press(next);
        const move = resolveValueMove(stored, orderable, moved, place);
        const context = { seed, index, stored, orderable, moved, place, move };
        if ("nothing" in move) {
          if (move.nothing === "moved-gone") expect(stored.includes(moved), JSON.stringify(context)).toBe(false);
          continue;
        }
        const result = after(stored, move) as string[];
        // No stored value lost or added.
        expect([...result].sort(), JSON.stringify(context)).toEqual([...stored].sort());
        // Every value but the moved one keeps its relative order: hidden values never move.
        const rest = (array: readonly string[], at: number) => array.filter((_, position) => position !== at);
        expect(rest(result, move.to), JSON.stringify(context)).toEqual(rest(stored, move.from));
        // The moved value is the one at `from`, and it lands right next to the neighbour, on the side the press named.
        expect(stored[move.from]).toBe(moved);
        expect(result[move.to]).toBe(moved);
        expect(move.to).not.toBe(move.from);
        const at = orderable.indexOf(moved);
        const neighbour =
          place === "up"
            ? orderable[at - 1]
            : place === "down"
              ? orderable[at + 1]
              : "after" in place
                ? place.after
                : place.before;
        const side = place === "down" || (typeof place === "object" && "after" in place) ? -1 : 1;
        // The neighbour's first match, as the paths resolve a `_key`.
        expect(rest(result, move.to).indexOf(neighbour as string), JSON.stringify(context)).toBe(
          side === -1 ? move.to - 1 : move.to,
        );
        expect(result[move.to + side], JSON.stringify(context)).toBe(neighbour);
      }
    },
  );
});
