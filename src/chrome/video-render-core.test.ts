// The video render's rules (#90, docs/specs/2026-12-90-video-media-policy.md): one named row per rule of the table at
// the top of video-render-core.ts, then a property test over random markup and renders against its invariants. Pure:
// no DOM. media-render.test.ts proves the shell carries the effects out.
import { describe, expect, test } from "vitest";
import {
  pausedIntent,
  planVideoRender,
  planVideoRestore,
  sourcePlace,
  type RecordedVideoChange,
  type VideoEffect,
  type VideoMarkup,
  type VideoPlan,
  type VideoPlayback,
  type VideoRenderInput,
  type VideoRenderShape,
  type VideoSourceMarkup,
} from "./video-render-core.ts";

const PLAYING: VideoPlayback = { paused: false, ended: false, autoplay: true, played: 1, readyState: 4, held: false };
/** Paused by the host: no autoplay. */
const PAUSED: VideoPlayback = { paused: true, ended: false, autoplay: false, played: 1, readyState: 4, held: false };
/** An autoplay loop that hasn't started yet: paused only in doubt (Q-B). */
const WAITING: VideoPlayback = { paused: true, ended: false, autoplay: true, played: 0, readyState: 1, held: false };

const markup = (over: Partial<VideoMarkup> = {}): VideoMarkup => ({ src: null, poster: null, sources: [], ...over });
const MP4: VideoSourceMarkup = { src: "/a.mp4", type: "video/mp4" };
const WEBM: VideoSourceMarkup = { src: "/a.webm", type: "video/webm" };
const TWO = markup({ poster: "/a.webp", sources: [MP4, WEBM] });
const video = (over: Partial<VideoRenderShape> = {}): VideoRenderInput => ({
  type: "render",
  render: {
    kind: "video",
    src: "/m/3.mp4",
    sources: [
      { type: "video/mp4", srcset: "/m/3.mp4" },
      { type: "video/webm", srcset: "/m/3.webm" },
    ],
    poster: "/m/3.webp",
    ...over,
  },
});
const POSTER: VideoEffect = { type: "attribute", on: "video", name: "poster", value: "/m/3.webp" };
const LOAD: VideoEffect = { type: "load" };
const PAUSE: VideoEffect = { type: "pause" };

interface Row {
  name: string;
  markup: VideoMarkup;
  playback: VideoPlayback;
  input: VideoRenderInput;
  plan: VideoPlan;
}

const ROWS: Row[] = [
  // R2: what a render writes
  {
    name: "R2: each existing <source> gets src and type in order, in place, then one load()",
    markup: TWO,
    playback: PLAYING,
    input: video(),
    plan: {
      effects: [
        POSTER,
        { type: "attribute", on: 0, name: "src", value: "/m/3.mp4" },
        { type: "attribute", on: 1, name: "src", value: "/m/3.webm" },
        LOAD,
      ],
      warnings: [],
      held: false,
    },
  },
  {
    name: "R2: a surplus render source is added after the last <source>",
    markup: markup({ poster: "/a.webp", sources: [MP4] }),
    playback: PLAYING,
    input: video(),
    plan: {
      effects: [
        POSTER,
        { type: "attribute", on: 0, name: "src", value: "/m/3.mp4" },
        { type: "add", src: "/m/3.webm", mediaType: "video/webm" },
        LOAD,
      ],
      warnings: [],
      held: false,
    },
  },
  {
    name: "R2: a surplus <source> is removed",
    markup: TWO,
    playback: PLAYING,
    input: video({ sources: [{ type: "video/mp4", srcset: "/m/3.mp4" }] }),
    plan: {
      effects: [POSTER, { type: "attribute", on: 0, name: "src", value: "/m/3.mp4" }, { type: "remove", at: 1 }, LOAD],
      warnings: [],
      held: false,
    },
  },
  {
    name: "Q-C: render.src not among the sources goes last, with no type",
    markup: TWO,
    playback: PLAYING,
    input: video({ src: "/m/3.mov", sources: [{ type: "video/mp4", srcset: "/m/3.mp4" }] }),
    plan: {
      effects: [
        POSTER,
        { type: "attribute", on: 0, name: "src", value: "/m/3.mp4" },
        { type: "attribute", on: 1, name: "src", value: "/m/3.mov" },
        { type: "attribute", on: 1, name: "type", value: null },
        LOAD,
      ],
      warnings: [],
      held: false,
    },
  },
  {
    name: "Q-C: a render with no sources puts render.src in the first <source> and drops the rest",
    markup: TWO,
    playback: PLAYING,
    input: video({ sources: undefined }),
    plan: {
      effects: [
        POSTER,
        { type: "attribute", on: 0, name: "src", value: "/m/3.mp4" },
        { type: "attribute", on: 0, name: "type", value: null },
        { type: "remove", at: 1 },
        LOAD,
      ],
      warnings: [],
      held: false,
    },
  },
  {
    name: "R2: without <source> children the video's own src is written",
    markup: markup({ src: "/a.mp4" }),
    playback: PLAYING,
    input: video(),
    plan: {
      effects: [POSTER, { type: "attribute", on: "video", name: "src", value: "/m/3.mp4" }, LOAD],
      warnings: [],
      held: false,
    },
  },
  {
    name: "R2: with src and <source> children, src wins: only src is written, the children stay",
    markup: markup({ src: "/a.mp4", sources: [MP4, WEBM] }),
    playback: PLAYING,
    input: video(),
    plan: {
      effects: [POSTER, { type: "attribute", on: "video", name: "src", value: "/m/3.mp4" }, LOAD],
      warnings: [],
      held: false,
    },
  },
  {
    name: "R2/R7: a render without a poster removes the host's poster and warns",
    markup: markup({ poster: "/a.webp", src: "/m/3.mp4" }),
    playback: PLAYING,
    input: video({ poster: undefined }),
    plan: {
      effects: [{ type: "attribute", on: "video", name: "poster", value: null }],
      warnings: ["poster"],
      held: false,
    },
  },
  {
    name: "M9: a poster-only change never loads",
    markup: markup({ poster: "/a.webp", src: "/m/3.mp4" }),
    playback: PAUSED,
    input: video(),
    plan: { effects: [POSTER], warnings: [], held: false },
  },
  {
    name: "M9: a render already shown writes nothing and doesn't load",
    markup: markup({
      poster: "/m/3.webp",
      sources: [
        { src: "/m/3.mp4", type: "video/mp4" },
        { src: "/m/3.webm", type: "video/webm" },
      ],
    }),
    playback: PLAYING,
    input: video(),
    plan: { effects: [], warnings: [], held: false },
  },
  {
    name: "M11: a source whose URL holds whitespace is skipped with one warning",
    markup: markup({ sources: [MP4] }),
    playback: PLAYING,
    input: video({
      sources: [
        { type: "video/webm", srcset: "/m/3.webm 1x, /m/3@2.webm 2x" },
        { type: "video/mp4", srcset: " /m/3.mp4 " },
      ],
    }),
    plan: {
      effects: [POSTER, { type: "attribute", on: 0, name: "src", value: "/m/3.mp4" }, LOAD],
      warnings: ["srcset"],
      held: false,
    },
  },
  // M1 and Q-B: paused stays paused, never in doubt
  {
    name: "M1: a video paused by the host is paused again right after load(), and held",
    markup: markup({ src: "/a.mp4" }),
    playback: PAUSED,
    input: video(),
    plan: {
      effects: [POSTER, { type: "attribute", on: "video", name: "src", value: "/m/3.mp4" }, LOAD, PAUSE],
      warnings: [],
      held: true,
    },
  },
  {
    name: "Q-B: an autoplay loop that hasn't started yet is not paused in doubt",
    markup: markup({ src: "/a.mp4" }),
    playback: WAITING,
    input: video(),
    plan: {
      effects: [POSTER, { type: "attribute", on: "video", name: "src", value: "/m/3.mp4" }, LOAD],
      warnings: [],
      held: false,
    },
  },
  {
    name: "M1: a held video stays held across a second render, though load() made it look like a waiting autoplay",
    markup: markup({ src: "/a.mp4" }),
    playback: { ...WAITING, held: true },
    input: video(),
    plan: {
      effects: [POSTER, { type: "attribute", on: "video", name: "src", value: "/m/3.mp4" }, LOAD, PAUSE],
      warnings: [],
      held: true,
    },
  },
  {
    name: "M1: held is cleared the first time the video is seen playing",
    markup: markup({ src: "/a.mp4" }),
    playback: { ...PLAYING, held: true },
    input: video(),
    plan: {
      effects: [POSTER, { type: "attribute", on: "video", name: "src", value: "/m/3.mp4" }, LOAD],
      warnings: [],
      held: false,
    },
  },
  {
    name: "M1: an autoplay loop that played and was paused is paused by intent",
    markup: markup({ src: "/a.mp4" }),
    playback: { ...WAITING, played: 1 },
    input: video(),
    plan: {
      effects: [POSTER, { type: "attribute", on: "video", name: "src", value: "/m/3.mp4" }, LOAD, PAUSE],
      warnings: [],
      held: true,
    },
  },
  {
    name: "M13: an ended video does not count as paused",
    markup: markup({ src: "/a.mp4" }),
    playback: { ...PAUSED, ended: true },
    input: video(),
    plan: {
      effects: [POSTER, { type: "attribute", on: "video", name: "src", value: "/m/3.mp4" }, LOAD],
      warnings: [],
      held: false,
    },
  },
  {
    name: "M1: a held note survives a render that changes no URL",
    markup: markup({ src: "/m/3.mp4", poster: "/a.webp" }),
    playback: { ...WAITING, held: true },
    input: video(),
    plan: { effects: [POSTER], warnings: [], held: true },
  },
  // M8, the kind, M6
  {
    name: "M8: the same id as last written writes nothing and doesn't load",
    markup: TWO,
    playback: PAUSED,
    input: { type: "same" },
    plan: { effects: [], warnings: [], held: false },
  },
  {
    name: "R7: an image render on a video writes nothing and warns",
    markup: TWO,
    playback: PLAYING,
    input: { type: "render", render: { kind: "image", src: "/m/3.jpg" } },
    plan: { effects: [], warnings: ["kind"], held: false },
  },
  {
    name: "M6: no value removes the poster, the src and every <source>, then one load()",
    markup: markup({ poster: "/a.webp", src: "/a.mp4", sources: [MP4, WEBM] }),
    playback: PAUSED,
    input: { type: "none" },
    plan: {
      effects: [
        { type: "attribute", on: "video", name: "poster", value: null },
        { type: "attribute", on: "video", name: "src", value: null },
        { type: "remove", at: 0 },
        { type: "remove", at: 1 },
        LOAD,
        PAUSE,
      ],
      warnings: [],
      held: true,
    },
  },
  {
    name: "M6: no value on an empty video writes nothing and doesn't load",
    markup: markup(),
    playback: PAUSED,
    input: { type: "none" },
    plan: { effects: [], warnings: [], held: false },
  },
];

describe("planVideoRender", () => {
  test.each(ROWS.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    expect(planVideoRender(row.markup, row.playback, row.input)).toEqual(row.plan);
  });
});

describe("pausedIntent (M1, Q-B)", () => {
  test.each([
    ["playing", PLAYING, false],
    ["paused, no autoplay", PAUSED, true],
    ["an autoplay not started yet", WAITING, false],
    ["an autoplay paused once it was ready", { ...WAITING, readyState: 4 }, true],
    ["held", { ...WAITING, held: true }, true],
    ["ended", { ...PAUSED, ended: true }, false],
  ] as const)("%s → %s", (_name, playback, paused) => {
    expect(pausedIntent(playback)).toBe(paused);
  });
});

const change = (kind: RecordedVideoChange["kind"], name?: string, inTarget = true): RecordedVideoChange => ({
  kind,
  inTarget,
  ...(name ? { name } : {}),
});

describe("planVideoRestore (R3, M3, M4)", () => {
  test.each([
    {
      name: "R3: every change undone newest first, then one load()",
      changes: [change("attribute", "poster"), change("attribute", "src"), change("insert")],
      playback: PLAYING,
      target: { connected: true },
      plan: { undo: [2, 1, 0], load: true, pause: false, held: false },
    },
    {
      name: "M3: a poster-only restore doesn't load",
      changes: [change("attribute", "poster")],
      playback: PAUSED,
      target: { connected: true },
      plan: { undo: [0], load: false, pause: false, held: false },
    },
    {
      name: "M3: paused stays paused after the restore's load()",
      changes: [change("remove")],
      playback: PAUSED,
      target: { connected: true },
      plan: { undo: [0], load: true, pause: true, held: true },
    },
    {
      name: "M4: a change no longer in the target video is skipped",
      changes: [change("attribute", "src"), change("insert", undefined, false), change("attribute", "poster")],
      playback: PLAYING,
      target: { connected: true },
      plan: { undo: [2, 0], load: true, pause: false, held: false },
    },
    {
      name: "M4: only skipped URL changes leave no load()",
      changes: [change("attribute", "poster"), change("insert", undefined, false)],
      playback: PLAYING,
      target: { connected: true },
      plan: { undo: [0], load: false, pause: false, held: false },
    },
    {
      name: "M3: no target video now: nothing is undone and nothing loads",
      changes: [change("attribute", "src")],
      playback: PLAYING,
      target: null,
      plan: { undo: [], load: false, pause: false, held: false },
    },
    {
      name: "M3: a disconnected video is given its markup back but not loaded",
      changes: [change("attribute", "src")],
      playback: PAUSED,
      target: { connected: false },
      plan: { undo: [0], load: false, pause: false, held: false },
    },
  ])("$name", ({ changes, playback, target, plan }) => {
    expect(planVideoRestore(changes, playback, target)).toEqual(plan);
  });
});

describe("sourcePlace (M4)", () => {
  test.each([
    ["its old next sibling is still there: before it", ["source", "track"], 1, 1],
    ["it was the last child: appended", ["source", "#text"], "end", null],
    ["it was the last child and a <track> follows the sources now: before the track", ["source", "track"], "end", 1],
    ["its sibling is gone: after the last remaining <source>", ["source", "source", "track"], "gone", 2],
    ["its sibling is gone and it was the last: appended", ["#text", "source"], "gone", null],
    ["no <source> left: before the first <track>", ["#text", "track"], "gone", 1],
    ["no <source> and no <track>: appended", ["#text"], "gone", null],
  ] as const)("%s", (_name, children, next, place) => {
    expect(sourcePlace(children, next)).toBe(place);
  });
});

// ---------- Invariants, over random markup and renders ----------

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

const URLS = ["/a.mp4", "/a.webm", "/m/3.mp4", "/m/3.webm", "/m/3.mov", "", "/x y.mp4"];
const TYPES = [null, "video/mp4", "video/webm", ""];

/** A `<source>` in the model: mutable, as an element is. */
interface Source {
  src: string | null;
  type: string | null;
}

/** A model of the markup a render writes, with the changes it recorded, as the shell records them. */
type Recorded =
  | { kind: "attribute"; on: "video" | Source; name: "poster" | "src" | "type"; before: string | null }
  | { kind: "insert"; node: Source }
  | { kind: "remove"; node: Source; at: number };

interface Model {
  src: string | null;
  poster: string | null;
  sources: Source[];
}

/** Carries `effects` out on `model` as the shell does on the DOM, recording every change. */
function apply(model: Model, effects: readonly VideoEffect[]): Recorded[] {
  const recorded: Recorded[] = [];
  const byIndex = [...model.sources];
  for (const effect of effects) {
    if (effect.type === "attribute") {
      if (effect.on === "video") {
        recorded.push({ kind: "attribute", on: "video", name: effect.name, before: model[effect.name as "src"] });
        model[effect.name as "src"] = effect.value;
      } else {
        const node = byIndex[effect.on];
        if (!node) throw new Error(`no source ${effect.on}`);
        const name = effect.name as "src" | "type";
        recorded.push({ kind: "attribute", on: node, name, before: node[name] });
        node[name] = effect.value;
      }
    } else if (effect.type === "add") {
      const node = { src: effect.src, type: effect.mediaType };
      model.sources.push(node);
      recorded.push({ kind: "insert", node });
    } else if (effect.type === "remove") {
      const node = byIndex[effect.at];
      if (!node) throw new Error(`no source ${effect.at}`);
      const at = model.sources.indexOf(node);
      model.sources.splice(at, 1);
      recorded.push({ kind: "remove", node, at });
    }
  }
  return recorded;
}

/** Gives back what `recorded` changed, in the order planVideoRestore says. */
function restore(model: Model, recorded: Recorded[], playback: VideoPlayback): VideoEffect[] {
  const plan = planVideoRestore(
    recorded.map((entry) => ({
      kind: entry.kind,
      inTarget: true,
      ...(entry.kind === "attribute" ? { name: entry.name } : {}),
    })),
    playback,
    { connected: true },
  );
  for (const at of plan.undo) {
    const entry = recorded[at];
    if (!entry) continue;
    if (entry.kind === "attribute") {
      if (entry.on === "video") model[entry.name as "src"] = entry.before;
      else entry.on[entry.name as "src" | "type"] = entry.before;
    } else if (entry.kind === "insert") model.sources.splice(model.sources.indexOf(entry.node), 1);
    else model.sources.splice(entry.at, 0, entry.node);
  }
  return [...(plan.load ? [LOAD] : []), ...(plan.pause ? [PAUSE] : [])];
}

function randomMarkup(next: () => number): Model {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const count = Math.floor(next() * 4);
  return {
    src: next() < 0.3 ? pick(URLS) : null,
    poster: next() < 0.5 ? pick(URLS) : null,
    sources: Array.from({ length: count }, () => ({ src: next() < 0.9 ? pick(URLS) : null, type: pick(TYPES) })),
  };
}

function randomInput(next: () => number): VideoRenderInput {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const roll = next();
  if (roll < 0.1) return { type: "none" };
  if (roll < 0.15) return { type: "same" };
  if (roll < 0.2) return { type: "render", render: { kind: "image", src: pick(URLS) } };
  const count = Math.floor(next() * 4);
  return {
    type: "render",
    render: {
      kind: "video",
      src: pick(URLS.filter((url) => url !== "")),
      ...(next() < 0.8
        ? { sources: Array.from({ length: count }, () => ({ type: pick(TYPES) ?? "", srcset: pick(URLS) })) }
        : {}),
      ...(next() < 0.7 ? { poster: pick(URLS) } : {}),
    },
  };
}

function randomPlayback(next: () => number): VideoPlayback {
  return {
    paused: next() < 0.5,
    ended: next() < 0.1,
    autoplay: next() < 0.5,
    played: next() < 0.5 ? 0 : 1,
    readyState: Math.floor(next() * 5),
    held: next() < 0.3,
  };
}

/** No play, at most one load, a pause only right after it. */
function playbackIsSafe(effects: readonly VideoEffect[]): boolean {
  const loads = effects.filter((effect) => effect.type === "load").length;
  const types = effects.map((effect) => effect.type as string);
  const pause = types.indexOf("pause");
  const load = types.indexOf("load");
  return (
    !types.includes("play") &&
    loads <= 1 &&
    (load < 0 || load === types.length - 1 || (pause === load + 1 && pause === types.length - 1)) &&
    (pause < 0 || load >= 0)
  );
}

describe("invariants over random markup and renders", () => {
  test.each(Array.from({ length: 40 }, (_, index) => index + 1))(
    "seed %i: 100 renders keep every invariant",
    (seed) => {
      const next = random(seed);
      for (let n = 0; n < 100; n++) {
        const model = randomMarkup(next);
        const before = structuredClone(model);
        const playback = randomPlayback(next);
        const input = randomInput(next);
        const why = `seed ${seed}, render ${n}: ${JSON.stringify(input)} on ${JSON.stringify(before)}`;
        const plan = planVideoRender(model, playback, input);
        expect(playbackIsSafe(plan.effects), why).toBe(true);
        const recorded = apply(model, plan.effects);
        // Rendering the same again changes no URL, so it never loads twice.
        const again = planVideoRender(model, { ...playback, held: plan.held }, input);
        expect(
          again.effects.some((effect) => effect.type === "load"),
          why,
        ).toBe(false);
        // restore ∘ render is the markup it started from.
        const restored = restore(model, recorded, playback);
        expect(playbackIsSafe(restored), why).toBe(true);
        expect(model, why).toEqual(before);
        // The plan's held note: true only when it paused, false when the video was seen playing.
        if (plan.effects.some((effect) => effect.type === "pause")) expect(plan.held, why).toBe(true);
        if (!playback.paused) expect(plan.held, why).toBe(false);
      }
    },
  );
});
