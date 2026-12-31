// @vitest-environment happy-dom
// The "!" signs (#102, rule 13 of docs/specs/2026-12-102-field-markers-policy.md): which field wears one and where it
// goes, as tables over the pure functions, then one test per kind of effect. happy-dom has no layout, so the boxes here
// are given; real ones are e2e/publish-readiness.spec.ts's. Which mount events ask for a sync is readiness-marks.test.ts's.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { placeSign, Signs, wearsSign, type Box, type SignLayout } from "./signs.ts";

const box = (left: number, top: number, width: number, height: number): Box => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

describe("which field wears a sign", () => {
  test.each([
    ["missing something", "unready", false, false, true],
    ["showing its message", "unready", true, false, false],
    ["in a slide not on show", "unready", false, true, false],
    ["saving", "saving", false, false, false],
    ["failed", "failed", false, false, false],
    ["uploading", "uploading", false, false, false],
    ["ready to save", "ready", false, false, false],
    ["saved", "saved", false, false, false],
    ["undressed", undefined, false, false, false],
  ])("%s", (_name, shown, message, offSlide, wears) => {
    expect(wearsSign({ shown, message, offSlide })).toBe(wears);
  });
});

describe("where a sign goes", () => {
  const layout = (over: Partial<SignLayout>): SignLayout => ({
    field: box(100, 200, 300, 40),
    size: { width: 20, height: 20 },
    window: { width: 800, height: 600 },
    covers: [],
    ...over,
  });
  test.each<[string, Partial<SignLayout>, { left: number; top: number } | undefined]>([
    ["centred on the field's top right corner", {}, { left: 390, top: 190 }],
    ["no box", { field: undefined }, undefined],
    ["a box with no height", { field: box(100, 200, 300, 0) }, undefined],
    ["a full-bleed field: inside the right side", { field: box(0, 200, 800, 40) }, { left: 780, top: 190 }],
    ["a sliver at the left: inside the left side", { field: box(-296, 200, 300, 40) }, { left: 0, top: 190 }],
    ["a field at the window's top: inside it", { field: box(100, 0, 300, 40) }, { left: 390, top: 0 }],
    ["a corner at the window's bottom: inside it", { field: box(100, 595, 300, 40) }, { left: 390, top: 580 }],
    ["a side rounded past the window's by a fraction", { field: box(0, 200, 800.4, 40) }, { left: 780, top: 190 }],
    ["the corner past the right side", { field: box(600, 200, 300, 40) }, undefined],
    ["the corner past the left side", { field: box(-400, 200, 300, 40) }, undefined],
    ["the corner above the window, the field still in view", { field: box(100, -10, 300, 40) }, undefined],
    ["the corner below the window", { field: box(100, 610, 300, 40) }, undefined],
    ["over a showing toolbar", { covers: [box(300, 150, 95, 44)] }, undefined],
    ["touching a toolbar's edge", { covers: [box(300, 146, 100, 44)] }, { left: 390, top: 190 }],
    [
      "over a toolbar only once held inside the window",
      { field: box(0, 200, 800, 40), covers: [box(740, 180, 45, 44)] },
      undefined,
    ],
  ])("%s", (_name, over, place) => {
    expect(placeSign(layout(over))).toEqual(place);
  });
});

describe("the signs on the page", () => {
  let frames: FrameRequestCallback[];
  let signs: Signs;
  let placedBadge: number;
  let observed: Set<Element>;
  const at = (id: string) => document.getElementById(id) as HTMLElement;
  const give = (node: Element, rect: Box) => {
    node.getBoundingClientRect = () =>
      new DOMRect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top) as DOMRect;
    node.getClientRects = () => [node.getBoundingClientRect()] as unknown as DOMRectList;
  };
  const runFrames = () => {
    const pending = frames;
    frames = [];
    for (const frame of pending) frame(0);
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const sign = (id: string) => signs.shown.get(at(id)) as HTMLElement;
  const left = (id: string) => (sign(id).hidden ? null : sign(id).style.getPropertyValue("--cms-sign-left"));

  beforeEach(() => {
    document.body.innerHTML = `<div class="cms-root" id="chrome"></div>
      <main id="page"><p id="a"></p><p id="b"></p>
        <div class="cms-item" id="item"><div class="cms-root cms-item__tools" id="tools" style="pointer-events: none"></div></div>
      </main>`;
    frames = [];
    placedBadge = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => (frames = []));
    observed = new Set();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = (node: Element) => void observed.add(node);
        unobserve = (node: Element) => void observed.delete(node);
        disconnect = () => observed.clear();
      },
    );
    give(at("a"), box(10, 100, 200, 40));
    give(at("b"), box(10, 300, 300, 40));
    give(at("tools"), box(190, 80, 100, 44));
    signs = new Signs(at("chrome"), at("page"), () => (placedBadge += 1));
  });
  afterEach(() => {
    signs.destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("one aria-hidden node per field in the chrome's root, nothing in host markup, placed by custom properties", () => {
    const before = at("page").outerHTML;
    signs.sync([at("a"), at("b")], [at("a"), at("b")]);
    signs.sync([at("a"), at("b")], [at("a"), at("b")]);
    runFrames();
    const nodes = [...document.querySelectorAll<HTMLElement>("#chrome > .cms-sign")];
    expect(nodes.map((node) => [node.textContent, node.getAttribute("aria-hidden")])).toEqual([
      ["!", "true"],
      ["!", "true"],
    ]);
    expect([left("a"), left("b")]).toEqual(["210px", "310px"]);
    const set = (sign("a").getAttribute("style") ?? "").split(";").flatMap((rule) => rule.split(":")[0]?.trim() || []);
    expect(set.sort()).toEqual(["--cms-sign-left", "--cms-sign-top"]);
    expect(at("page").outerHTML).toBe(before);
  });

  test("the set is exact: a field that leaves it loses its node, one that stays keeps its own", () => {
    signs.sync([at("a"), at("b")], [at("a"), at("b")]);
    const kept = sign("b");
    signs.sync([at("b")], [at("a"), at("b")]);
    expect([...signs.shown]).toEqual([[at("b"), kept]]);
    expect(document.querySelectorAll(".cms-sign")).toHaveLength(1);
  });

  test("a followed box re-places the badge in the same frame, before the signs, also with no sign up", () => {
    signs.sync([], [at("a")]);
    runFrames();
    expect(placedBadge).toBe(1);
    window.dispatchEvent(new Event("scroll"));
    runFrames();
    expect(placedBadge).toBe(2);
    expect(frames).toHaveLength(0);
  });

  test("a sign hides while an item's toolbar shows over it, and is back once it hides", async () => {
    signs.sync([at("a"), at("b")], [at("a"), at("b")]);
    runFrames();
    expect(left("a")).toBe("210px");
    at("tools").style.pointerEvents = "auto";
    at("item").setAttribute("data-cms-active", "");
    await flush();
    runFrames();
    expect([left("a"), left("b")]).toEqual([null, "310px"]);
    at("tools").style.pointerEvents = "none";
    at("item").removeAttribute("data-cms-active");
    await flush();
    runFrames();
    expect(left("a")).toBe("210px");
  });

  test("an element moved in the page asks for a measurement; the chrome's own writes never do", async () => {
    signs.sync([at("a")], [at("a")]);
    runFrames();
    await flush();
    at("page").append(at("a"));
    await flush();
    expect(frames).toHaveLength(1);
    runFrames();
    // The whole body as the root: the badge's text is written in the chrome's root at every frame.
    signs.destroy();
    signs = new Signs(at("chrome"), document.body, () => (at("chrome").dataset.said = at("chrome").textContent ?? ""));
    signs.sync([at("a")], [at("a")]);
    await flush();
    runFrames();
    at("chrome").append("said");
    await flush();
    expect(frames).toHaveLength(0);
  });

  test("a field seen as its image is placed from the image, also one a render put there since", () => {
    at("page").insertAdjacentHTML(
      "beforeend",
      `<span id="c" data-edit-field="k:c" data-edit-type="media" style="display: inline"><img id="old"></span>`,
    );
    give(at("c"), box(0, 0, 5, 5));
    give(at("old"), box(10, 100, 400, 200));
    signs.sync([at("c")], [at("c")]);
    runFrames();
    expect(left("c")).toBe("410px");
    at("c").innerHTML = `<img id="new">`;
    give(at("new"), box(10, 100, 500, 200));
    signs.remeasure();
    runFrames();
    expect(left("c")).toBe("510px");
    // The new image is followed from now on, the old one no more.
    expect(observed).toEqual(new Set([at("new"), document.documentElement]));
  });

  test("destroy removes the nodes and everything that listens", async () => {
    signs.sync([at("a")], [at("a")]);
    signs.destroy();
    expect(document.querySelectorAll(".cms-sign")).toHaveLength(0);
    frames = [];
    window.dispatchEvent(new Event("scroll"));
    at("item").setAttribute("data-cms-active", "");
    await flush();
    signs.remeasure();
    expect(frames).toHaveLength(0);
  });
});
