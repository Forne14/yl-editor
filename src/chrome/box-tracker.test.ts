// @vitest-environment happy-dom
// The shared box tracking: when it asks for a measurement, and that it lets go. What the veils do with it is
// media-drop.test.ts's, the signs' part signs.test.ts's.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BoxTracker } from "./box-tracker.ts";

let frames: Map<number, FrameRequestCallback>;
let observed: Set<Element>;
let resized: () => void;
let measured: number;
let tracker: BoxTracker;
const boxes = () => [...document.querySelectorAll("p")];
const runFrames = () => {
  const pending = [...frames.values()];
  frames.clear();
  for (const frame of pending) frame(0);
};

beforeEach(() => {
  document.body.innerHTML = "<p></p><p></p>";
  frames = new Map();
  observed = new Set();
  measured = 0;
  let given = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set((given += 1), callback);
    return given;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => void frames.delete(id));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe(node: Element) {
        if (observed.has(node)) throw new Error("observed twice");
        observed.add(node);
      }
      unobserve(node: Element) {
        observed.delete(node);
      }
      disconnect() {
        observed.clear();
      }
    },
  );
  tracker = new BoxTracker(() => (measured += 1));
});

afterEach(() => {
  tracker.follow([]);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("a scroll in any container, a resize and a box's own change share one frame", () => {
  tracker.follow(boxes());
  expect(observed).toEqual(new Set([...boxes(), document.documentElement]));
  boxes()[0]?.dispatchEvent(new Event("scroll"));
  window.dispatchEvent(new Event("resize"));
  resized();
  expect(frames.size).toBe(1);
  runFrames();
  expect(measured).toBe(1);
});

test("following the same boxes again observes nothing twice; a dropped one is let go", () => {
  tracker.follow(boxes());
  tracker.follow(boxes());
  tracker.follow(boxes().slice(1));
  expect(observed).toEqual(new Set([boxes()[1], document.documentElement]));
});

test("with nothing to follow it holds no listener, observer or frame, and a late report asks for nothing", () => {
  tracker.schedule();
  expect(frames.size).toBe(0);
  tracker.follow(boxes());
  tracker.schedule();
  expect(frames.size).toBe(1);
  tracker.follow([]);
  expect(frames.size).toBe(0);
  expect(observed.size).toBe(0);
  window.dispatchEvent(new Event("scroll"));
  window.dispatchEvent(new Event("resize"));
  resized();
  expect(frames.size).toBe(0);
});
