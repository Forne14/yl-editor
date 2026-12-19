// A keyed list on a stacked, clipped, full-bleed host, in a real browser (#83). `/?edit=1&stack=1` renders `pages/stack`
// (`stack`, five slides) as a hero: one `overflow: hidden` box the width of the window, the slides stacked in it, the
// list declared `layout: "stack"` (docs/specs/2026-12-83-stacked-lists-policy.md, board option A1 with T1, D3 and the fade
// cue). The chrome draws one frame on the list's box clamped inside the clip, the window and the bar, the tag inside it
// at its top inline end, and one strip: a chip per slide, Add, Undo and the current slide's tools.
//
// One test per screen size, each walking the whole story: every slide reachable, reorder, add, remove and undo, the
// frame, the tag and the strip whole (hit-tested), the keyboard, and, on the phone, touch taps. Chrome tests run in
// happy-dom (list-stack.test.ts); only here are geometry, focus order and touch proven.
import AxeBuilder from "@axe-core/playwright";
import { FIREFOX_AXE_SEGFAULT, WCAG_TAGS } from "./chrome-states.ts";
import { expect, test, type Demo } from "./fixtures.ts";
import type { Locator, Page } from "@playwright/test";

const STACK = "pages/stack";
const SLIDES = ["Salt flats", "Harbour", "Kiln room", "Market", "Lisbon"];

const list = (page: Page) => page.locator("#hero-list");
const strip = (page: Page) => list(page).locator(":scope > .cms-list__index");
const chips = (page: Page) => strip(page).locator(".cms-list__chip");
const slides = (page: Page) => list(page).locator(".stack-hero__slide");
const tool = (page: Page, name: string) => strip(page).getByRole("button", { name, exact: true });

async function titles(demo: Demo): Promise<string[] | undefined> {
  const draft = (await demo.readDoc(STACK))?.draft as { stack?: { title: string }[] } | undefined;
  return draft?.stack?.map((slide) => slide.title);
}

/** Press a control the way the test's device does: a tap on the phone, a click on the desktop. */
async function press(node: Locator, phone: boolean): Promise<void> {
  if (phone) await node.tap();
  else await node.click();
}

/** Whether the frame, the tag and the strip are whole: on the page, inside the hero, above the bar, hit-testable. */
async function expectWhole(page: Page): Promise<void> {
  // The chrome paints once per frame: let the last write's paint land before the boxes are read.
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  const found = await page.evaluate(() => {
    const hero = document.querySelector(".stack-hero")?.getBoundingClientRect();
    const host = document.querySelector("#hero-list");
    const stripNode = host?.querySelector(":scope > .cms-list__index");
    const frame = host?.querySelector(":scope > .cms-list__frame")?.getBoundingClientRect();
    const tag = host?.querySelector(".cms-list__tag")?.getBoundingClientRect();
    const bar = document.querySelector(".cms-bar")?.getBoundingClientRect();
    if (!hero || !stripNode || !frame || !tag || !bar) return undefined;
    const box = stripNode.getBoundingClientRect();
    // Every button the strip shows now lies inside it (T1: the open tools and Close actions fit the strip, never spill
    // past it into the host's clip, where a tap or a focus would scroll the clip). Chips scroll in their own row (R5).
    const spilled = [...stripNode.querySelectorAll("button")]
      .filter((node) => !node.closest(".cms-list__chips"))
      .map((node) => ({
        name: node.getAttribute("aria-label") ?? node.textContent ?? "",
        r: node.getBoundingClientRect(),
      }))
      .filter(({ r }) => r.width > 0 && r.height > 0)
      .filter(
        ({ r }) => r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1,
      )
      .map(({ name }) => name);
    // Inset past the rounded corners: a corner pixel isn't part of the box a pointer hits.
    const inset = 8;
    const points = [
      [box.left + inset, box.top + inset],
      [box.right - inset, box.top + inset],
      [box.left + inset, box.bottom - inset],
      [box.right - inset, box.bottom - inset],
      [(box.left + box.right) / 2, (box.top + box.bottom) / 2],
    ] as const;
    return {
      spilled,
      hits: points.map(([x, y]) => stripNode.contains(document.elementFromPoint(x, y))),
      strip: { l: box.left, t: box.top, r: box.right, b: box.bottom },
      frame: { l: frame.left, t: frame.top, r: frame.right, b: frame.bottom },
      tag: { l: tag.left, t: tag.top, r: tag.right, b: tag.bottom },
      hero: { l: hero.left, t: hero.top, r: hero.right, b: hero.bottom },
      bar: { l: bar.left, t: bar.top, r: bar.right, b: bar.bottom },
      width: window.innerWidth,
      height: window.innerHeight,
    };
  });
  expect(found, "frame, tag, strip and bar are all on the page").toBeDefined();
  if (!found) return;
  const slack = 1;
  expect(found.spilled, "no button of the strip spills past it").toEqual([]);
  expect(found.hits, "every corner and the centre of the strip hits the strip").toEqual([true, true, true, true, true]);
  // The frame is inside the window and the hero's clip, and above the bar.
  expect(found.frame.l).toBeGreaterThanOrEqual(Math.max(0, found.hero.l) - slack);
  expect(found.frame.t).toBeGreaterThanOrEqual(Math.max(0, found.hero.t) - slack);
  expect(found.frame.r).toBeLessThanOrEqual(Math.min(found.width, found.hero.r) + slack);
  expect(found.frame.b).toBeLessThanOrEqual(Math.min(found.height, found.hero.b) + slack);
  expect(found.frame.b).toBeLessThanOrEqual(found.bar.t + slack);
  // The tag is inside the frame, near its top, and clear of the strip.
  expect(found.tag.l).toBeGreaterThanOrEqual(found.frame.l - slack);
  expect(found.tag.r).toBeLessThanOrEqual(found.frame.r + slack);
  expect(found.tag.t).toBeGreaterThanOrEqual(found.frame.t - slack);
  expect(found.tag.t - found.frame.t).toBeLessThan(found.tag.b - found.tag.t + 24);
  const apart =
    found.tag.b <= found.strip.t ||
    found.strip.b <= found.tag.t ||
    found.tag.r <= found.strip.l ||
    found.strip.r <= found.tag.l;
  expect(apart, "the tag never meets the strip").toBe(true);
  // The strip is inside the frame and above the bar.
  expect(found.strip.l).toBeGreaterThanOrEqual(found.frame.l - slack);
  expect(found.strip.r).toBeLessThanOrEqual(found.frame.r + slack);
  expect(found.strip.t).toBeGreaterThanOrEqual(found.frame.t - slack);
  expect(found.strip.b).toBeLessThanOrEqual(found.frame.b + slack);
  expect(found.strip.b).toBeLessThanOrEqual(found.bar.t + slack);
  await expectPaintedOnTop(page);
}

/**
 * The frame and the tag paint above the current slide, not merely have a box (code review round 2 finding 1): in a
 * stack the frame is inset inside the items, so under an opaque slide it is not seen at all. Both take no pointer
 * (`pointer-events: none`), which hit testing skips, so they take it for the probe only (CSSOM, which CSP allows) and
 * give it back. Then `elementsFromPoint` lists what paints at a point, topmost first.
 */
async function expectPaintedOnTop(page: Page): Promise<void> {
  const top = await page.evaluate(() => {
    const host = document.querySelector("#hero-list");
    const frame = host?.querySelector<HTMLElement>(":scope > .cms-list__frame");
    const tag = frame?.querySelector<HTMLElement>(".cms-list__tag");
    if (!frame || !tag) return undefined;
    const describe = (node: Element | undefined) =>
      node ? `${node.tagName.toLowerCase()}.${[...node.classList].join(".")}` : "nothing";
    frame.style.setProperty("pointer-events", "auto");
    tag.style.setProperty("pointer-events", "auto");
    try {
      const f = frame.getBoundingClientRect();
      const t = tag.getBoundingClientRect();
      const border = Number.parseFloat(getComputedStyle(frame).borderLeftWidth) || 1;
      // The middle of the frame's left edge (on its dashed border), and the tag's centre.
      const edge = document.elementsFromPoint(f.left + border / 2, (f.top + f.bottom) / 2)[0];
      const centre = document.elementsFromPoint((t.left + t.right) / 2, (t.top + t.bottom) / 2)[0];
      return {
        edge: { on: edge === frame, is: describe(edge) },
        centre: { on: centre !== undefined && tag.contains(centre), is: describe(centre) },
      };
    } finally {
      frame.style.removeProperty("pointer-events");
      tag.style.removeProperty("pointer-events");
    }
  });
  expect(top, "the frame and its tag are on the page").toBeDefined();
  expect(top?.edge.on, `the frame's edge paints on top, not ${top?.edge.is}`).toBe(true);
  expect(top?.centre.on, `the tag paints on top, not ${top?.centre.is}`).toBe(true);
}

/**
 * axe over the host list as the chrome dresses it, not only the chrome's own nodes: what the chrome appends to a host
 * `ul` must keep it a valid list (code review round 5 finding 1, axe `list`). Firefox is skipped (FIREFOX_AXE_SEGFAULT).
 */
async function expectListAxe(page: Page, browserName: string): Promise<void> {
  if (browserName === "firefox") {
    test.info().annotations.push({ type: "axe skipped", description: FIREFOX_AXE_SEGFAULT });
    return;
  }
  const { violations } = await new AxeBuilder({ page })
    .setLegacyMode()
    .withTags(WCAG_TAGS)
    .include("#hero-list")
    .analyze();
  const found = violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id} on ${node.target.join(" ")}: ${violation.help}`),
  );
  expect(found).toEqual([]);
}

/** Exactly one slide shows: the one at `index`. */
async function expectShowing(page: Page, index: number, name: string): Promise<void> {
  await expect(chips(page).nth(index)).toHaveAttribute("aria-current", "true");
  await expect(chips(page).nth(index)).toContainText(name);
  const count = await slides(page).count();
  for (let at = 0; at < count; at += 1) {
    if (at === index) await expect(slides(page).nth(at)).toBeVisible();
    else await expect(slides(page).nth(at)).toBeHidden();
  }
}

/** The tools the phone keeps behind the current chip's more button (T1); the desktop strip shows them at rest. */
async function openTools(page: Page, phone: boolean): Promise<void> {
  if (!phone) return;
  if (
    await strip(page)
      .getAttribute("data-tools-open")
      .then((value) => value !== null)
  )
    return;
  await press(strip(page).locator(".cms-list__more"), true);
  await expect(strip(page)).toHaveAttribute("data-tools-open", "");
}

async function closeTools(page: Page, phone: boolean): Promise<void> {
  if (!phone) return;
  if (
    await strip(page)
      .getAttribute("data-tools-open")
      .then((value) => value === null)
  )
    return;
  await press(tool(page, "Close actions"), true);
  await expect(strip(page)).not.toHaveAttribute("data-tools-open", "");
}

async function story(page: Page, demo: Demo, phone: boolean, browserName: string): Promise<void> {
  await demo.openEditor({ extra: "&stack=1" });
  await expect(strip(page)).toBeVisible();
  await expect(chips(page)).toHaveCount(5);
  await page.locator(".stack-hero").scrollIntoViewIfNeeded();
  if (phone) await expect(strip(page)).toHaveAttribute("data-compact", "");
  else await expect(strip(page)).not.toHaveAttribute("data-compact", "");
  await expectShowing(page, 0, SLIDES[0] ?? "");
  // No per-item tools, bands or separators, and one frame and one strip.
  await expect(list(page).locator(".cms-item__tools, .cms-item__band, .cms-item__sep")).toHaveCount(0);
  await expect(list(page).locator(":scope > .cms-list__frame")).toHaveCount(1);
  await expectWhole(page);
  // The dressed host list passes axe while editing, the phone's tools open too (round 5 finding 1).
  await expectListAxe(page, browserName);
  if (phone) {
    await openTools(page, phone);
    await expectListAxe(page, browserName);
    await closeTools(page, phone);
  }

  // Every slide is reachable: its chip shows it, and only it.
  for (const [index, name] of SLIDES.entries()) {
    await press(chips(page).nth(index), phone);
    await expectShowing(page, index, name);
    await expectWhole(page);
  }
  // Its fields are right there to edit: the title of the third slide edits in place.
  await press(chips(page).nth(2), phone);
  const title = slides(page).nth(2).locator(".stack-hero__title");
  await expect(title).toBeVisible();

  // Reorder, by the tools: the third slide goes to first in two taps (the sentence of the board).
  await openTools(page, phone);
  await press(tool(page, "Move earlier"), phone);
  await expect.poll(() => titles(demo)).toEqual(["Salt flats", "Kiln room", "Harbour", "Market", "Lisbon"]);
  await expect(chips(page).nth(1)).toHaveAttribute("aria-current", "true");
  // Focus came back to the tool it was pressed on (F3), the strip kept its tools open on the phone.
  await expect(tool(page, "Move earlier")).toBeFocused();
  await press(tool(page, "Move earlier"), phone);
  await expect.poll(() => titles(demo)).toEqual(["Kiln room", "Salt flats", "Harbour", "Market", "Lisbon"]);
  await expect(chips(page).nth(0)).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".cms-live")).toHaveText("Kiln room moved to position 1 of 5.");
  // First now: Earlier is inert, and focus moved to the opposite tool.
  await expect(tool(page, "Move earlier")).toHaveAttribute("aria-disabled", "true");
  await expect(tool(page, "Move later")).toBeFocused();
  await expectWhole(page);

  // Reorder, by a drag of a chip (a mouse; touch reorders by the tools).
  await closeTools(page, phone);
  if (!phone) {
    const last = await chips(page).nth(4).boundingBox();
    const first = await chips(page).nth(0).boundingBox();
    if (!last || !first) throw new Error("chips have no box");
    await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2);
    await page.mouse.down();
    await page.mouse.move(first.x + 4, first.y + first.height / 2, { steps: 20 });
    await page.mouse.up();
    await expect.poll(() => titles(demo)).toEqual(["Lisbon", "Kiln room", "Salt flats", "Harbour", "Market"]);
    // And back, by the tools.
    await press(chips(page).nth(0), phone);
    // Each move lands (and the strip is dressed again) before the next press: a press while the list is busy is refused.
    for (let step = 0; step < 4; step += 1) {
      await press(tool(page, "Move later"), phone);
      await expect(chips(page).nth(step + 1)).toHaveAttribute("aria-current", "true");
    }
    await expect.poll(() => titles(demo)).toEqual(["Kiln room", "Salt flats", "Harbour", "Market", "Lisbon"]);
  }

  // Add: the new slide is current when the editor hasn't acted since.
  await closeTools(page, phone);
  const add = strip(page).getByRole("button", { name: /^Add slide/ });
  await press(add, phone);
  await expect(chips(page)).toHaveCount(6);
  await expect.poll(() => titles(demo).then((all) => all?.at(-1))).toBe("New slide");
  await expect(chips(page).nth(5)).toHaveAttribute("aria-current", "true");
  await expect(list(page).locator(".cms-list__tag")).toHaveText("Slides · 6 of 8");
  await expectWhole(page);

  // Remove the current slide: the strip offers Undo and the announcement says where it is.
  await openTools(page, phone);
  await press(tool(page, "Remove New slide"), phone);
  await expect(chips(page)).toHaveCount(5);
  await expect.poll(() => titles(demo)).toEqual(["Kiln room", "Salt flats", "Harbour", "Market", "Lisbon"]);
  await expect(page.locator(".cms-live")).toContainText("in the strip.");
  await closeTools(page, phone);
  const undo = strip(page).locator(".cms-list__undo");
  await expect(undo).toBeVisible();
  await press(undo, phone);
  await expect(chips(page)).toHaveCount(6);
  await expect(chips(page).nth(5)).toHaveAttribute("aria-current", "true");
  // Remove it for good.
  await openTools(page, phone);
  await press(tool(page, "Remove New slide"), phone);
  await expect(chips(page)).toHaveCount(5);
  await expect(chips(page).nth(4)).toHaveAttribute("aria-current", "true");
  await closeTools(page, phone);
  await expectWhole(page);

  // Keyboard: the strip is one Tab stop; arrows move inside it, Enter shows a chip, Home and End go to the ends.
  await chips(page).nth(4).focus();
  await page.keyboard.press("Home");
  await expect(chips(page).nth(0)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(chips(page).nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expectShowing(page, 1, "Salt flats");
  await page.keyboard.press("End");
  expect(await strip(page).locator(":focus").count()).toBe(1);
  await chips(page).nth(1).focus();
  // Enter on the current chip takes the editor to the slide's first field.
  await page.keyboard.press("Enter");
  await expect(page.locator(":focus")).toHaveClass(/stack-hero__title/);
  await chips(page).nth(1).focus();
  await page.keyboard.press("Tab");
  await expect(strip(page).locator(":focus")).toHaveCount(0);
  await expectWhole(page);
}

test.describe("a stacked hero at 1280 x 800", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("every slide, reorder, add, remove, the frame whole, the keyboard", async ({ page, demo, browserName }) => {
    await story(page, demo, false, browserName);
    // S3: the Tab stop on a tool the strip hides when it turns compact (the window narrows) moves to a button it shows.
    await tool(page, "Move later").focus();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(strip(page)).toHaveAttribute("data-compact", "");
    const stop = strip(page).locator('button[tabindex="0"]');
    await expect(stop).toHaveCount(1);
    await expect(stop).toBeVisible();
    await expect(strip(page).locator(".cms-list__more")).toHaveAttribute("aria-expanded", "false");
  });
});

test.describe("a stacked list that clips with its own radius at 1280 x 800", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("code review round 3 finding 1, P13: the frame, its border included, is inset by 0.3 of the list's own radius", async ({
    page,
    demo,
  }) => {
    await demo.openEditor({ extra: "&stack=1" });
    await expect(strip(page)).toBeVisible();
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    // `ul { overflow: hidden; border-radius: 80px }`, set through the CSSOM (CSP allows it), then a paint.
    await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>("#hero-list");
      host?.style.setProperty("overflow", "hidden");
      host?.style.setProperty("border-radius", "80px");
      window.dispatchEvent(new Event("resize"));
    });
    await page.evaluate(
      () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    );
    const found = await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>("#hero-list");
      const node = host?.querySelector(":scope > .cms-list__frame");
      const frame = node?.getBoundingClientRect();
      const box = host?.getBoundingClientRect();
      if (!host || !node || !frame || !box) return undefined;
      // The frame's border is drawn inside its area (border-box): its whole box, border included, is the inset area.
      const l = box.left + host.clientLeft;
      const t = box.top + host.clientTop;
      return {
        left: frame.left - l,
        top: frame.top - t,
        right: l + host.clientWidth - frame.right,
        bottom: t + host.clientHeight - frame.bottom,
      };
    });
    expect(found).toBeDefined();
    // 0.3 x 80 = 24 on every edge the list's own clip bounds (the window and the bar may cut it further).
    for (const edge of [found?.left, found?.top, found?.right, found?.bottom])
      expect(edge ?? 0).toBeGreaterThanOrEqual(24 - 1);
  });
});

test.describe("a fixed stacked list inside a transformed clip at 1280 x 800", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("code review round 4 finding 3, P12: the transformed hero is the fixed list's containing block, so its clip bounds the frame", async ({
    page,
    demo,
  }) => {
    await demo.openEditor({ extra: "&stack=1" });
    await expect(strip(page)).toBeVisible();
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    // The hero clips (`overflow: hidden`) and is transformed; the list is fixed and twice the window's size, so it
    // overflows the hero, which still clips it: the frame must stay inside the hero.
    await page.evaluate(() => {
      const hero = document.querySelector<HTMLElement>(".stack-hero");
      const host = document.querySelector<HTMLElement>("#hero-list");
      // Smaller than the window, so the window can't stand in for the hero's clip.
      hero?.style.setProperty("width", "600px");
      hero?.style.setProperty("height", "400px");
      hero?.style.setProperty("overflow", "hidden");
      hero?.style.setProperty("transform", "translateX(0px)");
      for (const [name, value] of [
        ["position", "fixed"],
        ["top", "0px"],
        ["left", "0px"],
        ["width", "200vw"],
        ["height", "200vh"],
      ] as const)
        host?.style.setProperty(name, value);
      window.dispatchEvent(new Event("resize"));
    });
    await page.evaluate(
      () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    );
    const found = await page.evaluate(() => {
      const hero = document.querySelector<HTMLElement>(".stack-hero");
      const frame = document.querySelector("#hero-list > .cms-list__frame")?.getBoundingClientRect();
      const box = hero?.getBoundingClientRect();
      if (!hero || !frame || !box) return undefined;
      const l = box.left + hero.clientLeft;
      const t = box.top + hero.clientTop;
      return {
        left: frame.left - l,
        top: frame.top - t,
        right: l + hero.clientWidth - frame.right,
        bottom: t + hero.clientHeight - frame.bottom,
        width: frame.width,
      };
    });
    expect(found).toBeDefined();
    expect(found?.width ?? 0).toBeGreaterThan(0);
    for (const edge of [found?.left, found?.top, found?.right, found?.bottom])
      expect(edge ?? -1).toBeGreaterThanOrEqual(-1);
  });
});

test.describe("a stacked hero at 390 x 844", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("every slide, the tools behind the chip, add, remove, the frame whole, touch", async ({
    page,
    demo,
    browserName,
  }) => {
    await story(page, demo, true, browserName);
    // The fade shows at a scrolled edge, and the strip kept its height with the tools open (T1).
    const before = await strip(page).boundingBox();
    await press(strip(page).locator(".cms-list__more"), true);
    const open = await strip(page).boundingBox();
    expect(Math.abs((open?.height ?? 0) - (before?.height ?? -1))).toBeLessThan(1);
    await press(tool(page, "Close actions"), true);
  });
});

test.describe("the chips' row under a finger and a pen at 390 x 844", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  const row = (page: Page) => strip(page).locator(".cms-list__chips");
  const scrolled = (page: Page) => row(page).evaluate((node) => Math.abs(node.scrollLeft));
  const panOf = (page: Page) =>
    chips(page)
      .nth(1)
      .evaluate((node) => getComputedStyle(node).touchAction);
  /** A pointer event of `pointerType` on the second chip (a pen can't be driven from Playwright: only its events). */
  const pointer = (page: Page, type: string, pointerType: string, buttons: number) =>
    chips(page)
      .nth(1)
      .evaluate(
        (node, init) => node.dispatchEvent(new PointerEvent(init.type, { ...init, bubbles: true, pointerId: 9 })),
        { type, pointerType, buttons },
      );
  /** A real finger pan sideways from the second chip, through CDP's synthesized touch gesture (Chromium only). */
  async function swipe(page: Page): Promise<void> {
    const box = await chips(page).nth(1).boundingBox();
    if (!box) throw new Error("the chip has no box");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.synthesizeScrollGesture", {
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2),
      xDistance: -100,
      yDistance: 0,
      gestureSourceType: "touch",
      speed: 800,
    });
    await cdp.detach();
  }
  async function open(page: Page, demo: Demo): Promise<void> {
    await demo.openEditor({ extra: "&stack=1" });
    await expect(strip(page)).toHaveAttribute("data-compact", "");
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    const overflow = await row(page).evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(overflow, "five chips overflow the phone's row").toBeGreaterThan(100);
  }

  test("code review round 5 finding 2, Q5: a pen over the chips turns their sideways pan off; a finger's press gives it back", async ({
    page,
    demo,
  }) => {
    await open(page, demo);
    expect(await panOf(page)).not.toBe("pan-y");
    await pointer(page, "pointerover", "pen", 0);
    expect(await panOf(page)).toBe("pan-y");
    await pointer(page, "pointerdown", "touch", 1);
    expect(await panOf(page)).not.toBe("pan-y");
  });

  test("code review round 5 finding 2, Q5: a finger still scrolls the chips' row sideways, starting on a chip", async ({
    page,
    demo,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "touch pan gestures are synthesized through CDP");
    await open(page, demo);
    const before = await scrolled(page);
    await swipe(page);
    await expect.poll(() => scrolled(page)).toBeGreaterThan(before + 10);
  });

  test("code review round 5 finding 2, Q5: while a pen is over the chips, a pan from a chip doesn't start (what cancelled the pen's drag)", async ({
    page,
    demo,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "touch pan gestures are synthesized through CDP");
    await open(page, demo);
    await pointer(page, "pointerover", "pen", 0);
    const before = await scrolled(page);
    // The browser's pan is the same for a pen and a finger: with the chips' pan off, this one doesn't move the row.
    // Its press is a finger's, so it gives the pan back (a documented limit: that first finger stroke is lost).
    await swipe(page);
    expect(await scrolled(page)).toBeLessThan(before + 2);
    await swipe(page);
    await expect.poll(() => scrolled(page)).toBeGreaterThan(before + 10);
  });
});
