// The readiness core (#84): one named row per cell of the board's lifecycle table (events down, states across), the
// bound on requests in flight, then a property test of random event sequences against the invariants at the top of
// readiness-core.ts. Pure: no DOM, no timers. The field markers' rows (#102) follow their own policy table.
import { describe, expect, test } from "vitest";
import {
  confirmPlan,
  inFlight,
  initialReadiness,
  MAX_IN_FLIGHT,
  stepReadiness,
  type DocReadiness,
  type Issue,
  type Mark,
  type Phase,
  type ReadinessEffect,
  type ReadinessEvent,
  type ReadinessState,
  rowView,
  within,
} from "./readiness-core.ts";

const A = "pages/atlas";
const ISSUES: Issue[] = [
  { path: ["cover", "desktop"], message: "Add a desktop image" },
  { path: ["cover", "phone"], message: "Add a phone image" },
];

const doc = (phase: Phase, extra: Partial<DocReadiness> = {}): DocReadiness => ({
  phase,
  request: phase === "checking" || phase === "stale" ? "running" : "idle",
  ticket: 1,
  issues: phase === "notReady" || phase === "stale" ? ISSUES : [],
  ...extra,
});
/** The sheet is open and the document is in `phase`. */
const open = (phase: Phase, extra: Partial<DocReadiness> = {}): ReadinessState => ({
  sheet: true,
  editing: true,
  docs: { [A]: doc(phase, extra) },
  marks: {},
  queue: [],
  floor: 0,
});
const none = (): ReadinessState => initialReadiness();

const ask = (ticket: number, key = A): ReadinessEffect => ({ type: "ask", key, ticket });
const abort = (ticket: number, key = A): ReadinessEffect => ({ type: "abort", key, ticket });
const focus = (path: string): ReadinessEffect => ({ type: "focus", key: A, path });
const announceNotReady = (count = 2): ReadinessEffect => ({ type: "announce", key: A, kind: "notReady", count });
const announceFailed: ReadinessEffect = { type: "announce", key: A, kind: "failed" };

interface Expected {
  /** The document's phase afterwards; `gone` is no entry at all. */
  phase?: Phase | "gone";
  request?: DocReadiness["request"];
  ticket?: number;
  effects?: ReadinessEffect[];
  sheet?: boolean;
  editing?: boolean;
}

interface Row {
  name: string;
  state: ReadinessState | (() => ReadinessState);
  event: ReadinessEvent;
  expected: Expected;
}

function check({ state: given, event, expected }: Row): void {
  const state = typeof given === "function" ? given() : given;
  const step = stepReadiness(state, event);
  expect(step.effects).toEqual(expected.effects ?? []);
  expect(step.state.sheet).toBe(expected.sheet ?? state.sheet);
  // Done and destroy end editing in every row; Edit starts it.
  const ended = event.type === "done" || event.type === "destroy";
  expect(step.state.editing).toBe(expected.editing ?? (ended ? false : event.type === "edit" ? true : state.editing));
  const after = step.state.docs[A];
  if (expected.phase === "gone") {
    expect(after).toBeUndefined();
    return;
  }
  expect(after).toBeDefined();
  if (!after) return;
  if (expected.phase) expect(after.phase).toBe(expected.phase);
  if (expected.request) expect(after.request).toBe(expected.request);
  if (expected.ticket !== undefined) expect(after.ticket).toBe(expected.ticket);
}

/** A write of this session landed: a field save, or a list's move, add or remove. */
const SAVED: ReadinessEvent = { type: "save", key: A };
const answeredNotReady = (ticket = 1): ReadinessEvent => ({
  type: "answered",
  key: A,
  ticket,
  result: { ready: false, issues: ISSUES },
});
const answeredReady = (ticket = 1): ReadinessEvent => ({ type: "answered", key: A, ticket, result: { ready: true } });
const answeredFailed = (ticket = 1): ReadinessEvent => ({ type: "answered", key: A, ticket, result: null });

/** One row per cell of the board's table. A cell the board marks "Can't exist" has no row. */
const TABLE: Row[] = [
  // ---- Edit (enter edit mode): nothing is asked on entering. ----
  {
    name: "Edit × none: a fresh core has no document and asks nothing",
    state: none(),
    event: { type: "sheetClosed" },
    expected: { phase: "gone" },
  },

  {
    name: "Edit × after Done: editing again, nothing asked",
    state: { ...none(), editing: false },
    event: { type: "edit" },
    expected: { phase: "gone", editing: true },
  },

  // ---- Go to field: focus and scroll, never open; only while editing (review round 2) ----
  {
    name: "Go to field × editing, sheet closed (it closed first): focuses the field, no state",
    state: none(),
    event: { type: "goTo", key: A, path: "cover.phone", marks: [] },
    expected: { phase: "gone", effects: [focus("cover.phone")] },
  },
  {
    name: "Go to field × not editing, sheet closed: ignored, no focus",
    state: { ...none(), editing: false },
    event: { type: "goTo", key: A, path: "cover.phone", marks: [] },
    expected: { phase: "gone" },
  },
  {
    name: "Go to field × not editing, sheet open on a not ready row (a review after Done): ignored, the row stays",
    state: { ...open("notReady"), editing: false },
    event: { type: "goTo", key: A, path: "cover.phone", marks: [] },
    expected: { phase: "notReady", ticket: 1 },
  },

  // ---- Done ----
  { name: "Done × none: stays none", state: none(), event: { type: "done" }, expected: { phase: "gone" } },
  {
    name: "Done × checking: aborted, answer dropped by its ticket, none",
    state: open("checking"),
    event: { type: "done" },
    expected: { phase: "gone", sheet: false, effects: [abort(1)] },
  },
  {
    name: "Done × ready: none",
    state: open("ready"),
    event: { type: "done" },
    expected: { phase: "gone", sheet: false },
  },
  {
    name: "Done × not ready: the sheet's row goes with the sheet, none",
    state: open("notReady"),
    event: { type: "done" },
    expected: { phase: "gone", sheet: false },
  },
  {
    name: "Done × check failed: none",
    state: open("failed"),
    event: { type: "done" },
    expected: { phase: "gone", sheet: false },
  },
  {
    name: "Done × stale: aborted, none",
    state: open("stale"),
    event: { type: "done" },
    expected: { phase: "gone", sheet: false, effects: [abort(1)] },
  },

  // ---- destroy() ----
  { name: "destroy × none: stays none", state: none(), event: { type: "destroy" }, expected: { phase: "gone" } },
  {
    name: "destroy × checking: aborted, none, no announcement",
    state: open("checking"),
    event: { type: "destroy" },
    expected: { phase: "gone", sheet: false, effects: [abort(1)] },
  },
  {
    name: "destroy × ready: none",
    state: open("ready"),
    event: { type: "destroy" },
    expected: { phase: "gone", sheet: false },
  },
  {
    name: "destroy × not ready: none",
    state: open("notReady"),
    event: { type: "destroy" },
    expected: { phase: "gone", sheet: false },
  },
  {
    name: "destroy × check failed: none",
    state: open("failed"),
    event: { type: "destroy" },
    expected: { phase: "gone", sheet: false },
  },
  {
    name: "destroy × stale: aborted, none",
    state: open("stale"),
    event: { type: "destroy" },
    expected: { phase: "gone", sheet: false, effects: [abort(1)] },
  },

  // ---- Discard (success, incl. never-published) ----
  {
    name: "Discard × none: stays none",
    state: none(),
    event: { type: "discard", key: A },
    expected: { phase: "gone" },
  },
  {
    name: "Discard × checking: the Discard sheet replaced the Publish sheet, which aborted the request, none",
    state: open("checking"),
    event: { type: "sheetClosed" },
    expected: { phase: "gone", sheet: false, effects: [abort(1)] },
  },
  {
    name: "Discard × stale: the Discard sheet aborted the request, none",
    state: open("stale"),
    event: { type: "sheetClosed" },
    expected: { phase: "gone", sheet: false, effects: [abort(1)] },
  },

  // ---- Restore ----
  {
    name: "Restore × none: stays none",
    state: none(),
    event: { type: "restore", key: A },
    expected: { phase: "gone" },
  },
  {
    name: "Restore × checking: can't be open, the revisions drawer closed the sheet first, none",
    state: open("checking"),
    event: { type: "sheetClosed" },
    expected: { phase: "gone", sheet: false, effects: [abort(1)] },
  },
  {
    name: "Restore × ready: the sheet was closed first, none",
    state: open("ready"),
    event: { type: "sheetClosed" },
    expected: { phase: "gone", sheet: false },
  },
  {
    name: "Restore × check failed: the sheet was closed first, none",
    state: open("failed"),
    event: { type: "sheetClosed" },
    expected: { phase: "gone", sheet: false },
  },
  {
    name: "Restore × stale: the sheet was closed first, none",
    state: open("stale"),
    event: { type: "sheetClosed" },
    expected: { phase: "gone", sheet: false, effects: [abort(1)] },
  },

  // ---- Discard or Restore of a listed document while the Publish sheet stays open (a host `api.discard` or
  // `api.restoreRevision`; review round 5): the draft was replaced, so the row asks again, as on a catch-up. It never
  // stays at none, which Confirm would send unchecked. ----
  ...(["discard", "restore"] as const).flatMap((type): Row[] => {
    const name = type === "discard" ? "Discard" : "Restore";
    return [
      {
        name: `${name} (Publish sheet open, row listed) × checking: aborted, asked again on the new draft, checking`,
        state: open("checking"),
        event: { type, key: A },
        expected: { phase: "checking", request: "running", ticket: 2, effects: [abort(1), ask(2)] },
      },
      {
        name: `${name} (Publish sheet open, row listed) × ready: stale, asked again`,
        state: open("ready"),
        event: { type, key: A },
        expected: { phase: "stale", request: "running", ticket: 2, effects: [ask(2)] },
      },
      {
        name: `${name} (Publish sheet open, row listed) × not ready: stale, asked again`,
        state: open("notReady"),
        event: { type, key: A },
        expected: { phase: "stale", request: "running", ticket: 2, effects: [ask(2)] },
      },
      {
        name: `${name} (Publish sheet open, row listed) × check failed: asked again, checking`,
        state: open("failed"),
        event: { type, key: A },
        expected: { phase: "checking", request: "running", ticket: 2, effects: [ask(2)] },
      },
      {
        name: `${name} (Publish sheet open, row listed) × stale: superseded, asked again, stale`,
        state: open("stale"),
        event: { type, key: A },
        expected: { phase: "stale", request: "running", ticket: 2, effects: [abort(1), ask(2)] },
      },
    ];
  }),

  // ---- Publish (Confirm) and Publish at: the plan Confirm acts on; a 422 lands as `refused` ----
  ...(["Publish", "Publish at"] as const).flatMap((action): Row[] => [
    {
      name: `${action} × checking: Confirm waits for the answer, then acts on it`,
      state: open("checking"),
      event: { type: "timedOut", key: A, ticket: 1 },
      expected: { phase: "failed", effects: [abort(1), announceFailed] },
    },
    {
      name: `${action} × not ready: the server's 422 rule publish draws the same row, no second request`,
      state: open("failed"),
      event: { type: "refused", key: A, issues: ISSUES },
      expected: { phase: "notReady", request: "idle", ticket: 2, effects: [announceNotReady()] },
    },
    {
      name: `${action} × ready: a 422 after a draft change makes it not ready`,
      state: open("ready"),
      event: { type: "refused", key: A, issues: ISSUES },
      expected: { phase: "notReady", request: "idle", ticket: 2, effects: [announceNotReady()] },
    },
    {
      name: `${action} × stale: a 422 ends the wait and shows its issues`,
      state: open("stale"),
      event: { type: "refused", key: A, issues: [ISSUES[0] as Issue] },
      expected: { phase: "notReady", request: "idle", ticket: 2, effects: [abort(1), announceNotReady(1)] },
    },
  ]),

  // ---- A write lands (a field save, or a list's move, add or remove) ----
  { name: "Write lands × none: stays none", state: none(), event: SAVED, expected: { phase: "gone" } },
  {
    name: "Write lands × checking: superseded, new ticket, asked again, checking",
    state: open("checking"),
    event: SAVED,
    expected: { phase: "checking", request: "running", ticket: 2, effects: [abort(1), ask(2)] },
  },
  {
    name: "Write lands × ready (sheet open): stale, asked again",
    state: open("ready"),
    event: SAVED,
    expected: { phase: "stale", request: "running", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "Write lands × not ready (sheet open): stale, asked again",
    state: open("notReady"),
    event: SAVED,
    expected: { phase: "stale", request: "running", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "Write lands × check failed: asked again (acts as Retry), checking",
    state: open("failed"),
    event: SAVED,
    expected: { phase: "checking", request: "running", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "Write lands × stale: superseded, asked again, stale with a new ticket",
    state: open("stale"),
    event: SAVED,
    expected: { phase: "stale", request: "running", ticket: 2, effects: [abort(1), ask(2)] },
  },

  // ---- Catch-up (conflict catch-up, Take theirs) ----
  {
    name: "Catch-up × none: stays none",
    state: none(),
    event: { type: "catchUp", key: A },
    expected: { phase: "gone" },
  },
  {
    name: "Catch-up × checking: aborted, asked again on the new version, checking",
    state: open("checking"),
    event: { type: "catchUp", key: A },
    expected: { phase: "checking", ticket: 2, effects: [abort(1), ask(2)] },
  },
  {
    name: "Catch-up × ready: stale, asked again",
    state: open("ready"),
    event: { type: "catchUp", key: A },
    expected: { phase: "stale", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "Catch-up × not ready (sheet open): stale, asked again",
    state: open("notReady"),
    event: { type: "catchUp", key: A },
    expected: { phase: "stale", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "Catch-up × check failed: asked again, checking",
    state: open("failed"),
    event: { type: "catchUp", key: A },
    expected: { phase: "checking", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "Catch-up × stale: asked again, stale",
    state: open("stale"),
    event: { type: "catchUp", key: A },
    expected: { phase: "stale", ticket: 2, effects: [abort(1), ask(2)] },
  },

  // ---- Refresh (api.refresh): moved is the version-moving kind ----
  ...(["checking", "ready", "notReady", "failed", "stale"] as const).map((phase): Row => ({
    name: `Refresh × ${phase}: version unchanged, nothing`,
    state: open(phase),
    event: { type: "refresh", key: A, moved: false },
    expected: { phase, ticket: 1 },
  })),
  {
    name: "Refresh × none: stays none",
    state: none(),
    event: { type: "refresh", key: A, moved: true },
    expected: { phase: "gone" },
  },
  {
    name: "Refresh × checking, moved: as Catch-up",
    state: open("checking"),
    event: { type: "refresh", key: A, moved: true },
    expected: { phase: "checking", ticket: 2, effects: [abort(1), ask(2)] },
  },
  {
    name: "Refresh × ready, moved: as Catch-up",
    state: open("ready"),
    event: { type: "refresh", key: A, moved: true },
    expected: { phase: "stale", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "Refresh × not ready, moved: as Catch-up, stale",
    state: open("notReady"),
    event: { type: "refresh", key: A, moved: true },
    expected: { phase: "stale", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "Refresh × check failed, moved: as Catch-up",
    state: open("failed"),
    event: { type: "refresh", key: A, moved: true },
    expected: { phase: "checking", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "Refresh × stale, moved: as Catch-up",
    state: open("stale"),
    event: { type: "refresh", key: A, moved: true },
    expected: { phase: "stale", ticket: 2, effects: [abort(1), ask(2)] },
  },

  // ---- Access lost ----
  {
    name: "Access lost × none: stays none",
    state: none(),
    event: { type: "accessLost", key: A },
    expected: { phase: "gone" },
  },
  {
    name: "Access lost × checking: publish gone or the row left, request aborted, none",
    state: open("checking"),
    event: { type: "accessLost", key: A },
    expected: { phase: "gone", effects: [abort(1)] },
  },
  {
    name: "Access lost × ready: publish gone, none",
    state: open("ready"),
    event: { type: "accessLost", key: A },
    expected: { phase: "gone" },
  },
  {
    name: "Access lost × not ready: publish lost, the row leaves, none",
    state: open("notReady"),
    event: { type: "accessLost", key: A },
    expected: { phase: "gone" },
  },
  {
    name: "Access lost × check failed: publish lost, none",
    state: open("failed"),
    event: { type: "accessLost", key: A },
    expected: { phase: "gone" },
  },
  {
    name: "Access lost × stale: publish gone, aborted, none",
    state: open("stale"),
    event: { type: "accessLost", key: A },
    expected: { phase: "gone", effects: [abort(1)] },
  },

  // ---- Answer lands, sheet open ----
  {
    name: "Answer lands (sheet open) × none: can't, nothing was asked, ignored",
    state: none(),
    event: answeredReady(),
    expected: { phase: "gone" },
  },
  {
    name: "Answer lands (sheet open) × checking: ready, no announcement",
    state: open("checking"),
    event: answeredReady(),
    expected: { phase: "ready", request: "idle" },
  },
  {
    name: "Answer lands (sheet open) × checking: not ready, one polite announcement",
    state: open("checking"),
    event: answeredNotReady(),
    expected: { phase: "notReady", request: "idle", effects: [announceNotReady()] },
  },
  {
    name: "Answer lands (sheet open) × checking: failed, one announcement",
    state: open("checking"),
    event: answeredFailed(),
    expected: { phase: "failed", request: "idle", effects: [announceFailed] },
  },
  {
    name: "Answer lands (sheet open) × ready: an older ticket's answer is dropped",
    state: open("ready", { ticket: 2 }),
    event: answeredNotReady(1),
    expected: { phase: "ready", ticket: 2 },
  },
  {
    name: "Answer lands (sheet open) × not ready: an older ticket's answer is dropped",
    state: open("notReady", { ticket: 2 }),
    event: answeredReady(1),
    expected: { phase: "notReady", ticket: 2 },
  },
  {
    name: "Answer lands (sheet open) × check failed: an older ticket's answer is dropped",
    state: open("failed", { ticket: 2 }),
    event: answeredReady(1),
    expected: { phase: "failed", ticket: 2 },
  },
  {
    name: "Answer lands (sheet open) × stale: the new answer renders, as checking",
    state: open("stale", { ticket: 2 }),
    event: answeredReady(2),
    expected: { phase: "ready", request: "idle", ticket: 2 },
  },
  {
    name: "Answer lands (sheet open) × stale: the superseded ticket's answer is dropped",
    state: open("stale", { ticket: 2 }),
    event: answeredNotReady(1),
    expected: { phase: "stale", request: "running", ticket: 2 },
  },
  {
    name: "Answer lands (sheet open) × checking: the superseded ticket's answer is dropped",
    state: open("checking", { ticket: 2 }),
    event: answeredNotReady(1),
    expected: { phase: "checking", request: "running", ticket: 2 },
  },

  // ---- Answer lands, a popover open (or the sheet closed) ----
  {
    name: "Answer lands (sheet closed) × none: can't, nothing was asked",
    state: none(),
    event: answeredReady(),
    expected: { phase: "gone" },
  },
  {
    name: "Answer lands (sheet closed) × checking: dropped, closing the sheet aborted the request",
    state: () => stepReadiness(open("checking"), { type: "sheetClosed" }).state,
    event: answeredNotReady(),
    expected: { phase: "gone", sheet: false },
  },
  {
    name: "Answer lands (sheet closed) × ready: dropped",
    state: () => stepReadiness(open("ready"), { type: "sheetClosed" }).state,
    event: answeredNotReady(),
    expected: { phase: "gone", sheet: false },
  },
  {
    name: "Answer lands (sheet closed) × check failed: dropped",
    state: () => stepReadiness(open("failed"), { type: "sheetClosed" }).state,
    event: answeredReady(),
    expected: { phase: "gone", sheet: false },
  },
  {
    name: "Answer lands (sheet closed) × stale: dropped",
    state: () => stepReadiness(open("stale"), { type: "sheetClosed" }).state,
    event: answeredReady(),
    expected: { phase: "gone", sheet: false },
  },
];

describe("lifecycle table, one row per cell", () => {
  test.each(TABLE.map((row) => [row.name, row] as const))("%s", (_name, row) => check(row));
});

// Review round 3: a count is drawn only from a list that has issues; a ready row a save made stale is still checking.
// ---------- Field markers (#102): the rows of docs/specs/2026-12-102-field-markers-policy.md that change marks ----------

const mark = (path: string, issue = path, message = `Add ${issue}`): Mark => ({ path, issue, message });
const DESK = mark("cover.desktop");
const PHONE = mark("cover.phone");
const B = "pages/harbor";
/** Editing, the sheet closed, with marks on A, and on another document that no event for A may touch. */
const marked = (...marks: Mark[]): ReadinessState => ({ ...none(), marks: { [A]: marks, [B]: [DESK] } });
const redraw = (key = A): ReadinessEffect => ({ type: "redraw", key });

interface MarkRow {
  name: string;
  state?: ReadinessState;
  event: ReadinessEvent;
  /** A's marks afterwards. One redraw when they changed, none when they stayed. */
  marks: Mark[];
}

const TEAM = [
  mark("team[_key=a].photo"),
  mark("team[_key=a].name", "team", "Add at least 3 people"),
  mark("team[_key=b].name", "team", "Add at least 3 people"),
  mark("team.0.photo"),
];

const MARKS: MarkRow[] = [
  {
    name: "Save lands × on a marked field: that field's marks go, the other's stay",
    event: { type: "saved", key: A, paths: ["cover.desktop"] },
    marks: [PHONE],
  },
  {
    name: "Save lands × on one of two fields one issue reached: only that field is cleared",
    state: marked(mark("cover.desktop", "cover"), mark("cover.phone", "cover")),
    event: { type: "saved", key: A, paths: ["cover.desktop"] },
    marks: [mark("cover.phone", "cover")],
  },
  {
    name: "Save lands × on a field under a marked one: the marked one is cleared",
    state: marked(mark("cover")),
    event: { type: "saved", key: A, paths: ["cover.desktop.alt"] },
    marks: [],
  },
  {
    name: "Save lands × on a field that only shares the start of its name: nothing goes",
    event: { type: "saved", key: A, paths: ["cov", "cover.desk"] },
    marks: [DESK, PHONE],
  },
  {
    name: "Panel write lands × above the marked fields: every mark under it goes",
    event: { type: "saved", key: A, paths: ["title", "cover"] },
    marks: [],
  },
  {
    name: "Panel write lands × in a keyed item: another item's mark stays",
    state: marked(mark("team[_key=a].photo"), mark("team[_key=b].photo")),
    event: { type: "saved", key: A, paths: ["team.1.photo", "team[_key=b].photo"] },
    marks: [mark("team[_key=a].photo")],
  },
  {
    name: "List written × issues on the list, on an item by position, inside a keyed item: only the last stays",
    state: marked(...TEAM),
    event: { type: "listWritten", key: A, path: "team" },
    marks: [TEAM[0] as Mark],
  },
  {
    name: "List written × an issue above the list: cleared",
    state: marked(mark("about.team[_key=a].name", "about")),
    event: { type: "listWritten", key: A, path: "about.team" },
    marks: [],
  },
  {
    name: "List written × an issue that names the item by position, drawn on a keyed field: cleared",
    state: marked(mark("team[_key=a].photo", "team.0.photo")),
    event: { type: "listWritten", key: A, path: "team" },
    marks: [],
  },
  {
    name: "List written × another list, or a field beside it: nothing goes",
    state: marked(...TEAM, DESK),
    event: { type: "listWritten", key: A, path: "teams" },
    marks: [...TEAM, DESK],
  },
  { name: "Another editor's document taken: all go", event: { type: "took", key: A }, marks: [] },
  { name: "Discard lands: all go", event: { type: "discard", key: A }, marks: [] },
  { name: "Restore lands: all go", event: { type: "restore", key: A }, marks: [] },
  { name: "Discard of a never-published document: all go", event: { type: "gone", key: A }, marks: [] },
  { name: "Publish or Publish at lands: all go", event: { type: "published", key: A }, marks: [] },
  { name: "Edit access lost: all go", event: { type: "editLost", key: A }, marks: [] },
  {
    name: "Refresh × another editor's version: all go",
    event: { type: "refreshed", key: A, foreign: true },
    marks: [],
  },
  {
    name: "Refresh × nothing foreign: stay",
    event: { type: "refreshed", key: A, foreign: false },
    marks: [DESK, PHONE],
  },
  {
    name: "Check answers ready: all go",
    state: { ...open("checking"), marks: { [A]: [DESK, PHONE] } },
    event: answeredReady(),
    marks: [],
  },
  {
    name: "Check answers ready × an older ticket: dropped, the marks stay",
    state: { ...open("checking", { ticket: 2 }), marks: { [A]: [DESK, PHONE] } },
    event: answeredReady(1),
    marks: [DESK, PHONE],
  },
  {
    name: "Second Go to field: the marks are replaced",
    event: { type: "goTo", key: A, path: "title", marks: [mark("title")] },
    marks: [mark("title")],
  },
];

describe("field markers, one row per cell that changes them", () => {
  test.each(MARKS)("$name", ({ state = marked(DESK, PHONE), event, marks }) => {
    const step = stepReadiness(state, event);
    expect(step.state.marks[A] ?? []).toEqual(marks);
    // Another document's marks are its own.
    expect(step.state.marks[B]).toEqual(state.marks[B]);
    const changed = JSON.stringify(marks) !== JSON.stringify(state.marks[A] ?? []);
    expect(step.effects.filter((effect) => effect.type === "redraw")).toEqual(changed ? [redraw()] : []);
  });

  test.each([{ type: "done" }, { type: "destroy" }] as const)("$type: every document's marks go", (event) => {
    const step = stepReadiness(marked(DESK), event);
    expect(step.state.marks).toEqual({});
    expect(step.effects).toEqual([redraw(A), redraw(B)]);
  });

  test("Go to field sets the marks, and draws before it focuses", () => {
    const step = stepReadiness(none(), { type: "goTo", key: A, path: "cover.phone", marks: [DESK, PHONE] });
    expect(step.state.marks).toEqual({ [A]: [DESK, PHONE] });
    expect(step.effects).toEqual([redraw(), focus("cover.phone")]);
  });

  test("Go to field while not editing marks nothing", () => {
    const state = { ...none(), editing: false };
    const step = stepReadiness(state, { type: "goTo", key: A, path: "cover.phone", marks: [DESK] });
    expect(step).toEqual({ state, effects: [] });
  });

  test("the sheet opening, a row's check ending and the sheet closing never touch them", () => {
    let state = marked(DESK, PHONE);
    const events: ReadinessEvent[] = [
      { type: "sheetOpened", keys: [A] },
      { type: "accessLost", key: A },
      { type: "sheetClosed" },
    ];
    for (const event of events) {
      const step = stepReadiness(state, event);
      expect(step.state.marks).toEqual(state.marks);
      expect(step.effects.some((effect) => effect.type === "redraw")).toBe(false);
      state = step.state;
    }
  });
});

describe("what a sheet row draws", () => {
  test("none: nothing", () => {
    expect(rowView(undefined)).toEqual({ kind: "none" });
    expect(rowView(doc("none"))).toEqual({ kind: "none" });
  });
  test("ready: nothing", () => {
    expect(rowView(doc("ready"))).toEqual({ kind: "none" });
  });
  test("checking: the checking line", () => {
    expect(rowView(doc("checking"))).toEqual({ kind: "checking" });
  });
  test("check failed: the failed line", () => {
    expect(rowView(doc("failed"))).toEqual({ kind: "failed" });
  });
  test("not ready: the issue list", () => {
    expect(rowView(doc("notReady"))).toEqual({ kind: "issues", stale: false, issues: ISSUES });
  });
  test("stale with issues (it was not ready): the old list, muted", () => {
    expect(rowView(doc("stale"))).toEqual({ kind: "issues", stale: true, issues: ISSUES });
  });
  test("stale with no issues (it was ready, then a save landed): the checking line, never 0 things to fix", () => {
    const step = stepReadiness(open("ready"), SAVED);
    expect(step.state.docs[A]?.phase).toBe("stale");
    expect(rowView(step.state.docs[A])).toEqual({ kind: "checking" });
  });
});

describe("Confirm's plan (Publish and Publish at)", () => {
  const plan = (state: ReadinessState) => confirmPlan(state, [A]);
  test("Publish × checking: Confirm waits for the answer", () => {
    expect(plan(open("checking"))).toEqual({ wait: [A], held: [], go: [] });
  });
  test("Publish × stale: waits like checking", () => {
    expect(plan(open("stale"))).toEqual({ wait: [A], held: [], go: [] });
  });
  test("Publish × ready: sends the publish", () => {
    expect(plan(open("ready"))).toEqual({ wait: [], held: [], go: [A] });
  });
  test("Publish × not ready: that row is held back and not sent", () => {
    expect(plan(open("notReady"))).toEqual({ wait: [], held: [A], go: [] });
  });
  test("Publish × check failed: sent anyway, the server is the gate", () => {
    expect(plan(open("failed"))).toEqual({ wait: [], held: [], go: [A] });
  });
  test("Publish at × none: a row never asked goes (nothing to hold it)", () => {
    expect(plan(none())).toEqual({ wait: [], held: [], go: [A] });
  });
  test("Publish × a ready row whose draft a Discard replaced: Confirm waits for the new answer, never sends it unchecked", () => {
    const discarded = stepReadiness(open("ready"), { type: "discard", key: A }).state;
    expect(plan(discarded)).toEqual({ wait: [A], held: [], go: [] });
  });
  test("Publish all with one not ready of three: the others go, the held row is named", () => {
    const state: ReadinessState = {
      sheet: true,
      editing: true,
      docs: { [A]: doc("notReady"), "pages/harbor": doc("ready"), "settings/site": doc("failed") },
      marks: {},
      queue: [],
      floor: 0,
    };
    expect(confirmPlan(state, [A, "pages/harbor", "settings/site"])).toEqual({
      wait: [],
      held: [A],
      go: ["pages/harbor", "settings/site"],
    });
  });
});

describe("opening, retrying, going to a field", () => {
  test("opening the sheet asks once per listed document and nothing else", () => {
    const step = stepReadiness(none(), { type: "sheetOpened", keys: [A, "pages/harbor"] });
    expect(step.effects).toEqual([ask(1), ask(1, "pages/harbor")]);
    expect(step.state.docs[A]?.phase).toBe("checking");
  });

  test("Retry on a failed check asks again, with a new ticket", () => {
    const step = stepReadiness(open("failed"), { type: "retry", key: A });
    expect(step.effects).toEqual([ask(2)]);
    expect(step.state.docs[A]).toMatchObject({ phase: "checking", ticket: 2 });
  });

  test("Retry on a document that did not fail does nothing", () => {
    expect(stepReadiness(open("ready"), { type: "retry", key: A }).effects).toEqual([]);
  });

  test("a timeout of the newest ticket is a failed check, aborted and announced once", () => {
    const step = stepReadiness(open("checking"), { type: "timedOut", key: A, ticket: 1 });
    expect(step.effects).toEqual([abort(1), announceFailed]);
    expect(step.state.docs[A]?.phase).toBe("failed");
  });

  test("a timeout of a superseded ticket changes nothing", () => {
    const state = open("checking", { ticket: 2 });
    expect(stepReadiness(state, { type: "timedOut", key: A, ticket: 1 })).toEqual({ state, effects: [] });
  });

  test("Go to field with nothing to mark focuses the field pressed and changes nothing else: no request, no row state", () => {
    const state = open("notReady");
    const step = stepReadiness(state, { type: "goTo", key: A, path: "cover.phone", marks: [] });
    expect(step).toEqual({ state, effects: [focus("cover.phone")] });
  });

  test("a publish that was refused with no issues changes nothing", () => {
    const state = open("failed");
    expect(stepReadiness(state, { type: "refused", key: A, issues: [] })).toEqual({ state, effects: [] });
  });
});

describe("at most four requests in flight", () => {
  const keys = Array.from({ length: 7 }, (_, index) => `pages/p${index}`);

  test("seven rows: four ask, three wait their turn, in order", () => {
    const step = stepReadiness(none(), { type: "sheetOpened", keys });
    expect(step.effects).toEqual(keys.slice(0, MAX_IN_FLIGHT).map((key) => ask(1, key)));
    expect(inFlight(step.state)).toBe(MAX_IN_FLIGHT);
    expect(step.state.queue).toEqual(keys.slice(MAX_IN_FLIGHT));
    expect(step.state.docs[keys[5] as string]).toMatchObject({ phase: "checking", request: "queued" });
  });

  test("an answer frees a place for the next waiting row", () => {
    const opened = stepReadiness(none(), { type: "sheetOpened", keys }).state;
    const step = stepReadiness(opened, {
      type: "answered",
      key: keys[0] as string,
      ticket: 1,
      result: { ready: true },
    });
    expect(step.effects).toEqual([ask(1, keys[4] as string)]);
    expect(inFlight(step.state)).toBe(MAX_IN_FLIGHT);
  });

  test("a timeout frees a place too", () => {
    const opened = stepReadiness(none(), { type: "sheetOpened", keys }).state;
    const step = stepReadiness(opened, { type: "timedOut", key: keys[1] as string, ticket: 1 });
    expect(step.effects).toEqual([
      abort(1, keys[1] as string),
      { type: "announce", key: keys[1], kind: "failed" },
      ask(1, keys[4] as string),
    ]);
  });

  test("closing the sheet aborts the four running and forgets the three waiting (they never ask)", () => {
    const opened = stepReadiness(none(), { type: "sheetOpened", keys }).state;
    const step = stepReadiness(opened, { type: "sheetClosed" });
    expect(step.effects).toEqual(keys.slice(0, MAX_IN_FLIGHT).map((key) => abort(1, key)));
    expect(step.state).toMatchObject({ sheet: false, docs: {}, queue: [] });
  });

  test("a save on a waiting row stays waiting with a new ticket, and does not jump the queue past the limit", () => {
    const opened = stepReadiness(none(), { type: "sheetOpened", keys }).state;
    const step = stepReadiness(opened, { type: "save", key: keys[4] as string });
    expect(step.effects).toEqual([]);
    expect(step.state.docs[keys[4] as string]).toMatchObject({ request: "queued", ticket: 2 });
    expect(inFlight(step.state)).toBe(MAX_IN_FLIGHT);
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

const POOL = ["pages/a", "pages/b", "pages/c", "pages/d", "pages/e", "pages/f"];
const PATHS = ["cover.desktop", "cover.phone", "title", "team[_key=ana].photo", "team.1.photo"];

function randomEvent(next: () => number, tickets: Map<string, number>): ReadinessEvent {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const key = pick(POOL);
  // Mostly the newest ticket the shell asked with; sometimes an old or never-issued one, as a late answer carries.
  const ticket = next() < 0.7 ? (tickets.get(key) ?? 1) : Math.floor(next() * 5);
  const kind = pick([
    "open",
    "closed",
    "answer",
    "answer",
    "answer",
    "timeout",
    "retry",
    "refused",
    "save",
    "save",
    "catch",
    "refresh",
    "goTo",
    "goTo",
    "goTo",
    "goTo",
    "saved",
    "saved",
    "listWritten",
    "published",
    "took",
    "editLost",
    "gone",
    "refreshed",
    "discard",
    "restore",
    "access",
    "done",
    "destroy",
    "edit",
  ] as const);
  switch (kind) {
    case "open":
      return { type: "sheetOpened", keys: POOL.filter(() => next() < 0.8) };
    case "closed":
      return { type: "sheetClosed" };
    case "answer": {
      const roll = next();
      const result =
        roll < 0.3 ? null : roll < 0.6 ? { ready: true as const } : { ready: false as const, issues: ISSUES };
      return { type: "answered", key, ticket, result };
    }
    case "timeout":
      return { type: "timedOut", key, ticket };
    case "retry":
      return { type: "retry", key };
    case "refused":
      return { type: "refused", key, issues: next() < 0.8 ? ISSUES : [] };
    case "save":
      return { type: "save", key };
    case "catch":
      return { type: "catchUp", key };
    case "refresh":
      return { type: "refresh", key, moved: next() < 0.5 };
    case "goTo":
      return {
        type: "goTo",
        key,
        path: pick(PATHS),
        marks: PATHS.filter(() => next() < 0.6).map((path) => mark(path, next() < 0.3 ? "team" : path)),
      };
    case "saved":
      return { type: "saved", key, paths: [pick([...PATHS, "cover", "team"])] };
    case "listWritten":
      return { type: "listWritten", key, path: "team" };
    case "published":
    case "took":
    case "editLost":
    case "gone":
      return { type: kind, key };
    case "refreshed":
      return { type: "refreshed", key, foreign: next() < 0.5 };
    case "discard":
      return { type: "discard", key };
    case "restore":
      return { type: "restore", key };
    case "access":
      return { type: "accessLost", key };
    case "done":
      return { type: "done" };
    case "destroy":
      return { type: "destroy" };
    case "edit":
      return { type: "edit" };
  }
}

describe("invariants over random event sequences", () => {
  test.each(Array.from({ length: 60 }, (_, index) => index + 1))("seed %i: 400 events keep every invariant", (seed) => {
    const next = random(seed);
    let state = initialReadiness();
    /** The shell's view: the requests it has started and not been told to stop, per key, by ticket. */
    const outstanding = new Map<string, number>();
    const newest = new Map<string, number>();
    const highest = new Map<string, number>();
    /** The shell's view of edit mode: the chrome mounts editing, Done and destroy end it, Edit starts it again. */
    let editing = true;
    for (let n = 0; n < 400; n++) {
      const event = randomEvent(next, newest);
      const before = state;
      const step = stepReadiness(state, event);
      state = step.state;
      const why = `seed ${seed}, event ${n}: ${JSON.stringify(event)}`;
      if (event.type === "done" || event.type === "destroy") editing = false;
      else if (event.type === "edit") editing = true;

      for (const effect of step.effects) {
        if (effect.type === "ask") {
          // ONE REQUEST: an ask is preceded by the abort of the one it supersedes, never doubled.
          expect(outstanding.has(effect.key), `${why}: ask while one is outstanding`).toBe(false);
          // OWNERSHIP: only an open sheet asks, and only ever for the document's newest ticket.
          expect(state.sheet, `${why}: ask with the sheet closed`).toBe(true);
          expect(effect.ticket, why).toBe(state.docs[effect.key]?.ticket);
          outstanding.set(effect.key, effect.ticket);
          newest.set(effect.key, effect.ticket);
        } else if (effect.type === "abort") {
          expect(outstanding.get(effect.key), `${why}: abort of a request not outstanding`).toBe(effect.ticket);
          outstanding.delete(effect.key);
        } else if (effect.type === "announce") {
          // ANNOUNCE: only the landing of the newest ticket, which an event of that kind just delivered.
          expect(["answered", "timedOut", "refused"], why).toContain(event.type);
        }
      }
      // An answer of the newest ticket that the core accepted is the end of that request.
      if (
        event.type === "answered" &&
        outstanding.get(event.key) === event.ticket &&
        before.docs[event.key]?.request === "running" &&
        state.docs[event.key]?.request !== "running"
      ) {
        outstanding.delete(event.key);
      }

      // TICKETS only increase.
      for (const [key, docState] of Object.entries(state.docs)) {
        expect(docState.ticket, `${why}: ticket of ${key} went down`).toBeGreaterThanOrEqual(highest.get(key) ?? 0);
        highest.set(key, docState.ticket);
      }

      // ONE REQUEST: what the shell holds is what the core says is running, and never more than four.
      const running = Object.entries(state.docs).filter(([, d]) => d.request === "running");
      expect(inFlight(state), why).toBe(running.length);
      expect(running.length, why).toBeLessThanOrEqual(MAX_IN_FLIGHT);
      expect([...outstanding.keys()].sort(), why).toEqual(running.map(([key]) => key).sort());
      for (const [key, d] of running) expect(outstanding.get(key), why).toBe(d.ticket);
      expect(state.queue.sort(), why).toEqual(
        Object.entries(state.docs)
          .filter(([, d]) => d.request === "queued")
          .map(([key]) => key)
          .sort(),
      );

      for (const [key, d] of Object.entries(state.docs)) {
        // OWNERSHIP: a request exists only with the sheet open, in checking or stale.
        if (d.request !== "idle") {
          expect(state.sheet, `${why}: ${key} has a request with the sheet closed`).toBe(true);
          expect(["checking", "stale"], why).toContain(d.phase);
        }
        // ROW VIEW: a row never draws a count of zero things to fix.
        const view = rowView(d);
        if (view.kind === "issues")
          expect(view.issues.length, `${why}: ${key} draws 0 things to fix`).toBeGreaterThan(0);
        // Issues are only held in not ready and stale.
        if (d.phase !== "notReady" && d.phase !== "stale") expect(d.issues, why).toEqual([]);
        // KEPT: only while it has something.
        expect(d.request !== "idle" || d.phase !== "none", `${why}: empty ${key} kept`).toBe(true);
      }
      // SHEET CLOSED: no document is left, nothing asked.
      if (!state.sheet) {
        expect(state.docs, why).toEqual({});
        expect(state.queue, why).toEqual([]);
      }
      // OWNERSHIP (review round 5): an event that replaces the draft leaves a row the open sheet lists asking again,
      // never at none, so Confirm can't send it unchecked.
      const replaces =
        event.type === "save" ||
        event.type === "catchUp" ||
        event.type === "discard" ||
        event.type === "restore" ||
        (event.type === "refresh" && event.moved);
      if (replaces && state.sheet && before.docs[event.key] !== undefined) {
        expect(["checking", "stale"], `${why}: a listed row was not asked again`).toContain(
          state.docs[event.key]?.phase,
        );
      }

      // EDITING: the core follows edit mode, and Go to field focuses only while editing (review round 2).
      expect(state.editing, why).toBe(editing);
      const focused = step.effects.filter((effect) => effect.type === "focus");
      if (!editing || event.type !== "goTo") expect(focused, why).toEqual([]);
      // Go to field changes no state but the document's marks.
      if (event.type === "goTo") {
        expect({ ...state, marks: before.marks }, why).toEqual(before);
        if (editing) expect(state.marks[event.key] ?? [], why).toEqual(event.marks);
      }

      // MARKS (#102): only while editing, only Go to field adds one, and a document without any has no entry.
      if (!editing) expect(state.marks, why).toEqual({});
      for (const [key, marks] of Object.entries(state.marks)) {
        expect(marks.length, `${why}: empty marks kept for ${key}`).toBeGreaterThan(0);
        if (event.type !== "goTo" || event.key !== key)
          expect(before.marks[key], `${why}: marks added to ${key}`).toEqual(expect.arrayContaining(marks));
      }
      // A landed write leaves no mark that overlaps it.
      if (event.type === "saved")
        for (const { path } of state.marks[event.key] ?? [])
          for (const written of event.paths)
            expect(within(path, written) || within(written, path), `${why}: ${path} survived ${written}`).toBe(false);
      const clears =
        ["published", "took", "editLost", "gone", "discard", "restore"].includes(event.type) ||
        (event.type === "refreshed" && event.foreign);
      if (clears && "key" in event) expect(state.marks[event.key], why).toBeUndefined();
      // One redraw per document whose marks changed, or that Go to field marked again; before any focus.
      const redrawn = step.effects.flatMap((effect) => (effect.type === "redraw" ? [effect.key] : []));
      const changed = POOL.filter((key) => JSON.stringify(before.marks[key]) !== JSON.stringify(state.marks[key]));
      expect(new Set(redrawn).size, why).toBe(redrawn.length);
      expect(redrawn, why).toEqual(expect.arrayContaining(changed));
      for (const key of redrawn) if (!changed.includes(key)) expect(event.type, why).toBe("goTo");
      if (focused.length > 0) expect(step.effects.at(-1), why).toEqual(focused[0]);
    }
  });
});
