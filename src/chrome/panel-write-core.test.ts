// Panel writes (#98), the rules: the path checks, the call's arguments, one row per rule of the step, then one named row
// per cell of the policy's state table (docs/specs/2026-12-98-panel-writes-policy.md) and a property test over random
// sequences, both on a model of the document's write chain. Pure: what the page does with an effect is
// panel-write.test.ts's.
import { describe, expect, test } from "vitest";
import { parsePath, pathsOverlap } from "../path.ts";
import {
  covers,
  replaces,
  holds,
  initialPanel,
  itemPathIn,
  overlaps,
  panelStep,
  readCall,
  segmentsOf,
  writesList,
  type PageFacts,
  type PanelEffect,
  type PanelEvent,
  type PanelState,
} from "./panel-write-core.ts";

const KEY = "pages/home";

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

describe("the overlap check agrees with path.ts (rule 11)", () => {
  const paths = [
    "a",
    "a.b",
    "a.b.c",
    "ab",
    "b",
    "a.0",
    "a.00",
    "a.1",
    "a.0.b",
    "a[_key=x]",
    "a[_key=y]",
    "a[_key=x].b",
    "a[_key=0]",
    "a.b[_key=x]",
    "a.0[_key=x]",
    "0",
  ];
  const malformed = [
    "",
    ".",
    "a.",
    ".a",
    "a..b",
    "[_key=x]",
    "a[_key=]",
    "a[_key=x",
    "a[_key=x]b",
    "a[_key=x][_key=y]",
    "a[_key=x y]",
    "a.__proto__",
    "constructor[_key=x]",
    "a[_key=prototype]",
  ];

  test("on every pair of well-formed paths", () => {
    for (const left of paths)
      for (const right of paths)
        expect([left, right, overlaps(left, right)]).toEqual([
          left,
          right,
          pathsOverlap(parsePath(left), parsePath(right)),
        ]);
  });

  test("and refuses exactly the paths parsePath refuses: a malformed one overlaps nothing, itself included", () => {
    for (const path of paths) expect(segmentsOf(path)).toEqual(parsePath(path));
    for (const path of malformed) {
      expect(() => parsePath(path), path).toThrow();
      expect(segmentsOf(path), path).toBeUndefined();
      expect(overlaps(path, path), path).toBe(false);
      expect(overlaps("a", path), path).toBe(false);
      expect(covers(path, "a"), path).toBe(false);
    }
  });
});

describe("containment", () => {
  test.each([
    ["seo", "seo.title", true],
    ["seo.title", "seo.title", true],
    ["seo.title", "seo", false],
    ["artists.0", "artists[_key=a].name", true],
    ["artists[_key=b]", "artists[_key=a].name", false],
  ])("%s covers %s: %s", (outer, inner, expected) => expect(covers(outer, inner)).toBe(expected));

  test.each([
    ["hero", "hero", true],
    ["hero", "hero.title", true],
    ["hero.title", "hero", false],
    ["artists[_key=a].bio", "artists[_key=a].bio", true],
    ["artists.0.bio", "artists[_key=b].bio", false],
    ["artists[_key=b].bio", "artists.0.bio", false],
  ])("a landed write to %s drops a failed value at %s: %s", (written, path, expected) =>
    expect(replaces(written, path)).toBe(expected),
  );

  test.each([
    ["the list itself", "artists", "artists", true],
    ["what contains it", "page", "page.artists", true],
    ["one whole item, by key", "artists[_key=a]", "artists", true],
    ["one whole item, by index", "artists.0", "artists", true],
    ["the item a nested list sits in", "artists[_key=a]", "artists[_key=a].links", true],
    ["a field inside an item", "artists[_key=a].bio", "artists", false],
    ["another field", "title", "artists", false],
    ["a name on the list, which no array holds: the server refuses it", "artists.bio", "artists", false],
    ["a malformed path: the server refuses it", "artists[_key=", "artists", false],
  ])("writes a list or a whole item (rule 7): %s", (_, path, list, expected) =>
    expect(writesList(path, list)).toBe(expected),
  );

  test.each([
    ["artists[_key=a].bio", "artists", "artists[_key=a]"],
    ["artists.0.bio", "artists", "artists.0"],
    ["page.artists[_key=a].links.0.url", "page.artists", "page.artists[_key=a]"],
    ["artists[_key=a]", "artists", undefined],
    ["title", "artists", undefined],
  ])("%s in the list %s sits in %s", (path, list, item) => expect(itemPathIn(path, list)).toBe(item));
});

describe("a call's arguments (rule 9)", () => {
  const entry = { path: "title", value: "A" };
  const cycle: Record<string, unknown> = {};
  cycle["self"] = cycle;

  test.each<[string, unknown, unknown, unknown]>([
    ["a key that isn't a string", 3, [entry], undefined],
    ["a path that isn't a string", KEY, [{ path: 3, value: "A" }], undefined],
    ["an entry that isn't an object", KEY, [null], undefined],
    ["no entries", KEY, [], undefined],
    ["entries that aren't an array", KEY, undefined, undefined],
    ["a bare number as options", KEY, [entry], 4],
    ["a basedOn that isn't a version", KEY, [entry], { basedOn: "4" }],
    ["undefined", KEY, [{ path: "title", value: undefined }], undefined],
    ["a function", KEY, [{ path: "title", value: { run: () => 1 } }], undefined],
    ["a symbol", KEY, [{ path: "title", value: [Symbol("x")] }], undefined],
    ["a bigint", KEY, [{ path: "title", value: 1n }], undefined],
    ["a number JSON writes as null", KEY, [{ path: "title", value: { size: Number.NaN } }], undefined],
    ["a hole JSON writes as null", KEY, [{ path: "tags", value: ["a", undefined] }], undefined],
    ["a date JSON writes as null", KEY, [{ path: "title", value: { at: new Date(Number.NaN) } }], undefined],
    ["a Map, which JSON empties", KEY, [{ path: "meta", value: new Map([["a", 1]]) }], undefined],
    ["a file, which JSON empties", KEY, [{ path: "meta", value: { file: new Blob(["x"]) } }], undefined],
    ["a cycle", KEY, [{ path: "title", value: cycle }], undefined],
  ])("refuses %s as a bad request", (_, key, entries, options) => {
    expect(readCall("writeFields", key, entries, options)).toMatchObject({
      refusal: { code: "bad_request", message: expect.stringMatching(/^writeFields: /) as string },
    });
  });

  test("a date is sent as JSON writes it, and an undefined property is left out", () => {
    const value = { at: new Date(0), alt: undefined };
    expect(readCall("writeField", KEY, [{ path: "image", value }], undefined)).toEqual({
      call: { key: KEY, entries: [{ path: "image", value: { at: "1970-01-01T00:00:00.000Z" } }] },
    });
  });

  test("copies the values at the call: what the panel changes later isn't sent", () => {
    const value = { alt: "Before" };
    const read = readCall("writeField", KEY, [{ path: "image", value }], { basedOn: 4 });
    value.alt = "After";
    expect(read).toEqual({ call: { key: KEY, entries: [{ path: "image", value: { alt: "Before" } }], basedOn: 4 } });
  });

  test("null is a value", () => {
    expect(readCall("writeField", KEY, [{ path: "image", value: null }], undefined)).toEqual({
      call: { key: KEY, entries: [{ path: "image", value: null }] },
    });
  });
});

// ---------- The step ----------

const PAGE: PageFacts = { loaded: true, lists: ["artists"] };
const kinds = (effects: readonly PanelEffect[]) => effects.map((effect) => effect.kind);

function run(...events: PanelEvent[]): { state: PanelState; effects: PanelEffect[] } {
  let state = initialPanel;
  let effects: PanelEffect[] = [];
  for (const event of events) ({ state, effects } = panelStep(state, event));
  return { state, effects };
}

const join = (basedOn?: number): PanelEvent => ({
  type: "join",
  key: KEY,
  paths: ["seo.title"],
  ...(basedOn === undefined ? {} : { basedOn }),
});
const turn = (version = 4, foreign: number | undefined = undefined): PanelEvent => ({
  type: "turn",
  id: 1,
  document: { version, foreign },
});

describe("at the call (rules 5, 7, 9)", () => {
  const call = (page: Partial<PageFacts>, paths = ["seo.title"]) =>
    run({ type: "call", key: KEY, paths, page: { ...PAGE, ...page } });

  test("a call the page can show joins, touching no widget", () => {
    expect(call({}).effects).toEqual([{ kind: "join" }]);
  });

  test("a document the page hasn't loaded is not_found, said to the developer", () => {
    expect(call({ loaded: false }).effects).toEqual([
      { kind: "reject", warn: true, refusal: { code: "not_found", message: expect.any(String) as string } },
    ]);
  });

  test("a list or a whole item, in any entry, is a bad request, said to the developer, before the widget is touched", () => {
    const { effects } = call({ open: { key: KEY, path: "seo.title" } }, ["seo.title", "artists[_key=a]"]);
    expect(effects).toEqual([
      { kind: "reject", warn: true, refusal: { code: "bad_request", message: expect.any(String) as string } },
    ]);
  });

  test("an overlapping open widget commits first; one still opening is given up", () => {
    expect(kinds(call({ open: { key: KEY, path: "seo" } }).effects)).toEqual(["commitOpen", "join"]);
    expect(kinds(call({ opening: { key: KEY, path: "seo.title" } }).effects)).toEqual(["giveUpOpening", "join"]);
  });

  test("a widget on another path or another document is left alone", () => {
    const page = { open: { key: KEY, path: "title" }, opening: { key: "pages/about", path: "seo.title" } };
    expect(kinds(call(page).effects)).toEqual(["join"]);
  });

  test("joining says Saving… and holds the paths in the same step as it takes its place on the chain (P1)", () => {
    const { state, effects } = run(join());
    expect(effects).toEqual([{ kind: "saving" }, { kind: "enqueue", id: 1 }]);
    expect([holds(state, KEY), holds(state, KEY, "seo"), holds(state, KEY, "title")]).toEqual([true, true, false]);
    expect(holds(state, "pages/about", "seo.title")).toBe(false);
  });

  test("after destroy() a call, and one whose widget's commit destroyed the mount, is a bad request with no warning", () => {
    for (const event of [{ type: "call", key: KEY, paths: ["title"], page: PAGE } as const, join()]) {
      const { state, effects } = run({ type: "destroy" }, event);
      expect(effects).toEqual([
        { kind: "reject", warn: false, refusal: { code: "bad_request", message: expect.any(String) as string } },
      ]);
      expect(state.calls).toEqual([]);
    }
  });
});

describe("at its turn (rule 6)", () => {
  const sent = (expected: number, as: "own" | "foreign") => [{ kind: "send", expected, as }];

  test.each<[string, PanelEvent, PanelEvent, unknown]>([
    ["no basedOn: the session's version is sent", join(), turn(6, 6), sent(6, "own")],
    ["basedOn, then only this session's writes: the session's version is sent", join(4), turn(6, 4), sent(6, "own")],
    ["basedOn, and nothing foreign known: the session's version is sent", join(3), turn(6), sent(6, "own")],
    [
      "a newer basedOn is what is sent, and the answer is another editor's (P8)",
      join(7),
      turn(6, 4),
      sent(7, "foreign"),
    ],
  ])("%s", (_, joined, turned, expected) => expect(run(joined, turned).effects).toEqual(expected));

  test("a basedOn older than another editor's document is a conflict without a request, told as one (rule 4)", () => {
    const { state, effects } = run(join(4), turn(6, 5));
    expect(kinds(effects)).toEqual(["reject", "showHeld", "forgetUndo", "toast", "recheck"]);
    expect(effects[0]).toMatchObject({ refusal: { code: "conflict" }, warn: false });
    expect(effects[3]).toEqual({ kind: "toast", what: "conflict" });
    expect(holds(state, KEY)).toBe(false);
  });

  test("a document that has gone is not_found, nothing sent, and the toast replaces Saving… (P15)", () => {
    const { state, effects } = run(join(), { type: "turn", id: 1, document: undefined });
    expect(kinds(effects)).toEqual(["reject", "toast", "recheck"]);
    expect(effects[0]).toMatchObject({ refusal: { code: "not_found" }, warn: false });
    expect(holds(state, KEY)).toBe(false);
  });
});

describe("the outcome (rules 3, 4, 8)", () => {
  const landed: PanelEvent = { type: "landed", id: 1 };

  test("landed: taken as its own, counted, a covered failed value dropped, the overlapping fields repainted, told", () => {
    const { state, effects } = run(join(), turn(), landed);
    expect(effects).toEqual([
      { kind: "take", as: "own" },
      { kind: "count" },
      { kind: "dropFailed" },
      { kind: "repaint", what: "paths" },
      { kind: "askAgain" },
      { kind: "dataOrder" },
      { kind: "saved" },
      { kind: "listsLanded" },
      { kind: "recheck" },
    ]);
    expect(holds(state, KEY)).toBe(false);
  });

  test("landed on a newer basedOn: taken as another editor's document, the whole of it repainted (P8)", () => {
    expect(run(join(7), turn(6, 4), landed).effects).toEqual([
      { kind: "take", as: "foreign" },
      { kind: "count" },
      { kind: "dropFailed" },
      { kind: "repaint", what: "document" },
      { kind: "forgetUndo" },
      { kind: "saved" },
      { kind: "listsLanded" },
      { kind: "recheck" },
    ]);
  });

  test("refused: its toast, nothing on the page changes", () => {
    const { effects } = run(join(), turn(), { type: "failed", id: 1, conflict: false });
    expect(effects).toEqual([{ kind: "toast", what: "failed" }, { kind: "recheck" }]);
  });

  test("a conflict: the Undo windows go, and its own toast", () => {
    const { effects } = run(join(), turn(), { type: "failed", id: 1, conflict: true });
    expect(effects).toEqual([{ kind: "forgetUndo" }, { kind: "toast", what: "conflict" }, { kind: "recheck" }]);
  });

  test("an event for a call that has ended, or never joined, does nothing", () => {
    const ended = run(join(), turn(), landed).state;
    for (const event of [turn(), landed, { type: "failed", id: 1, conflict: true } as const]) {
      expect(panelStep(ended, event)).toEqual({ state: ended, effects: [] });
      expect(panelStep(initialPanel, event)).toEqual({ state: initialPanel, effects: [] });
    }
  });

  test("a second turn sends nothing: one request per call", () => {
    expect(run(join(), turn(), turn()).effects).toEqual([]);
  });
});

// ---------- A model of the chain ----------

type Settled = "resolved" | "bad_request" | "not_found" | "conflict" | "refused";

interface Slot {
  pending?: { value: string };
  scheduled: boolean;
  failed?: string;
}

interface Task {
  name: string;
  /** The request goes out: true when the task is waiting for its answer, false when it is over. */
  start(): boolean;
  /** The answer lands: true when the task sends again. */
  answer(): boolean;
}

type Answer =
  { ok: true; version: number } | { ok: false; code: "conflict" | "not_found" | "refused"; version: number };

/**
 * One document, its server, the session's version, and its write chain with one task at a time on the wire. Page saves
 * coalesce per field as `Session.save` does (a value committed while the field's task is on the chain takes its place).
 */
class Model {
  server = { version: 4, values: {} as Record<string, string>, live: true };
  session: { version: number; foreign: number | undefined; loaded: boolean } = {
    version: 4,
    foreign: undefined,
    loaded: true,
  };
  panel = initialPanel;
  chain: Task[] = [];
  wire = false;
  destroyed = false;
  open: string | undefined;
  slots = new Map<string, Slot>();
  /** Per call, in call order. */
  outcomes: Settled[][] = [];
  sends: { call: number; expected: number }[] = [];
  /** The effects of each call's last step. */
  told: PanelEffect[][] = [];
  refuseNext = false;
  /** The last value the editor asked for, per path. */
  last: Record<string, string> = {};

  step(event: PanelEvent): PanelEffect[] {
    const { state, effects } = panelStep(this.panel, event);
    this.panel = state;
    return effects;
  }

  slot(path: string): Slot {
    let slot = this.slots.get(path);
    if (!slot) this.slots.set(path, (slot = { scheduled: false }));
    return slot;
  }

  request(expected: number, write: () => void): Answer {
    const { server } = this;
    if (!server.live) return { ok: false, code: "not_found", version: 0 };
    if (expected !== server.version) return { ok: false, code: "conflict", version: server.version };
    if (this.refuseNext) {
      this.refuseNext = false;
      return { ok: false, code: "refused", version: server.version };
    }
    write();
    server.version += 1;
    return { ok: true, version: server.version };
  }

  take(version: number): void {
    this.session = { ...this.session, version, foreign: version };
  }

  call(values: Record<string, string>, basedOn?: number): number {
    const call = this.outcomes.push([]) - 1;
    this.told.push([]);
    const paths = Object.keys(values);
    const page = {
      loaded: this.session.loaded,
      lists: ["artists"],
      ...(this.open === undefined ? {} : { open: { key: KEY, path: this.open } }),
    };
    this.perform(call, values, this.step({ type: "call", key: KEY, paths, page }), basedOn);
    return call;
  }

  private perform(call: number, values: Record<string, string>, effects: PanelEffect[], basedOn?: number): void {
    for (const effect of effects) {
      if (effect.kind === "reject") this.outcomes[call]?.push(effect.refusal.code);
      if (effect.kind === "commitOpen") this.commit("typed");
      if (effect.kind === "join") {
        const joined: PanelEvent = {
          type: "join",
          key: KEY,
          paths: Object.keys(values),
          ...(basedOn === undefined ? {} : { basedOn }),
        };
        this.perform(call, values, this.step(joined));
      }
      if (effect.kind === "enqueue") {
        this.chain.push(this.panelTask(call, effect.id, values));
        Object.assign(this.last, values);
      }
    }
  }

  private panelTask(call: number, id: number, values: Record<string, string>): Task {
    let answer: Answer;
    let as: "own" | "foreign";
    let expected: number;
    return {
      name: `panel ${call}`,
      start: () => {
        const { loaded, version, foreign } = this.session;
        const effects = this.step({ type: "turn", id, document: loaded ? { version, foreign } : undefined });
        const send = effects.find((effect) => effect.kind === "send");
        if (!send) {
          this.told[call] = effects;
          this.perform(call, values, effects);
          return false;
        }
        ({ expected, as } = send);
        this.sends.push({ call, expected });
        answer = this.request(expected, () => Object.assign(this.server.values, values));
        return true;
      },
      answer: () => {
        if (answer.ok) {
          this.session = {
            ...this.session,
            version: answer.version,
            foreign: as === "own" ? this.session.foreign : expected,
          };
          this.told[call] = this.step({ type: "landed", id });
          if (this.told[call].some((effect) => effect.kind === "dropFailed"))
            for (const [path, slot] of this.slots)
              if (!slot.scheduled && Object.keys(values).some((written) => covers(written, path))) delete slot.failed;
          this.outcomes[call]?.push("resolved");
          return false;
        }
        if (answer.code === "conflict") this.take(answer.version);
        this.told[call] = this.step({ type: "failed", id, conflict: answer.code === "conflict" });
        this.outcomes[call]?.push(answer.code);
        return false;
      },
    };
  }

  /** Presses a field: it opens unless a panel write holds it. */
  press(path: string): boolean {
    if (holds(this.panel, KEY, path) || this.destroyed) return false;
    if (this.open !== undefined) this.commit("typed");
    this.open = path;
    return true;
  }

  commit(value: string): void {
    const path = this.open;
    this.open = undefined;
    if (path !== undefined) this.save(path, value);
  }

  save(path: string, value: string): void {
    const slot = this.slot(path);
    slot.pending = { value };
    delete slot.failed;
    this.last[path] = value;
    if (slot.scheduled) return;
    slot.scheduled = true;
    let answer: Answer;
    let sending: string;
    const start = () => {
      sending = (slot.pending as { value: string }).value;
      delete slot.pending;
      answer = this.request(this.session.version, () => (this.server.values[path] = sending));
      return true;
    };
    this.chain.push({
      name: `save ${path}`,
      start,
      answer: () => {
        if (answer.ok) {
          this.session.version = answer.version;
          if (slot.pending) return start();
        } else {
          slot.failed = slot.pending?.value ?? sending;
          delete slot.pending;
          // Keep mine and Take theirs are the session's own: here the page just takes the server's document.
          if (answer.code === "conflict") this.take(answer.version);
        }
        slot.scheduled = false;
        return false;
      },
    });
  }

  retry(path: string): void {
    const slot = this.slot(path);
    if (slot.failed !== undefined && !slot.scheduled) this.save(path, slot.failed);
  }

  /** Discard, Restore, Publish, Unpublish or a list write: `change` is what it does to the stored draft. */
  lifecycle(name: string, change: (values: Record<string, string>) => void = () => {}): void {
    let answer: Answer;
    this.chain.push({
      name,
      start: () => {
        answer = this.request(this.session.version, () => change(this.server.values));
        return true;
      },
      answer: () => {
        if (answer.ok) this.session.version = answer.version;
        else if (answer.code === "conflict") this.take(answer.version);
        return false;
      },
    });
  }

  /** Discard of a document that was never published: it is deleted. */
  discardAway(): void {
    this.chain.push({
      name: "discard",
      start: () => true,
      answer: () => {
        this.server.live = false;
        this.session.loaded = false;
        return false;
      },
    });
  }

  another(values: Record<string, string>): void {
    Object.assign(this.server.values, values);
    this.server.version += 1;
  }

  destroy(): void {
    if (this.open !== undefined) this.commit("typed");
    this.destroyed = true;
    this.step({ type: "destroy" });
  }

  /** One thing happens on the chain: a request goes out, or its answer lands. */
  tick(): void {
    const [task] = this.chain;
    if (!task) return;
    this.wire = this.wire ? task.answer() : task.start();
    if (!this.wire) this.chain.shift();
  }

  drain(): void {
    for (let bound = 0; this.chain.length > 0; bound += 1) {
      if (bound > 10_000) throw new Error("the chain never ends");
      this.tick();
    }
  }
}

describe("every state against every event (the policy's table)", () => {
  type State = "queued" | "on the wire" | "settled";
  /** A model whose call is in `state`: behind a save of another field, sent, or refused. */
  const given = (state: State, basedOn?: number) => {
    const model = new Model();
    if (state === "queued") model.save("title", "Ahead");
    if (state === "settled") model.refuseNext = true;
    model.call({ "seo.title": "Panel" }, basedOn);
    if (state === "on the wire") model.tick();
    if (state === "settled") model.drain();
    expect(model.sends).toHaveLength(state === "queued" ? 0 : 1);
    expect(holds(model.panel, KEY)).toBe(state !== "settled");
    return model;
  };
  /** Runs the chain out: the call resolved, its value stored, the toast told. */
  const lands = (model: Model) => {
    model.drain();
    expect(model.outcomes[0]).toEqual(["resolved"]);
    expect(model.server.values["seo.title"]).toBe("Panel");
    expect(kinds(model.told[0] ?? [])).toContain("saved");
  };
  const nothingLeft = (model: Model) => {
    model.drain();
    expect(model.outcomes[0]).toEqual(["refused"]);
    expect(model.sends).toHaveLength(1);
    expect(model.panel.calls).toEqual([]);
  };
  /** While an earlier write is on the wire, the call has sent nothing: one chain. */
  const waitsBehind = (model: Model, name: string) => {
    model.tick();
    expect([model.chain[0]?.name, model.wire, model.sends]).toEqual([name, true, []]);
  };

  const cells: [event: string, state: string, says: string, check: () => void][] = [
    ["Panel closes", "queued", "goes on; toast still tells", () => lands(given("queued"))],
    ["Panel closes", "on the wire", "the same", () => lands(given("on the wire"))],
    [
      "Panel closes",
      "settled",
      "the toast said it wasn't saved, and nothing of it is kept",
      () => {
        const model = given("settled");
        expect(model.told[0]).toContainEqual({ kind: "toast", what: "failed" });
        nothingLeft(model);
      },
    ],
    [
      "Edit / Done",
      "queued",
      "goes on, as no event of the page's reaches it",
      () => {
        const model = given("queued");
        expect(model.press("title")).toBe(true);
        model.open = undefined;
        lands(model);
      },
    ],
    [
      "Edit / Done",
      "on the wire",
      "lands, content repainted, no chrome dressed",
      () => {
        const model = given("on the wire");
        lands(model);
        expect(model.told[0]).toContainEqual({ kind: "repaint", what: "paths" });
      },
    ],
    ["Edit / Done", "settled", "nothing left", () => nothingLeft(given("settled"))],
    ...(["queued", "on the wire"] as const).map((state): [string, string, string, () => void] => [
      "destroy()",
      state,
      "goes on, version checked; promise settles; content only (P13)",
      () => {
        const model = given(state);
        model.destroy();
        model.drain();
        expect(model.outcomes[0]).toEqual(["resolved"]);
        expect(model.sends[0]?.expected).toBe(state === "queued" ? 5 : 4);
        expect(kinds(model.told[0] ?? [])).toEqual(["take", "count", "dropFailed", "repaint"]);
        const refused = new Model();
        refused.refuseNext = true;
        refused.call({ "seo.title": "Panel" });
        if (state === "on the wire") refused.tick();
        refused.destroy();
        refused.call({ "seo.title": "Late" });
        refused.drain();
        expect([refused.outcomes, refused.told[0]]).toEqual([[["refused"], ["bad_request"]], []]);
      },
    ]),
    [
      "destroy()",
      "settled",
      "nothing left",
      () => {
        const model = given("settled");
        model.destroy();
        nothingLeft(model);
      },
    ],
    ...(["queued", "on the wire"] as const).flatMap((state): [string, string, string, () => void][] => [
      [
        "Discard / Restore pressed after",
        state,
        "runs after it and replaces it",
        () => {
          const model = given(state);
          model.lifecycle("discard", (values) => (values["seo.title"] = "Published"));
          model.drain();
          expect(model.outcomes[0]).toEqual(["resolved"]);
          expect(model.server.values["seo.title"]).toBe("Published");
        },
      ],
      [
        "Publish pressed after",
        state,
        "waits for it, publishes it",
        () => {
          const model = given(state);
          let live: Record<string, string> = {};
          model.lifecycle("publish", (values) => (live = { ...values }));
          model.drain();
          expect(live["seo.title"]).toBe("Panel");
        },
      ],
      [
        "List change pressed after",
        state,
        "reads the stored list after it",
        () => {
          const model = given(state);
          let read: string | undefined;
          model.lifecycle("list", (values) => (read = values["seo.title"]));
          model.drain();
          expect(read).toBe("Panel");
        },
      ],
      [
        "Another panel write",
        state,
        "each in call order; same path: the last call wins",
        () => {
          const model = given(state);
          model.call({ "seo.title": "Second" });
          model.drain();
          expect(model.sends.map((send) => send.call)).toEqual([0, 1]);
          expect(model.outcomes).toEqual([["resolved"], ["resolved"]]);
          expect(model.server.values["seo.title"]).toBe("Second");
        },
      ],
      [
        "Overlapping field pressed",
        state,
        "doesn't open",
        () => {
          const model = given(state);
          expect([model.press("seo.title"), model.press("seo"), model.press("lede")]).toEqual([false, false, true]);
        },
      ],
      [
        "Overlapping Retry / Keep mine",
        state,
        "goes after it, so it wins: the later action",
        () => {
          const model = new Model();
          model.refuseNext = true;
          model.save("seo.title", "Page");
          model.drain();
          if (state === "queued") model.save("title", "Ahead");
          model.call({ "seo.title": "Panel" });
          if (state === "on the wire") model.tick();
          model.retry("seo.title");
          model.drain();
          expect(model.outcomes[0]).toEqual(["resolved"]);
          expect(model.server.values["seo.title"]).toBe("Page");
        },
      ],
      [
        "Overlapping upload becomes ready",
        state,
        "kept back, offered once it settles",
        () => {
          const model = given(state);
          expect(holds(model.panel, KEY, "seo")).toBe(true);
          model.drain();
          expect(holds(model.panel, KEY, "seo")).toBe(false);
          expect(kinds(model.told[0] ?? []).at(-1)).toBe("recheck");
        },
      ],
      [
        "refresh()",
        state,
        "the load waits for it: it is on the chain until it ends",
        () => {
          const model = given(state);
          while (holds(model.panel, KEY)) {
            expect(model.chain.some((task) => task.name === "panel 0")).toBe(true);
            model.tick();
          }
          expect(model.chain).toEqual([]);
        },
      ],
      [
        "Access lost",
        state,
        "the server refuses: rule 3",
        () => {
          const model = given("queued");
          model.tick();
          model.tick();
          model.refuseNext = true;
          model.drain();
          expect(model.outcomes[0]).toEqual(["refused"]);
          expect(model.told[0]).toEqual([{ kind: "toast", what: "failed" }, { kind: "recheck" }]);
        },
      ],
      [
        "Network drops",
        state,
        "rejects; stored after all, saving again is a conflict that shows it",
        () => {
          const model = given("queued");
          model.tick();
          model.tick();
          // The write reached the server, its answer never came: a refusal here, with the version moved there.
          model.refuseNext = true;
          model.tick();
          model.another({ "seo.title": "Panel" });
          model.drain();
          expect(model.outcomes[0]).toEqual(["refused"]);
          model.call({ "seo.title": "Panel" });
          model.drain();
          expect(model.outcomes[1]).toEqual(["conflict"]);
          expect(model.session.version).toBe(model.server.version);
        },
      ],
      [
        "Page reload",
        state,
        "may be lost or land: nothing but its place on the chain holds it",
        () => {
          const model = given(state);
          expect(model.panel.calls.map(({ id }) => id)).toEqual([1]);
          expect(model.chain.filter((task) => task.name === "panel 0")).toHaveLength(1);
        },
      ],
    ]),
    [
      "Discard queued before, document deleted",
      "queued",
      "rejects not_found, nothing sent",
      () => {
        const model = new Model();
        model.discardAway();
        model.call({ "seo.title": "Panel" });
        model.drain();
        expect([model.outcomes[0], model.sends]).toEqual([["not_found"], []]);
      },
    ],
    [
      "Discard queued before, document deleted",
      "on the wire",
      "can't happen (one chain)",
      () => {
        const model = new Model();
        model.discardAway();
        model.call({ "seo.title": "Panel" });
        waitsBehind(model, "discard");
      },
    ],
    [
      "Publish / Unpublish / Restore queued before",
      "queued",
      "lands on the new version, as a new draft change",
      () => {
        const model = new Model();
        model.lifecycle("publish");
        model.call({ "seo.title": "Panel" });
        model.drain();
        expect([model.outcomes[0], model.sends[0]?.expected]).toEqual([["resolved"], 5]);
        expect(kinds(model.told[0] ?? [])).toContain("count");
      },
    ],
    [
      "Publish / Unpublish / Restore queued before",
      "on the wire",
      "can't happen",
      () => {
        const model = new Model();
        model.lifecycle("publish");
        model.call({ "seo.title": "Panel" });
        waitsBehind(model, "publish");
      },
    ],
    [
      "List change queued before",
      "queued",
      "an item path that has gone is refused by the server",
      () => {
        const model = new Model();
        model.lifecycle("list", () => (model.refuseNext = true));
        model.call({ "artists[_key=a].bio": "Panel" });
        model.drain();
        expect(model.outcomes[0]).toEqual(["refused"]);
      },
    ],
    [
      "List change queued before",
      "on the wire",
      "can't happen",
      () => {
        const model = new Model();
        model.lifecycle("list");
        model.call({ "artists[_key=a].bio": "Panel" });
        waitsBehind(model, "list");
      },
    ],
    [
      "Catch-up by an earlier write",
      "queued",
      "sent on the new version; with basedOn, refused",
      () => {
        for (const basedOn of [undefined, 4]) {
          const model = given("queued", basedOn);
          model.another({ lede: "Theirs" });
          model.drain();
          expect(model.outcomes[0]).toEqual([basedOn === undefined ? "resolved" : "conflict"]);
          expect(model.sends.map((send) => send.expected)).toEqual(basedOn === undefined ? [5] : []);
        }
      },
    ],
    [
      "Catch-up by an earlier write",
      "on the wire",
      "can't happen",
      () => {
        const model = given("queued");
        waitsBehind(model, "save title");
      },
    ],
    [
      "Discard / Restore pressed after",
      "settled",
      "nothing left",
      () => {
        const model = given("settled");
        model.lifecycle("discard");
        nothingLeft(model);
      },
    ],
    [
      "Publish pressed after",
      "settled",
      "publishes without it",
      () => {
        const model = given("settled");
        let live: Record<string, string> = {};
        model.lifecycle("publish", (values) => (live = { ...values }));
        nothingLeft(model);
        expect(live).toEqual({});
      },
    ],
    [
      "List change pressed after",
      "settled",
      "unaffected",
      () => {
        const model = given("settled");
        model.lifecycle("list", (values) => (values["list"] = "moved"));
        nothingLeft(model);
        expect(model.server.values["list"]).toBe("moved");
      },
    ],
    [
      "Another panel write",
      "settled",
      "unaffected",
      () => {
        const model = given("settled");
        model.call({ "seo.title": "Second" });
        model.drain();
        expect(model.outcomes).toEqual([["refused"], ["resolved"]]);
      },
    ],
    ["Overlapping field pressed", "settled", "opens", () => expect(given("settled").press("seo.title")).toBe(true)],
    [
      "Overlapping Retry / Keep mine",
      "settled",
      "sends as today: a refused call dropped nothing",
      () => {
        const model = new Model();
        model.refuseNext = true;
        model.save("seo.title", "Page");
        model.drain();
        model.refuseNext = true;
        model.call({ "seo.title": "Panel" });
        model.drain();
        model.retry("seo.title");
        model.drain();
        expect(model.server.values["seo.title"]).toBe("Page");
      },
    ],
    [
      "Overlapping upload becomes ready",
      "settled",
      "offered",
      () => expect(holds(given("settled").panel, KEY, "seo.title")).toBe(false),
    ],
    ["refresh()", "settled", "loads: nothing on the chain", () => expect(given("settled").chain).toEqual([])],
  ];

  test.each(cells)("%s, %s: %s", (_event, _state, _says, check) => check());
});

describe("invariants over random sequences", () => {
  const PATHS = ["title", "seo.title", "seo.description"];

  /** `calm`: nobody else writes and nothing is refused, so every accepted action is stored. */
  test.each(Array.from({ length: 40 }, (_, seed) => ({ seed, calm: seed % 2 === 0 })))(
    "seed $seed, calm $calm",
    ({ seed, calm }) => {
      const next = random(seed + 1);
      const pick = <T>(from: readonly T[]) => from[Math.floor(next() * from.length)] as T;
      const model = new Model();
      let written = 0;
      const value = () => `v${(written += 1)}`;
      for (let at = 0; at < 400; at += 1) {
        const label = `seed ${seed}, step ${at}`;
        const roll = next();
        if (roll < 0.2) {
          const paths = next() < 0.3 ? PATHS.slice(1) : [pick(PATHS)];
          const basedOn = calm || next() < 0.5 ? undefined : model.session.version - Math.floor(next() * 3) + 1;
          model.call(Object.fromEntries(paths.map((path) => [path, value()])), basedOn);
        } else if (roll < 0.35) model.press(pick(PATHS));
        else if (roll < 0.45) model.commit(value());
        else if (roll < 0.5) model.retry(pick(PATHS));
        else if (roll < 0.53 && !calm) model.another({ [pick(PATHS)]: value() });
        else if (roll < 0.56 && !calm) model.refuseNext = true;
        else if (roll < 0.58 && !calm) model.lifecycle("publish");
        else if (roll < 0.582 && !calm) model.destroy();
        else model.tick();

        // CLAIM: a path is on its way exactly while its task is on the chain.
        const onChain = model.chain.filter((task) => task.name.startsWith("panel")).length;
        if (model.panel.calls.length !== onChain) expect.fail(label);
        // No field a panel write holds is open, so no page edit can go out ahead of it.
        if (model.open !== undefined && holds(model.panel, KEY, model.open)) expect.fail(label);
        // ONCE: no promise settles twice.
        if (model.outcomes.some((outcome) => outcome.length > 1)) expect.fail(label);
      }
      if (model.open !== undefined) model.commit(value());
      model.drain();
      // Every promise settled exactly once, with at most one request, in call order.
      expect(model.outcomes.length).toBeGreaterThan(20);
      expect(model.outcomes.every((outcome) => outcome.length === 1)).toBe(true);
      const order = model.sends.map((send) => send.call);
      expect(order).toEqual([...new Set(order)].sort((a, b) => a - b));
      expect(holds(model.panel, KEY)).toBe(false);
      // LAST ACTION WINS.
      if (calm) {
        expect(model.outcomes.flat().every((outcome) => outcome === "resolved")).toBe(true);
        expect(model.server.values).toEqual(model.last);
      }
    },
  );
});
