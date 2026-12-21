// The video preview's rules (#90, option A as ruled: docs/specs/2026-12-90-video-media-policy.md, M17, M18, M22-M24):
// one named row per cell of the table at the top of media-video-core.ts, then a property test over random event
// sequences against its invariants. Pure: no DOM. media-widget.test.ts proves the shell carries the effects out.
import { describe, expect, test } from "vitest";
import {
  initialPreview,
  previewMode,
  previewStep,
  previewView,
  type PreviewEffect,
  type PreviewEvent,
  type PreviewInputs,
  type PreviewState,
} from "./media-video-core.ts";

const HOVER: PreviewInputs = { canHover: true, reducedMotion: false };
const TOUCH: PreviewInputs = { canHover: false, reducedMotion: false };
const REDUCED: PreviewInputs = { canHover: true, reducedMotion: true };

/** A preview at rest in `inputs`, with `over` on top: built by hand, so each row names only what it needs. */
const at = (over: Partial<PreviewState> = {}, inputs: PreviewInputs = HOVER): PreviewState => ({
  ...inputs,
  forcedButton: false,
  hover: false,
  focus: false,
  pressed: false,
  userPaused: false,
  armed: false,
  playing: false,
  generation: 0,
  live: null,
  failed: false,
  closed: false,
  ...over,
});

/** Playing under the pointer: generation 1 live. */
const HOVERING = at({ hover: true, playing: true, generation: 1, live: 1 });
const MOUSE_ENTER: PreviewEvent = { type: "pointerenter", pointerType: "mouse", buttons: 0 };
const MOUSE_LEAVE: PreviewEvent = { type: "pointerleave", pointerType: "mouse" };
const KEY_FOCUS: PreviewEvent = { type: "focus", via: "keyboard" };
const PRESS: PreviewEvent = { type: "press" };
const STOP: PreviewEffect = { type: "stop" };
const play = (generation: number): PreviewEffect => ({ type: "play", generation });

describe("initialPreview and the mode", () => {
  test.each([
    ["hover-capable, motion allowed: hover mode, the Hover to play chip", HOVER, "hover", "play"],
    ["no hover (touch): button mode, the Tap to play chip", TOUCH, "button", "tap"],
    ["reduced motion: button mode, no chip", REDUCED, "button", null],
    ["reduced motion with no hover: button mode, no chip", { canHover: false, reducedMotion: true }, "button", null],
  ] as const)("%s", (_name, inputs, mode, chip) => {
    const state = initialPreview(inputs);
    expect(state).toEqual(at({}, inputs));
    expect(previewMode(state)).toBe(mode);
    expect(previewView(state)).toEqual({ playing: false, chip });
  });

  test("a NotAllowedError switch is button mode with no chip, whatever the inputs", () => {
    const state = at({ forcedButton: true });
    expect(previewMode(state)).toBe("button");
    expect(previewView(state)).toEqual({ playing: false, chip: null });
  });

  test("the chip goes while it plays; the control shows pause", () => {
    expect(previewView(HOVERING)).toEqual({ playing: true, chip: null });
    expect(previewView(at({ pressed: true, playing: true, generation: 1 }, TOUCH))).toEqual({
      playing: true,
      chip: null,
    });
  });
});

interface Row {
  name: string;
  from: PreviewState;
  event: PreviewEvent;
  to: Partial<PreviewState>;
  effects: PreviewEffect[];
}

const ROWS: Row[] = [
  // Hover mode: pointer
  {
    name: "hover: a mouse enter plays",
    from: at(),
    event: MOUSE_ENTER,
    to: { hover: true, playing: true, generation: 1, live: 1 },
    effects: [play(1)],
  },
  {
    name: "hover: a pen enter plays",
    from: at(),
    event: { type: "pointerenter", pointerType: "pen", buttons: 0 },
    to: { hover: true, playing: true },
    effects: [play(1)],
  },
  {
    name: "M18: a touch enter never plays",
    from: at(),
    event: { type: "pointerenter", pointerType: "touch", buttons: 0 },
    to: { hover: false, playing: false },
    effects: [],
  },
  {
    name: "M18: an enter with a button down never plays",
    from: at(),
    event: { type: "pointerenter", pointerType: "mouse", buttons: 1 },
    to: { hover: false, playing: false },
    effects: [],
  },
  {
    name: "hover: leaving stops",
    from: HOVERING,
    event: MOUSE_LEAVE,
    to: { hover: false, playing: false, generation: 2, live: null },
    effects: [STOP],
  },
  {
    name: "M17: leaving with keyboard focus kept plays on",
    from: { ...HOVERING, focus: true },
    event: MOUSE_LEAVE,
    to: { hover: false, playing: true, live: 1 },
    effects: [],
  },
  {
    name: "a touch leave (after a tap) changes nothing",
    from: { ...HOVERING, hover: false, pressed: true },
    event: { type: "pointerleave", pointerType: "touch" },
    to: { pressed: true, playing: true },
    effects: [],
  },
  // Hover mode: focus
  {
    name: "hover: keyboard focus on the control plays",
    from: at(),
    event: KEY_FOCUS,
    to: { focus: true, playing: true, generation: 1, live: 1 },
    effects: [play(1)],
  },
  {
    name: "M18: a focus between pointerdown and its press is not a trigger",
    from: at({ armed: true }),
    event: KEY_FOCUS,
    to: { focus: false, playing: false, armed: true },
    effects: [],
  },
  {
    name: "M18: a pointer's focus is not a trigger",
    from: at(),
    event: { type: "focus", via: "pointer" },
    to: { focus: false, playing: false },
    effects: [],
  },
  {
    name: "M18, M24: a script's focus (or window activation) is not a trigger",
    from: at(),
    event: { type: "focus", via: "script" },
    to: { focus: false, playing: false },
    effects: [],
  },
  {
    name: "hover: pointerdown arms, so the focus that follows is the pointer's",
    from: at(),
    event: { type: "pointerdown" },
    to: { armed: true },
    effects: [],
  },
  {
    name: "hover: blur stops",
    from: at({ focus: true, playing: true, generation: 1, live: 1 }),
    event: { type: "blur" },
    to: { focus: false, playing: false, generation: 2, live: null },
    effects: [STOP],
  },
  {
    name: "M17: blur with the pointer still over plays on",
    from: { ...HOVERING, focus: true },
    event: { type: "blur" },
    to: { focus: false, playing: true },
    effects: [],
  },
  // Hover mode: the pause control, M17
  {
    name: "M17: a press while playing pauses and holds it",
    from: HOVERING,
    event: PRESS,
    to: { userPaused: true, playing: false, generation: 2, live: null },
    effects: [STOP],
  },
  {
    name: "M17: hover and focus, paused by the owner: nothing plays",
    from: at({ hover: true, userPaused: true }),
    event: KEY_FOCUS,
    to: { focus: true, userPaused: true, playing: false },
    effects: [],
  },
  {
    name: "M17: focus, paused by the owner, an enter: nothing plays",
    from: at({ focus: true, userPaused: true }),
    event: MOUSE_ENTER,
    to: { hover: true, userPaused: true, playing: false },
    effects: [],
  },
  {
    name: "M17: leaving with focus kept keeps the pause",
    from: at({ hover: true, focus: true, userPaused: true }),
    event: MOUSE_LEAVE,
    to: { hover: false, userPaused: true },
    effects: [],
  },
  {
    name: "M17: leaving with no focus clears the pause, still stopped",
    from: at({ hover: true, userPaused: true }),
    event: MOUSE_LEAVE,
    to: { hover: false, userPaused: false, playing: false },
    effects: [],
  },
  {
    name: "M17: blur with the pointer over keeps the pause",
    from: at({ hover: true, focus: true, userPaused: true }),
    event: { type: "blur" },
    to: { focus: false, userPaused: true },
    effects: [],
  },
  {
    name: "M17: blur with no pointer clears the pause",
    from: at({ focus: true, userPaused: true }),
    event: { type: "blur" },
    to: { focus: false, userPaused: false, playing: false },
    effects: [],
  },
  {
    name: "M17: a press while paused plays again",
    from: at({ hover: true, userPaused: true, generation: 2 }),
    event: PRESS,
    to: { userPaused: false, pressed: true, playing: true, generation: 3, live: 3 },
    effects: [play(3)],
  },
  {
    name: "hover: a tap (no hover, no focus) plays, as in button mode",
    from: at(),
    event: PRESS,
    to: { pressed: true, playing: true, generation: 1 },
    effects: [play(1)],
  },
  {
    name: "hover: a press disarms",
    from: at({ armed: true, hover: true, playing: true, generation: 1, live: 1 }),
    event: PRESS,
    to: { armed: false, userPaused: true },
    effects: [STOP],
  },
  {
    name: "hover: a tap-played preview stops when the mouse leaves with no focus",
    from: at({ hover: true, pressed: true, playing: true, generation: 1, live: 1 }),
    event: MOUSE_LEAVE,
    to: { pressed: false, playing: false },
    effects: [STOP],
  },
  // Button mode
  {
    name: "button: an enter plays nothing",
    from: at({}, TOUCH),
    event: MOUSE_ENTER,
    to: { playing: false },
    effects: [],
  },
  {
    name: "button: keyboard focus plays nothing",
    from: at({}, REDUCED),
    event: KEY_FOCUS,
    to: { playing: false },
    effects: [],
  },
  {
    name: "button: a press plays",
    from: at({}, REDUCED),
    event: PRESS,
    to: { pressed: true, playing: true, generation: 1, live: 1 },
    effects: [play(1)],
  },
  {
    name: "button: a press while playing pauses",
    from: at({ pressed: true, playing: true, generation: 1, live: 1 }, REDUCED),
    event: PRESS,
    to: { pressed: false, playing: false, userPaused: false, generation: 2 },
    effects: [STOP],
  },
  {
    name: "button: leaving doesn't stop what the owner started",
    from: at({ hover: true, pressed: true, playing: true, generation: 1 }, REDUCED),
    event: MOUSE_LEAVE,
    to: { playing: true },
    effects: [],
  },
  {
    name: "M24: button: blur doesn't stop",
    from: at({ focus: false, pressed: true, playing: true, generation: 1 }, TOUCH),
    event: { type: "blur" },
    to: { playing: true },
    effects: [],
  },
  // Promises, M22
  {
    name: "the live play() resolving clears it",
    from: HOVERING,
    event: { type: "played", generation: 1 },
    to: { live: null, playing: true },
    effects: [],
  },
  {
    name: "a play() that isn't the newest resolving changes nothing",
    from: { ...HOVERING, generation: 3, live: 3 },
    event: { type: "played", generation: 1 },
    to: { live: 3 },
    effects: [],
  },
  {
    name: "M22: an AbortError changes nothing but the bookkeeping",
    from: HOVERING,
    event: { type: "playFailed", generation: 1, name: "AbortError" },
    to: { live: null, playing: true, userPaused: false },
    effects: [],
  },
  {
    name: "a rejection that isn't the newest changes nothing",
    from: { ...HOVERING, generation: 3, live: 3 },
    event: { type: "playFailed", generation: 1, name: "NotAllowedError" },
    to: { live: 3, forcedButton: false, playing: true },
    effects: [],
  },
  {
    name: "a rejection after a stop changes nothing",
    from: at({ generation: 2 }),
    event: { type: "playFailed", generation: 1, name: "NotSupportedError" },
    to: { generation: 2, userPaused: false },
    effects: [],
  },
  {
    name: "NotAllowedError: the control goes back to play and the preview to button mode",
    from: { ...HOVERING, focus: true },
    event: { type: "playFailed", generation: 1, name: "NotAllowedError" },
    to: {
      forcedButton: true,
      playing: false,
      live: null,
      hover: false,
      focus: false,
      userPaused: false,
      generation: 2,
    },
    effects: [STOP],
  },
  {
    name: "M22: another rejection puts the control back to play, held until hover and focus leave",
    from: HOVERING,
    event: { type: "playFailed", generation: 1, name: "NotSupportedError" },
    to: { playing: false, userPaused: true, live: null, generation: 2 },
    effects: [STOP],
  },
  {
    name: "M22: another rejection in button mode puts the control back to play",
    from: at({ pressed: true, playing: true, generation: 1, live: 1 }, TOUCH),
    event: { type: "playFailed", generation: 1, name: "NotSupportedError" },
    to: { pressed: false, playing: false, generation: 2 },
    effects: [STOP],
  },
  // Mode changes, M24
  {
    name: "M24: reduced motion turning on stops and clears",
    from: { ...HOVERING, userPaused: false, focus: true },
    event: { type: "inputs", ...REDUCED },
    to: { reducedMotion: true, playing: false, hover: false, focus: false, generation: 2 },
    effects: [STOP],
  },
  {
    name: "M24: reduced motion turning off stops a press-played loop",
    from: at({ pressed: true, playing: true, generation: 1, live: 1 }, REDUCED),
    event: { type: "inputs", ...HOVER },
    to: { reducedMotion: false, pressed: false, playing: false },
    effects: [STOP],
  },
  {
    name: "M24: (hover: hover) changing stops",
    from: HOVERING,
    event: { type: "inputs", ...TOUCH },
    to: { canHover: false, playing: false, hover: false },
    effects: [STOP],
  },
  {
    name: "M24: a mode change at rest clears the owner's pause",
    from: at({ hover: true, userPaused: true }),
    event: { type: "inputs", ...REDUCED },
    to: { userPaused: false, hover: false, playing: false },
    effects: [],
  },
  {
    name: "the same inputs again change nothing",
    from: HOVERING,
    event: { type: "inputs", ...HOVER },
    to: { playing: true, hover: true, generation: 1 },
    effects: [],
  },
  // Hidden tab
  {
    name: "M24: a hidden tab stops and forgets the pointer and focus",
    from: { ...HOVERING, focus: true },
    event: { type: "hidden" },
    to: { playing: false, hover: false, focus: false, generation: 2 },
    effects: [STOP],
  },
  {
    name: "a hidden tab at rest does nothing",
    from: at(),
    event: { type: "hidden" },
    to: { playing: false, generation: 0 },
    effects: [],
  },
  // Error
  {
    name: "an error fails the preview, tiles it and invalidates the live play()",
    from: HOVERING,
    event: { type: "error" },
    to: { failed: true, playing: false, live: null, generation: 2 },
    effects: [{ type: "fail" }],
  },
  {
    name: "a failed preview never plays",
    from: at({ failed: true }),
    event: PRESS,
    to: { playing: false, pressed: false },
    effects: [],
  },
  {
    name: "a second error does nothing more",
    from: at({ failed: true, generation: 2 }),
    event: { type: "error" },
    to: { failed: true, generation: 2 },
    effects: [],
  },
  // Close, M22
  {
    name: "M22: close while playing tears down once",
    from: HOVERING,
    event: { type: "close" },
    to: { closed: true, playing: false, live: null, generation: 2 },
    effects: [{ type: "teardown" }],
  },
  {
    name: "M22: close at rest tears down",
    from: at(),
    event: { type: "close" },
    to: { closed: true, generation: 1 },
    effects: [{ type: "teardown" }],
  },
  {
    name: "M22: nothing after close",
    from: at({ closed: true, generation: 1 }),
    event: MOUSE_ENTER,
    to: { closed: true, hover: false, playing: false, generation: 1 },
    effects: [],
  },
  {
    name: "M22: close after a failure still tears down",
    from: at({ failed: true, generation: 2 }),
    event: { type: "close" },
    to: { closed: true },
    effects: [{ type: "teardown" }],
  },
];

describe("the preview table", () => {
  test.each(ROWS.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    const { state, effects } = previewStep(row.from, row.event);
    expect(state).toMatchObject(row.to);
    expect(effects).toEqual(row.effects);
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

const POINTERS = ["mouse", "pen", "touch"];
const REJECTIONS = ["AbortError", "NotAllowedError", "NotSupportedError"];

function randomEvent(next: () => number, state: PreviewState, outstanding: number[]): PreviewEvent {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  // A settled promise names a generation a play effect gave (or a made-up one), so stale results come up.
  const generation = () =>
    outstanding.length > 0 && next() < 0.8 ? pick(outstanding) : Math.floor(next() * (state.generation + 2));
  const kinds = [
    () => ({ type: "pointerenter", pointerType: pick(POINTERS), buttons: next() < 0.2 ? 1 : 0 }),
    () => ({ type: "pointerleave", pointerType: pick(POINTERS) }),
    () => ({ type: "pointerdown" }),
    () => ({ type: "focus", via: pick(["keyboard", "pointer", "script"] as const) }),
    () => ({ type: "blur" }),
    () => ({ type: "press" }),
    () => ({ type: "press" }),
    () => ({ type: "played", generation: generation() }),
    () => ({ type: "playFailed", generation: generation(), name: pick(REJECTIONS) }),
    () => ({ type: "inputs", canHover: next() < 0.7, reducedMotion: next() < 0.3 }),
    () => ({ type: "hidden" }),
    () => ({ type: "error" }),
    () => ({ type: "close" }),
  ] as const;
  // Close and error are rare, so sequences get long enough to matter.
  const weights = kinds.map((_, index) => (index >= kinds.length - 2 ? 0.2 : 1));
  let roll = next() * weights.reduce((sum, weight) => sum + weight, 0);
  for (const [index, kind] of kinds.entries()) {
    roll -= weights[index] ?? 0;
    if (roll <= 0) return kind() as PreviewEvent;
  }
  return { type: "press" };
}

describe("invariants over random event sequences", () => {
  test.each(Array.from({ length: 40 }, (_, seed) => seed + 1))("seed %i: 200 events keep every invariant", (seed) => {
    const next = random(seed);
    const inputs = { canHover: next() < 0.7, reducedMotion: next() < 0.3 };
    let state = initialPreview(inputs);
    /** Generations whose play() the shell would have running now: played and not stopped or settled since. */
    let running: number[] = [];
    let closedAt = -1;
    let failed = false;
    for (let n = 0; n < 200; n += 1) {
      const event = randomEvent(next, state, running);
      const before = state;
      const step = previewStep(state, event);
      state = step.state;
      const why = `seed ${seed}, event ${n}: ${JSON.stringify(event)} from ${JSON.stringify(before)}`;

      for (const effect of step.effects) {
        if (effect.type === "play") running.push(effect.generation);
        else running = [];
      }
      if (event.type === "played" || event.type === "playFailed")
        running = running.filter((generation) => generation !== event.generation);

      // At most one live play() generation, and it is the core's live one.
      expect(running.length, why).toBeLessThanOrEqual(1);
      if (state.live !== null) expect(state.live, why).toBe(state.generation);
      if (state.live !== null) expect(state.playing, why).toBe(true);
      // At most one play or stop per step.
      expect(
        step.effects.filter((effect) => effect.type === "play" || effect.type === "stop").length,
        why,
      ).toBeLessThanOrEqual(1);
      // Never plays while the owner paused it.
      if (state.userPaused) expect(state.playing, why).toBe(false);
      expect(step.effects.some((effect) => effect.type === "play") && state.userPaused, why).toBe(false);
      // Stopped after close, a hidden tab, reduced motion turning on.
      if (event.type === "close" || event.type === "hidden") expect(state.playing, why).toBe(false);
      if (event.type === "inputs" && event.reducedMotion && !before.reducedMotion)
        expect(state.playing, why).toBe(false);
      // Nothing after close; nothing plays after an error.
      if (closedAt >= 0) expect(step.effects, why).toEqual([]);
      if (failed) expect(state.playing, why).toBe(false);
      if (state.closed && closedAt < 0) closedAt = n;
      if (state.failed) failed = true;
      // The view follows the state: the chip goes while it plays.
      if (state.playing) expect(previewView(state).chip, why).toBeNull();
    }
  });
});
