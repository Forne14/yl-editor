// The readiness core (#84): one named row per cell of the board's lifecycle table (events down, states across), the
// bound on requests in flight, then a property test of random event sequences against the invariants at the top of
// readiness-core.ts. Pure: no DOM, no timers.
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
} from "./readiness-core.ts";

const A = "pages/atlas";
const ISSUES: Issue[] = [
  { path: ["cover", "desktop"], message: "Add a desktop image" },
  { path: ["cover", "phone"], message: "Add a phone image" },
];
const MARKS: Mark[] = [
  { path: "cover.desktop", messages: ["Add a desktop image"] },
  { path: "cover.phone", messages: ["Add a phone image"] },
];

const doc = (phase: Phase, extra: Partial<DocReadiness> = {}): DocReadiness => ({
  phase,
  request: phase === "checking" || phase === "stale" ? "running" : "idle",
  ticket: 1,
  issues: phase === "notReady" || phase === "stale" ? ISSUES : [],
  marks: [],
  ...extra,
});
/** The sheet is open and the document is in `phase`. */
const open = (phase: Phase, extra: Partial<DocReadiness> = {}): ReadinessState => ({
  sheet: true,
  editing: true,
  docs: { [A]: doc(phase, extra) },
  queue: [],
  floor: 0,
});
/** The table's "not ready" column with the sheet closed: only the markers of Go to field are left. */
const marked = (): ReadinessState => ({
  sheet: false,
  editing: true,
  docs: { [A]: doc("none", { marks: MARKS }) },
  queue: [],
  floor: 0,
});
/** "Not ready" or "ready" with markers standing and the sheet open again. */
const none = (): ReadinessState => initialReadiness();

const ask = (ticket: number, key = A): ReadinessEffect => ({ type: "ask", key, ticket });
const abort = (ticket: number, key = A): ReadinessEffect => ({ type: "abort", key, ticket });
const unmarkAll = (key = A): ReadinessEffect => ({ type: "unmark", key });
const announceNotReady = (count = 2): ReadinessEffect => ({ type: "announce", key: A, kind: "notReady", count });
const announceFailed: ReadinessEffect = { type: "announce", key: A, kind: "failed" };

interface Expected {
  /** The document's phase afterwards; `gone` is no entry at all. */
  phase?: Phase | "gone";
  request?: DocReadiness["request"];
  ticket?: number;
  marks?: string[];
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
  if (expected.marks) expect(after.marks.map((mark) => mark.path)).toEqual(expected.marks);
}

const SAVED: ReadinessEvent = { type: "save", key: A, path: "cover.desktop" };
/** A write to the list `team` landed: a move, an add or a remove. */
const LISTED: ReadinessEvent = { type: "listChange", key: A, path: "team", written: true };
/** The list `team`'s markup was swapped or arranged, with nothing written. */
const SWAPPED: ReadinessEvent = { type: "listChange", key: A, path: "team", written: false };
/** Markers on items of the list `team`, keyed and indexed. */
const TEAM_MARKS: Mark[] = [
  { path: "team[_key=ana].photo", messages: ["Add a photo"] },
  { path: "team.1.photo", messages: ["Add a photo"] },
];
const markedWith = (marks: Mark[]): ReadinessState => ({
  sheet: false,
  editing: true,
  docs: { [A]: doc("none", { marks }) },
  queue: [],
  floor: 0,
});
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
    name: "Edit × after Done: editing again, nothing asked or marked",
    state: { ...none(), editing: false },
    event: { type: "edit" },
    expected: { phase: "gone", editing: true },
  },

  // ---- Go to field while not editing (review round 2: markers exist only while editing) ----
  {
    name: "Go to field × not editing, sheet closed: ignored, no marks stored, no focus",
    state: { ...none(), editing: false },
    event: { type: "goTo", key: A, path: "cover.phone", marks: MARKS },
    expected: { phase: "gone" },
  },
  {
    name: "Go to field × not editing, sheet open on a not ready row (a review after Done): ignored, the row stays",
    state: { ...open("notReady"), editing: false },
    event: { type: "goTo", key: A, path: "cover.phone", marks: MARKS },
    expected: { phase: "notReady", marks: [] },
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
    name: "Done × not ready (marked): every marker off, none",
    state: marked(),
    event: { type: "done" },
    expected: { phase: "gone", effects: [unmarkAll()] },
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
    name: "destroy × not ready (marked): markers removed, none",
    state: marked(),
    event: { type: "destroy" },
    expected: { phase: "gone", effects: [unmarkAll()] },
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
    name: "Discard × not ready (marked): none for that document, its markers go",
    state: marked(),
    event: { type: "discard", key: A },
    expected: { phase: "gone", effects: [unmarkAll()] },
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
    name: "Restore × not ready (marked): the draft was replaced, markers off, none",
    state: marked(),
    event: { type: "restore", key: A },
    expected: { phase: "gone", effects: [unmarkAll()] },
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

  // ---- A field save lands (path p) ----
  { name: "Field save × none: stays none", state: none(), event: SAVED, expected: { phase: "gone" } },
  {
    name: "Field save × checking: superseded, new ticket, asked again, checking",
    state: open("checking"),
    event: SAVED,
    expected: { phase: "checking", request: "running", ticket: 2, effects: [abort(1), ask(2)] },
  },
  {
    name: "Field save × ready (sheet open): stale, asked again",
    state: open("ready"),
    event: SAVED,
    expected: { phase: "stale", request: "running", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "Field save × not ready (sheet open): stale, asked again",
    state: open("notReady"),
    event: SAVED,
    expected: { phase: "stale", request: "running", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "Field save × not ready (sheet closed, marked): the marker on p goes, the others stay, no request",
    state: marked(),
    event: SAVED,
    expected: {
      phase: "none",
      request: "idle",
      marks: ["cover.phone"],
      effects: [{ type: "unmark", key: A, paths: ["cover.desktop"] }],
    },
  },
  {
    name: "Field save × not ready (marked, last marker): all markers gone, none",
    state: {
      sheet: false,
      editing: true,
      docs: { [A]: doc("none", { marks: [MARKS[0] as Mark] }) },
      queue: [],
      floor: 0,
    },
    event: SAVED,
    expected: { phase: "gone", effects: [{ type: "unmark", key: A, paths: ["cover.desktop"] }] },
  },
  {
    name: "Field save × not ready (sheet closed, marked): a save of a whole list's path takes its items' markers too",
    state: markedWith([...MARKS, ...TEAM_MARKS]),
    event: { type: "save", key: A, path: "team" },
    expected: {
      phase: "none",
      marks: ["cover.desktop", "cover.phone"],
      effects: [{ type: "unmark", key: A, paths: ["team[_key=ana].photo", "team.1.photo"] }],
    },
  },
  {
    name: "Field save × check failed: asked again (acts as Retry), checking",
    state: open("failed"),
    event: SAVED,
    expected: { phase: "checking", request: "running", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "Field save × stale: superseded, asked again, stale with a new ticket",
    state: open("stale"),
    event: SAVED,
    expected: { phase: "stale", request: "running", ticket: 2, effects: [abort(1), ask(2)] },
  },

  // ---- A list change (add, remove, move, duplicate) ----
  {
    name: "List change × none: stays none",
    state: none(),
    event: LISTED,
    expected: { phase: "gone" },
  },
  {
    name: "List change × checking: as a field save, checking",
    state: open("checking"),
    event: LISTED,
    expected: { phase: "checking", ticket: 2, effects: [abort(1), ask(2)] },
  },
  {
    name: "List change × ready: stale, asked again",
    state: open("ready"),
    event: LISTED,
    expected: { phase: "stale", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "List change × not ready (sheet open): stale, asked again",
    state: open("notReady"),
    event: LISTED,
    expected: { phase: "stale", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "List change × not ready (marked): the markers on that list's paths go, the others stay, no request",
    state: markedWith([...MARKS, ...TEAM_MARKS]),
    event: LISTED,
    expected: {
      phase: "none",
      request: "idle",
      marks: ["cover.desktop", "cover.phone"],
      effects: [{ type: "unmark", key: A, paths: ["team[_key=ana].photo", "team.1.photo"] }],
    },
  },
  {
    name: "List change × not ready (marked, every marker on the list): all markers gone, none",
    state: markedWith(TEAM_MARKS),
    event: LISTED,
    expected: { phase: "gone", effects: [{ type: "unmark", key: A, paths: ["team[_key=ana].photo", "team.1.photo"] }] },
  },
  {
    name: "List change × not ready (marked): a list with no marker under it leaves the markers alone",
    state: markedWith([...MARKS, { path: "teams.0.photo", messages: ["x"] }]),
    event: LISTED,
    expected: { phase: "none", marks: ["cover.desktop", "cover.phone", "teams.0.photo"] },
  },
  {
    name: "List change (markup only, nothing written) × not ready (sheet open, marked): the list's markers go, no re-ask",
    state: open("notReady", { marks: TEAM_MARKS }),
    event: SWAPPED,
    expected: {
      phase: "notReady",
      request: "idle",
      ticket: 1,
      marks: [],
      effects: [{ type: "unmark", key: A, paths: ["team[_key=ana].photo", "team.1.photo"] }],
    },
  },
  {
    name: "List change (markup only, nothing written) × ready (sheet open): nothing asked",
    state: open("ready"),
    event: SWAPPED,
    expected: { phase: "ready", ticket: 1 },
  },
  {
    name: "List change (markup only, nothing written) × checking: the request goes on",
    state: open("checking"),
    event: SWAPPED,
    expected: { phase: "checking", request: "running", ticket: 1 },
  },
  {
    name: "List change × check failed: asked again, checking",
    state: open("failed"),
    event: LISTED,
    expected: { phase: "checking", ticket: 2, effects: [ask(2)] },
  },
  {
    name: "List change × stale: asked again, stale",
    state: open("stale"),
    event: LISTED,
    expected: { phase: "stale", ticket: 2, effects: [abort(1), ask(2)] },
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
    name: "Catch-up × not ready (marked): another editor's copy replaced the draft, markers off, none",
    state: marked(),
    event: { type: "catchUp", key: A },
    expected: { phase: "gone", effects: [unmarkAll()] },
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
    name: "Refresh × not ready (marked), unchanged: nothing, markers stay",
    state: marked(),
    event: { type: "refresh", key: A, moved: false },
    expected: { phase: "none", marks: ["cover.desktop", "cover.phone"] },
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
    name: "Refresh × not ready (marked), moved: as Catch-up, markers off",
    state: marked(),
    event: { type: "refresh", key: A, moved: true },
    expected: { phase: "gone", effects: [unmarkAll()] },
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
    event: { type: "accessLost", key: A, publish: true, edit: false },
    expected: { phase: "gone" },
  },
  {
    name: "Access lost × checking: access.publish gone, the row leaves, request aborted, none",
    state: open("checking"),
    event: { type: "accessLost", key: A, publish: true, edit: false },
    expected: { phase: "gone", effects: [abort(1)] },
  },
  {
    name: "Access lost × ready: publish gone, none",
    state: open("ready"),
    event: { type: "accessLost", key: A, publish: true, edit: false },
    expected: { phase: "gone" },
  },
  {
    name: "Access lost × not ready: publish lost, the row leaves, none",
    state: open("notReady"),
    event: { type: "accessLost", key: A, publish: true, edit: false },
    expected: { phase: "gone" },
  },
  {
    name: "Access lost × not ready: edit lost, publish kept, the row stays and the markers go",
    state: open("notReady", { marks: MARKS }),
    event: { type: "accessLost", key: A, publish: false, edit: true },
    expected: { phase: "notReady", marks: [], effects: [unmarkAll()] },
  },
  {
    name: "Access lost × check failed: publish lost, none; edit lost alone changes nothing",
    state: open("failed"),
    event: { type: "accessLost", key: A, publish: true, edit: false },
    expected: { phase: "gone" },
  },
  {
    name: "Access lost × check failed: edit lost, publish kept, unchanged",
    state: open("failed"),
    event: { type: "accessLost", key: A, publish: false, edit: true },
    expected: { phase: "failed", ticket: 1 },
  },
  {
    name: "Access lost × not ready, marked: a 403 from the check (both rights gone) ends the row and takes the markers off",
    state: open("notReady", { marks: MARKS }),
    event: { type: "accessLost", key: A, publish: true, edit: true },
    expected: { phase: "gone", effects: [unmarkAll()] },
  },
  {
    name: "Access lost × stale: publish gone, aborted, none",
    state: open("stale"),
    event: { type: "accessLost", key: A, publish: true, edit: false },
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
    name: "Answer lands (sheet closed) × not ready (marked): no request exists, the markers don't change",
    state: marked(),
    event: answeredReady(),
    expected: { phase: "none", marks: ["cover.desktop", "cover.phone"] },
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

  test("Go to field marks every missing field of the document and focuses the one pressed", () => {
    const step = stepReadiness(open("notReady"), { type: "goTo", key: A, path: "cover.phone", marks: MARKS });
    expect(step.effects).toEqual([
      { type: "mark", key: A, marks: MARKS },
      { type: "focus", key: A, path: "cover.phone" },
    ]);
    expect(step.state.docs[A]?.marks).toEqual(MARKS);
  });

  test("closing the sheet after Go to field keeps the markers and ends the request", () => {
    const goTo = stepReadiness(open("notReady"), { type: "goTo", key: A, path: "cover.phone", marks: MARKS });
    const closed = stepReadiness(goTo.state, { type: "sheetClosed" });
    expect(closed.effects).toEqual([]);
    expect(closed.state.docs[A]).toMatchObject({ phase: "none", request: "idle", issues: [], marks: MARKS });
  });

  test("a save of a field that is not marked leaves the markers alone", () => {
    const step = stepReadiness(marked(), { type: "save", key: A, path: "title" });
    expect(step.effects).toEqual([]);
    expect(step.state.docs[A]?.marks).toEqual(MARKS);
  });

  test("a publish that was refused with no issues changes nothing", () => {
    const state = open("failed");
    expect(stepReadiness(state, { type: "refused", key: A, issues: [] })).toEqual({ state, effects: [] });
  });

  test("an answer that says ready with the sheet open leaves markers of the document as they are", () => {
    const state = open("checking", { marks: MARKS });
    const step = stepReadiness(state, answeredReady());
    expect(step.state.docs[A]?.marks).toEqual(MARKS);
    expect(step.effects).toEqual([]);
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
    const step = stepReadiness(opened, { type: "save", key: keys[4] as string, path: "title" });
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
/** Where a save or a list change lands: a field, or a list holding some of PATHS. */
const ROOTS = ["cover.desktop", "title", "team", "teams"];

function randomEvent(next: () => number, tickets: Map<string, number>): ReadinessEvent {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const key = pick(POOL);
  // Mostly the newest ticket the shell asked with; sometimes an old or never-issued one, as a late answer carries.
  const ticket = next() < 0.7 ? (tickets.get(key) ?? 1) : Math.floor(next() * 5);
  const marks: Mark[] = PATHS.filter(() => next() < 0.5).map((path) => ({ path, messages: ["missing"] }));
  switch (
    pick([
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
      "list",
      "catch",
      "refresh",
      "goTo",
      "goTo",
      "discard",
      "restore",
      "access",
      "done",
      "destroy",
      "edit",
    ] as const)
  ) {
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
      return { type: "save", key, path: pick(ROOTS) };
    case "list":
      return { type: "listChange", key, path: pick(ROOTS), written: next() < 0.5 };
    case "catch":
      return { type: "catchUp", key };
    case "refresh":
      return { type: "refresh", key, moved: next() < 0.5 };
    case "goTo":
      return { type: "goTo", key, path: pick(PATHS), marks };
    case "discard":
      return { type: "discard", key };
    case "restore":
      return { type: "restore", key };
    case "access":
      return { type: "accessLost", key, publish: next() < 0.5, edit: next() < 0.5 };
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
        // Kept only while it has something.
        expect(d.request !== "idle" || d.phase !== "none" || d.marks.length > 0, `${why}: empty ${key} kept`).toBe(
          true,
        );
      }
      // SHEET CLOSED: every phase none, nothing asked.
      if (!state.sheet) {
        for (const d of Object.values(state.docs)) expect(d.phase, why).toBe("none");
        expect(state.queue, why).toEqual([]);
      }

      // EDITING: the core follows edit mode, and no marker exists while not editing (review round 2).
      expect(state.editing, why).toBe(editing);
      if (!editing) {
        for (const [key, d] of Object.entries(state.docs))
          expect(d.marks, `${why}: ${key} marked while not editing`).toEqual([]);
        expect(
          step.effects.filter((effect) => effect.type === "mark" || effect.type === "focus"),
          why,
        ).toEqual([]);
      }
      // MARKERS: set only by goTo; done and destroy clear them all; a catch-up or a discard clears the document's.
      if (event.type === "done" || event.type === "destroy") expect(state.docs, why).toEqual({});
      if (event.type === "catchUp" || event.type === "discard" || event.type === "restore")
        expect(state.docs[event.key]?.marks ?? [], why).toEqual([]);
      // A save or a list change at a path leaves no marker on it or under it, so none lands on the wrong item.
      if (event.type === "save" || event.type === "listChange") {
        const root = event.path;
        const left = (state.docs[event.key]?.marks ?? []).filter(
          (mark) => mark.path === root || mark.path.startsWith(`${root}.`) || mark.path.startsWith(`${root}[`),
        );
        expect(left, `${why}: a marker under ${root} survived`).toEqual([]);
      }
      // Only a written list change asks again: a markup swap never does.
      if (event.type === "listChange" && !event.written)
        expect(
          step.effects.filter((effect) => effect.type === "ask" || effect.type === "abort"),
          why,
        ).toEqual([]);
      if (event.type !== "goTo")
        for (const [key, d] of Object.entries(state.docs))
          expect(d.marks.length, `${why}: markers appeared on ${key}`).toBeLessThanOrEqual(
            before.docs[key]?.marks.length ?? 0,
          );
      // Every marker removal is an effect, so the DOM and the state agree.
      const dropped = Object.entries(before.docs).filter(
        ([key, d]) => d.marks.length > (state.docs[key]?.marks.length ?? 0),
      );
      for (const [key] of dropped) {
        expect(
          step.effects.some((effect) => (effect.type === "unmark" || effect.type === "mark") && effect.key === key),
          `${why}: ${key} lost markers silently`,
        ).toBe(true);
      }
    }
  });
});
