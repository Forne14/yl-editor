// A keyed list on a stacked, clipped, full-bleed host, in a real browser (#83, D7). `/?edit=1&stack=1` renders
// `pages/stack` (`stack`, five slides) as a hero: one `overflow: hidden` box the width of the window, the slides stacked
// in it, the list declared `layout: "stack"` (docs/specs/2026-12-83-stacked-lists-policy.md). The chrome draws one
// frame inside the list's own box with the tag at its top inline end, and a skip button; the slide index (a chip per
// slide, Add and the current slide's tools) is a row in the editing bar (D7). Undo is the notice's and Ctrl/⌘+Z (D8).
// `&stack=2` renders the hero twice, which a host must not do while editing (D9): the second copy is left undressed.
//
// One test per screen size, each walking the whole story: every slide reachable, reorder, add, remove and undo, the
// frame, the tag and the row whole (hit-tested), the keyboard path through the skip button, axe while editing, and, on
// the phone, touch taps and the row hiding while a text field takes typing (B12). Chrome tests run in happy-dom
// (list-stack.test.ts); only here are geometry, focus order and touch proven.
import AxeBuilder from "@axe-core/playwright";
import { FIREFOX_AXE_SEGFAULT, WCAG_TAGS } from "./chrome-states.ts";
import { expect, test, type Demo } from "./fixtures.ts";
import type { Locator, Page } from "@playwright/test";

const STACK = "pages/stack";
const SLIDES = ["Salt flats", "Harbour", "Kiln room", "Market", "Lisbon"];

const list = (page: Page) => page.locator("#hero-list");
const row = (page: Page) => page.locator(".cms-bar > .cms-list__index");
const chips = (page: Page) => row(page).locator(".cms-list__chip");
const slides = (page: Page) => list(page).locator(".stack-hero__slide");
const tool = (page: Page, name: string) => row(page).getByRole("button", { name, exact: true });
const skip = (page: Page) => list(page).locator(":scope > [data-skip] > button");

async function titles(demo: Demo): Promise<string[] | undefined> {
  const draft = (await demo.readDoc(STACK))?.draft as { stack?: { title: string }[] } | undefined;
  return draft?.stack?.map((slide) => slide.title);
}

/** Press a control the way the test's device does: a tap on the phone, a click on the desktop. */
async function press(node: Locator, phone: boolean): Promise<void> {
  if (phone) await node.tap();
  else await node.click();
}

const twoFrames = (page: Page) =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

/** The frame the hero's box less the pad (B10), the tag inside it; the row whole inside the bar, every button in it. */
async function expectWhole(page: Page): Promise<void> {
  await twoFrames(page);
  const found = await page.evaluate(() => {
    const hero = document.querySelector(".stack-hero")?.getBoundingClientRect();
    const host = document.querySelector("#hero-list");
    const frame = host?.querySelector(":scope > .cms-list__frame")?.getBoundingClientRect();
    const tag = host?.querySelector(".cms-list__tag")?.getBoundingClientRect();
    const bar = document.querySelector(".cms-bar")?.getBoundingClientRect();
    const rowNode = document.querySelector(".cms-bar > .cms-list__index");
    if (!hero || !host || !frame || !tag || !bar || !rowNode) return undefined;
    const box = rowNode.getBoundingClientRect();
    // Every button the row shows lies inside it; the chips and the phone's tools scroll in their own rows.
    const spilled = [...rowNode.querySelectorAll("button")]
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
    const centre = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
    return {
      spilled,
      strayIndex: host.querySelector(".cms-list__index, .cms-list__chip") !== null,
      hit: centre !== null && rowNode.contains(centre),
      row: { l: box.left, t: box.top, r: box.right, b: box.bottom },
      frame: { l: frame.left, t: frame.top, r: frame.right, b: frame.bottom },
      tag: { l: tag.left, t: tag.top, r: tag.right, b: tag.bottom },
      hero: { l: hero.left, t: hero.top, r: hero.right, b: hero.bottom },
      bar: { l: bar.left, t: bar.top, r: bar.right, b: bar.bottom },
      width: window.innerWidth,
      height: window.innerHeight,
    };
  });
  expect(found, "frame, tag, row and bar are all on the page").toBeDefined();
  if (!found) return;
  const slack = 1;
  expect(found.strayIndex, "no index node in the host list (B1)").toBe(false);
  expect(found.spilled, "no button of the row spills past it").toEqual([]);
  expect(found.hit, "the row's centre hits the row").toBe(true);
  // The row is inside the bar (B1).
  expect(found.row.l).toBeGreaterThanOrEqual(found.bar.l - slack);
  expect(found.row.r).toBeLessThanOrEqual(found.bar.r + slack);
  expect(found.row.t).toBeGreaterThanOrEqual(found.bar.t - slack);
  expect(found.row.b).toBeLessThanOrEqual(found.bar.b + slack);
  // B10: the frame is the hero the list fills, inset by the pad (12px): no window or bar clamp.
  expect(Math.abs(found.frame.l - (found.hero.l + 12))).toBeLessThanOrEqual(slack);
  expect(Math.abs(found.frame.t - (found.hero.t + 12))).toBeLessThanOrEqual(slack);
  expect(Math.abs(found.frame.r - (found.hero.r - 12))).toBeLessThanOrEqual(slack);
  expect(Math.abs(found.frame.b - (found.hero.b - 12))).toBeLessThanOrEqual(slack);
  // The tag is inside the frame, near its top.
  expect(found.tag.l).toBeGreaterThanOrEqual(found.frame.l - slack);
  expect(found.tag.r).toBeLessThanOrEqual(found.frame.r + slack);
  expect(found.tag.t).toBeGreaterThanOrEqual(found.frame.t - slack);
  expect(found.tag.t - found.frame.t).toBeLessThan(found.tag.b - found.tag.t + 24);
  await expectPaintedOnTop(page);
}

/**
 * The frame and the tag paint above the current slide, not merely have a box (code review round 2 finding 1). Both
 * take no pointer, which hit testing skips, so they take it for the probe only (CSSOM, which CSP allows) and give it
 * back. Then `elementsFromPoint` lists what paints at a point, topmost first.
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
 * axe over the dressed host list and the bar while editing: what the chrome appends to a host `ul` must keep it a
 * valid list (axe `list`), and the row must pass in the bar. Firefox is skipped (FIREFOX_AXE_SEGFAULT).
 */
async function expectAxe(page: Page, browserName: string): Promise<void> {
  if (browserName === "firefox") {
    test.info().annotations.push({ type: "axe skipped", description: FIREFOX_AXE_SEGFAULT });
    return;
  }
  const { violations } = await new AxeBuilder({ page })
    .setLegacyMode()
    .withTags(WCAG_TAGS)
    .include("#hero-list")
    .include(".cms-bar")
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

/** The tools the phone keeps behind the current chip's more button (T1); the wide row shows them at rest. */
async function openTools(page: Page, phone: boolean): Promise<void> {
  if (!phone) return;
  if ((await row(page).getAttribute("data-tools-open")) !== null) return;
  await press(row(page).locator(".cms-list__more"), true);
  await expect(row(page)).toHaveAttribute("data-tools-open", "");
}

async function closeTools(page: Page, phone: boolean): Promise<void> {
  if (!phone) return;
  if ((await row(page).getAttribute("data-tools-open")) === null) return;
  await press(tool(page, "Close actions"), true);
  await expect(row(page)).not.toHaveAttribute("data-tools-open", "");
}

async function story(page: Page, demo: Demo, phone: boolean, browserName: string): Promise<void> {
  await demo.openEditor({ extra: "&stack=1" });
  await page.locator(".stack-hero").scrollIntoViewIfNeeded();
  await expect(row(page)).toBeVisible();
  await expect(chips(page)).toHaveCount(5);
  // B13: the row starts with the list's own label.
  await expect(row(page).locator("[data-list-label]")).toHaveText("Slides");
  if (phone) await expect(row(page)).toHaveAttribute("data-compact", "");
  else await expect(row(page)).not.toHaveAttribute("data-compact", "");
  await expectShowing(page, 0, SLIDES[0] ?? "");
  await expect(list(page).locator(".cms-item__tools, .cms-item__band, .cms-item__sep")).toHaveCount(0);
  await expect(list(page).locator(":scope > .cms-list__frame")).toHaveCount(1);
  await expect(list(page).locator(":scope > .cms-list__frame")).toHaveAttribute("data-chosen", "");
  await expectWhole(page);
  await expectAxe(page, browserName);
  if (phone) {
    await openTools(page, phone);
    await expectAxe(page, browserName);
    await closeTools(page, phone);
  }

  // Every slide is reachable: its chip shows it, and only it.
  for (const [index, name] of SLIDES.entries()) {
    await press(chips(page).nth(index), phone);
    await expectShowing(page, index, name);
  }
  await expectWhole(page);
  await press(chips(page).nth(2), phone);
  await expect(slides(page).nth(2).locator(".stack-hero__title")).toBeVisible();

  // Reorder, by the tools: the third slide goes to first in two presses. The row is never rebuilt, so the pressed
  // button keeps focus (B1), even once it is inert at the end (B15).
  await openTools(page, phone);
  await press(tool(page, "Move earlier"), phone);
  await expect.poll(() => titles(demo)).toEqual(["Salt flats", "Kiln room", "Harbour", "Market", "Lisbon"]);
  await expect(chips(page).nth(1)).toHaveAttribute("aria-current", "true");
  await expect(tool(page, "Move earlier")).toBeFocused();
  await press(tool(page, "Move earlier"), phone);
  await expect.poll(() => titles(demo)).toEqual(["Kiln room", "Salt flats", "Harbour", "Market", "Lisbon"]);
  await expect(chips(page).nth(0)).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".cms-live")).toHaveText("Kiln room moved to position 1 of 5.");
  await expect(tool(page, "Move earlier")).toHaveAttribute("aria-disabled", "true");
  await expect(tool(page, "Move earlier")).toBeFocused();
  // B24: the phone's tools stayed open through both writes.
  if (phone) await expect(row(page)).toHaveAttribute("data-tools-open", "");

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
    await press(chips(page).nth(0), phone);
    for (let step = 0; step < 4; step += 1) {
      await press(tool(page, "Move later"), phone);
      await expect(chips(page).nth(step + 1)).toHaveAttribute("aria-current", "true");
    }
    await expect.poll(() => titles(demo)).toEqual(["Kiln room", "Salt flats", "Harbour", "Market", "Lisbon"]);
  }

  // Add: the new slide is current when the editor hasn't acted since. It opens its first field for typing, which on
  // the phone hides the row (B12) until the field lets go.
  const add = row(page).getByRole("button", { name: /^Add slide/ });
  await press(add, phone);
  await expect.poll(() => titles(demo).then((all) => all?.at(-1))).toBe("New slide");
  await expect(list(page).locator(".cms-list__tag")).toHaveText("Slides · 6 of 8");
  if (phone) {
    await expect(row(page)).toBeHidden();
    await page.keyboard.press("Escape");
    await page.locator("body").evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  }
  await expect(row(page)).toBeVisible();
  await expect(chips(page)).toHaveCount(6);
  await expect(chips(page).nth(5)).toHaveAttribute("aria-current", "true");
  await expectWhole(page);

  // Remove the current slide: the row has no Undo, and the announcement says where Undo is (D8): Ctrl/⌘+Z with focus
  // still in the row (a keyboard), or the notice's Undo (a tap).
  await openTools(page, phone);
  await press(tool(page, "Remove New slide"), phone);
  await expect(chips(page)).toHaveCount(5);
  await expect.poll(() => titles(demo)).toEqual(["Kiln room", "Salt flats", "Harbour", "Market", "Lisbon"]);
  await expect(page.locator(".cms-live")).toContainText("or use Undo in the notice.");
  await expect(row(page).locator(".cms-list__undo")).toHaveCount(0);
  if (phone) await press(page.locator(".cms-toast").getByRole("button", { name: "Undo", exact: true }), true);
  else {
    // Only Chromium focuses a button on a click: focus goes to the tool by keyboard's rule, then the shortcut.
    await row(page).locator('[data-action="remove"]').focus();
    await page.keyboard.press("Control+z");
  }
  await closeTools(page, phone);
  await expect(chips(page)).toHaveCount(6);
  // From the row, focus is free for its list (B14): the restored slide is current. The notice's Undo takes focus out
  // of the row, so on the phone the editor chooses it.
  if (phone) await press(chips(page).nth(5), true);
  await expect(chips(page).nth(5)).toHaveAttribute("aria-current", "true");
  await openTools(page, phone);
  await press(tool(page, "Remove New slide"), phone);
  await expect(chips(page)).toHaveCount(5);
  await expect(chips(page).nth(4)).toHaveAttribute("aria-current", "true");
  await closeTools(page, phone);
  await expectWhole(page);

  // Keyboard, B4 and B22: from the current slide's last field, Tab reaches the skip button (shown on focus, inside the
  // frame), Enter goes to the current chip, Escape comes back to the field.
  await press(chips(page).nth(1), phone);
  const caption = slides(page).nth(1).locator(".stack-hero__caption");
  await caption.focus();
  // WebKit's Tab skips buttons unless Option is held, as a Safari keyboard user does (keyboard.spec.ts).
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(skip(page)).toBeFocused();
  await expect(skip(page)).toHaveText("Go to slide index");
  const skipBox = await skip(page).boundingBox();
  const frameBox = await list(page).locator(":scope > .cms-list__frame").boundingBox();
  expect(skipBox && frameBox && skipBox.width > 1 && skipBox.x >= frameBox.x - 1).toBe(true);
  expect(
    skipBox &&
      frameBox &&
      skipBox.y >= frameBox.y - 1 &&
      skipBox.y + skipBox.height <= frameBox.y + frameBox.height + 1,
  ).toBe(true);
  await page.keyboard.press("Enter");
  await expect(chips(page).nth(1)).toBeFocused();
  // The row is one Tab stop; arrows move inside it, Home and End go to the ends.
  await page.keyboard.press("Home");
  await expect(chips(page).nth(0)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(row(page).locator(":focus")).toHaveCount(1);
  await page.keyboard.press("End");
  await expect(row(page).locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(caption).toBeFocused();
  // Enter on the current chip takes the editor to the slide's first field.
  await chips(page).nth(1).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(":focus")).toHaveClass(/stack-hero__title/);
  await expectWhole(page);
}

test.describe("a stacked hero at 1280 x 800", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("every slide, reorder, add, remove, the frame and the row whole, the keyboard path, axe", async ({
    page,
    demo,
    browserName,
  }) => {
    await story(page, demo, false, browserName);
    // B23, S3: the window narrows past the bar's breakpoint: the row turns compact, the Tab stop on a tool the
    // phone hides moves to a button it shows.
    await tool(page, "Move later").focus();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(row(page)).toHaveAttribute("data-compact", "");
    const stop = row(page).locator('button[tabindex="0"]');
    await expect(stop).toHaveCount(1);
    await expect(stop).toBeVisible();
    await expect(row(page).locator(".cms-list__more")).toHaveAttribute("aria-expanded", "false");
  });

  test("B3: the row leaves when the hero scrolls away, and comes back on the same slide", async ({ page, demo }) => {
    await demo.openEditor({ extra: "&stack=1" });
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    await expect(row(page)).toBeVisible();
    await press(chips(page).nth(3), false);
    await page.locator("body").evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    // Scroll the hero up out of the window, as far as the page allows.
    const gone = await page.evaluate(async () => {
      const hero = document.querySelector(".stack-hero") as HTMLElement;
      // Room below the page to scroll into (CSSOM, which CSP allows).
      document.body.style.setProperty("padding-bottom", "200vh");
      window.scrollBy(0, hero.getBoundingClientRect().bottom + 10);
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const box = hero.getBoundingClientRect();
      const visible = Math.max(0, Math.min(box.bottom, window.innerHeight) - Math.max(box.top, 0));
      return visible / Math.min(box.height, window.innerHeight);
    });
    test.skip(gone >= 0.1, "the demo page is too short to scroll the hero away at this size");
    await expect(row(page)).toBeHidden();
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    await expect(row(page)).toBeVisible();
    await expect(chips(page).nth(3)).toHaveAttribute("aria-current", "true");
  });
});

test.describe("a chip drag cancelled at 1280 x 800", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("code review round 6 finding 1, S7: Escape after dragging a chip past a neighbour leaves focus on that chip", async ({
    page,
    demo,
    browserName,
  }) => {
    // Only Chromium focuses a button on a mouse press; WebKit and Firefox on macOS never put focus on the chip at all.
    test.skip(browserName !== "chromium", "a mouse press focuses a button only in Chromium");
    await demo.openEditor({ extra: "&stack=1" });
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    await expect(chips(page)).toHaveCount(5);
    const second = await chips(page).nth(1).boundingBox();
    const fourth = await chips(page).nth(3).boundingBox();
    if (!second || !fourth) throw new Error("chips have no box");
    await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2);
    await page.mouse.down();
    await expect(chips(page).nth(1)).toBeFocused();
    await page.mouse.move(fourth.x + fourth.width - 4, fourth.y + fourth.height / 2, { steps: 20 });
    await expect(row(page).locator(".cms-list__chipset[data-dragging]")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(chips(page)).toHaveText(SLIDES.map((name, index) => `${index + 1}${name}`));
    const focused = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.id ?? null);
    const harbour = await chips(page).nth(1).getAttribute("data-id");
    expect(focused).toBe(harbour);
    expect((await titles(demo)) ?? SLIDES).toEqual(SLIDES);
  });
});

test.describe("a stacked list with its own radius at 1280 x 800", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("B10, P13: the frame, its border included, is inset by 0.3 of the list's own radius", async ({ page, demo }) => {
    await demo.openEditor({ extra: "&stack=1" });
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    await expect(row(page)).toBeVisible();
    await page.evaluate(() =>
      document.querySelector<HTMLElement>("#hero-list")?.style.setProperty("border-radius", "80px"),
    );
    // The list's own ResizeObserver reads its radius again (B10: no window listener): resize the hero it fills.
    await page.setViewportSize({ width: 1270, height: 800 });
    await twoFrames(page);
    const found = await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>("#hero-list");
      const frame = host?.querySelector(":scope > .cms-list__frame")?.getBoundingClientRect();
      const box = host?.getBoundingClientRect();
      if (!host || !frame || !box) return undefined;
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
    for (const edge of [found?.left, found?.top, found?.right, found?.bottom])
      expect(edge ?? 0).toBeGreaterThanOrEqual(24 - 1);
  });
});

test.describe("the stack's rules and nested lists at 1280 x 800", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  // The demo can't nest a dressed list in a dressed one (that takes a document the editor can't edit between them), so
  // this renders the classes the chrome writes, beside the page while editing: what is proven is chrome.css's matching.
  test("review round 8 finding 1: the stack's rules reach only its own items, tag and fields, and a plain list in a slide", async ({
    page,
    demo,
  }) => {
    await demo.openEditor({ extra: "&stack=1" });
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    await expect(row(page)).toBeVisible();
    const found = await page.evaluate(() => {
      const host = document.createElement("div");
      host.innerHTML = `
        <p class="cms-field" id="t-ref">Reference</p>
        <div class="cms-list cms-list--stack">
          <div class="cms-item cms-item--stacked cms-item--current">
            <p class="cms-field" id="t-a-own">Slide</p>
            <div class="cms-list">
              <div class="cms-item" id="t-a-inner-item"><p class="cms-field" id="t-a-inner-field">Row</p></div>
              <div class="cms-root cms-list__frame"><span class="cms-list__tag" id="t-a-inner-tag">Rows</span></div>
            </div>
          </div>
          <div class="cms-item cms-item--stacked" id="t-a-hidden">Hidden slide</div>
          <div class="cms-root cms-list__frame"><span class="cms-list__tag" id="t-a-tag">Slides</span></div>
        </div>
        <div class="cms-list">
          <div class="cms-item">
            <p class="cms-field" id="t-b-own">Row</p>
            <p class="cms-field cms-field--drop" id="t-b-drop">Dropping</p>
          </div>
        </div>`;
      document.body.append(host);
      const style = (id: string) => getComputedStyle(document.getElementById(id) as HTMLElement);
      const result = {
        reference: style("t-ref").outlineStyle,
        stackOwnField: style("t-a-own").outlineStyle,
        innerItem: style("t-a-inner-item").visibility,
        innerField: style("t-a-inner-field").outlineStyle,
        hiddenSlide: style("t-a-hidden").visibility,
        innerTag: style("t-a-inner-tag").transform,
        stackTag: style("t-a-tag").transform,
        plainOwnField: style("t-b-own").outlineStyle,
        plainDropField: style("t-b-drop").outlineStyle,
      };
      host.remove();
      return result;
    });
    expect(found.reference).not.toBe("none");
    // A plain list nested in a slide: its items show, its fields are a plain list's, its tag stays on its outline.
    expect(found.innerItem).toBe("visible");
    expect(found.innerField).toBe("none");
    expect(found.innerTag).not.toBe("none");
    // The stack's own: hidden slides, its tag inside its frame, its current item's fields with their own outlines (F2).
    expect(found.hiddenSlide).toBe("hidden");
    expect(found.stackTag).toBe("none");
    expect(found.stackOwnField).toBe(found.reference);
    // A plain list's item: its field loses its outline; the drop outline, a later rule, wins over that.
    expect(found.plainOwnField).toBe("none");
    expect(found.plainDropField).toBe("solid");
  });

  test("review round 9 finding 1: a locked group member in a plain list's item hovers with the dashed muted outline", async ({
    page,
    demo,
  }) => {
    await demo.openEditor({ extra: "&stack=1" });
    await page.evaluate(() => {
      const host = document.createElement("div");
      host.id = "t-host";
      host.innerHTML = `
        <div class="cms-list">
          <div class="cms-item">
            <div data-edit-group>
              <p class="cms-field cms-field--locked" data-cms-member id="t-locked">Locked member</p>
            </div>
          </div>
        </div>
        <p class="cms-field cms-field--locked" id="t-muted">Muted</p>`;
      document.body.prepend(host);
    });
    const locked = page.locator("#t-locked");
    await locked.scrollIntoViewIfNeeded();
    await locked.hover();
    const found = await page.evaluate(() => {
      const style = getComputedStyle(document.getElementById("t-locked") as HTMLElement);
      const muted = getComputedStyle(document.getElementById("t-muted") as HTMLElement).outlineColor;
      const result = { style: style.outlineStyle, color: style.outlineColor, muted };
      document.getElementById("t-host")?.remove();
      return result;
    });
    // As on main: the group's locked-member hover, a later rule than a list item's, wins over the item's hover.
    expect(found.style).toBe("dashed");
    expect(found.color).toBe(found.muted);
  });
});

test.describe("the skip button in RTL at 1280 x 800", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("review round 9 finding 2, B21: in RTL the focused skip button sits at the frame's top inline start, off the tag", async ({
    page,
    demo,
  }) => {
    await demo.openEditor({ extra: "&stack=1" });
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    await expect(row(page)).toBeVisible();
    await page.evaluate(() => document.querySelector("#hero-list")?.setAttribute("dir", "rtl"));
    await skip(page).focus();
    await expect(skip(page)).toBeFocused();
    await twoFrames(page);
    const skipBox = await skip(page).boundingBox();
    const tagBox = await list(page).locator(":scope > .cms-list__frame .cms-list__tag").boundingBox();
    const frameBox = await list(page).locator(":scope > .cms-list__frame").boundingBox();
    expect(skipBox && tagBox && frameBox).toBeTruthy();
    if (!skipBox || !tagBox || !frameBox) return;
    const apart =
      skipBox.x + skipBox.width <= tagBox.x ||
      tagBox.x + tagBox.width <= skipBox.x ||
      skipBox.y + skipBox.height <= tagBox.y ||
      tagBox.y + tagBox.height <= skipBox.y;
    expect(apart).toBe(true);
    // Inline start in RTL is the frame's right: the button's right edge is near the frame's.
    expect(skipBox.x + skipBox.width).toBeGreaterThan(frameBox.x + frameBox.width / 2);
    expect(skipBox.x + skipBox.width).toBeLessThanOrEqual(frameBox.x + frameBox.width + 1);
  });
});

test.describe("two copies of one stacked hero at 1280 x 800", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("D9: only the first copy is dressed as a stack; the second is left as rendered, with one warning", async ({
    page,
    demo,
  }) => {
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning" && message.text().includes("more than once")) warnings.push(message.text());
    });
    await demo.openEditor({ extra: "&stack=2" });
    await page.locator(".stack-hero").first().scrollIntoViewIfNeeded();
    await expect(row(page)).toBeVisible();
    await expect(chips(page)).toHaveCount(5);
    await expect(page.locator("#hero-list > .cms-list__frame")).toHaveAttribute("data-chosen", "");
    const second = page.locator("#hero-list-2");
    await expect(second).not.toHaveClass(/cms-list/);
    await expect(second.locator(".cms-root")).toHaveCount(0);
    await press(chips(page).nth(2), false);
    await expect(page.locator("#hero-list .stack-hero__slide").nth(2)).toHaveClass(/cms-item--current/);
    await expect(second.locator(".stack-hero__slide.cms-item--current")).toHaveCount(0);
    expect(warnings).toHaveLength(1);
  });
});

test.describe("a stacked hero at 390 x 844", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("every slide, the tools behind the chip, add, remove, the frame and the row whole, touch, typing hides the row", async ({
    page,
    demo,
    browserName,
  }) => {
    await story(page, demo, true, browserName);
    // T1: the row keeps its height with the tools open.
    await page.locator("body").evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(row(page)).toBeVisible();
    const before = await row(page).boundingBox();
    await press(row(page).locator(".cms-list__more"), true);
    const open = await row(page).boundingBox();
    expect(Math.abs((open?.height ?? 0) - (before?.height ?? -1))).toBeLessThan(1);
    await press(tool(page, "Close actions"), true);
    // B12: a tap on a title edits it in place; the row hides while the keyboard is up, and comes back after.
    const title = slides(page)
      .nth(await chips(page).evaluateAll((all) => all.findIndex((c) => c.getAttribute("aria-current") === "true")))
      .locator(".stack-hero__title");
    await title.tap();
    await expect(row(page)).toBeHidden();
    await page.keyboard.press("Escape");
    await page.locator("body").evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(row(page)).toBeVisible();
  });
});

test.describe("the more button keeps focus when its chip changes at 390 x 844", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("review round 7 finding 3: More, focused while a Ctrl+Z Undo lands, moves to the restored slide's chip still focused", async ({
    page,
    demo,
  }) => {
    await demo.openEditor({ extra: "&stack=1" });
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    await expect(chips(page)).toHaveCount(5);
    const more = row(page).locator(".cms-list__more");
    await openTools(page, true);
    await press(tool(page, "Remove Salt flats"), true);
    await expect(chips(page)).toHaveCount(4);
    await closeTools(page, true);
    // Ctrl+Z on More (D8), the write held at the server: the restored slide becomes current (B14) and More moves into
    // its chip's set, which a browser's focus fixup would blur.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/content/array", async (route) => {
      await held;
      await route.continue();
    });
    await more.focus();
    await page.keyboard.press("Control+z");
    await expect(more).toBeFocused();
    release();
    await expect(chips(page)).toHaveCount(5);
    await expect(chips(page).nth(0)).toHaveAttribute("aria-current", "true");
    await expect(row(page).locator(".cms-list__chipset").nth(0).locator(".cms-list__more")).toHaveCount(1);
    await expect(more).toBeFocused();
  });
});

test.describe("the current chip after the phone's tools at 390 x 844", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("review round 11: ten slides, the fifth moved later to ninth from the tools: closing them scrolls its chip into the row", async ({
    page,
    demo,
  }) => {
    const stack = Array.from({ length: 10 }, (_, index) => ({ _key: `s${index + 1}`, title: `Slide ${index + 1}` }));
    await demo.seed({ key: STACK, draft: { title: "Stack", stack } });
    await demo.openEditor({ extra: "&stack=1" });
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    await expect(chips(page)).toHaveCount(10);
    await press(chips(page).nth(4), true);
    await expect(chips(page).nth(4)).toHaveAttribute("aria-current", "true");
    const inRow = () =>
      row(page)
        .locator('.cms-list__chip[aria-current="true"]')
        .evaluate((chip) => {
          const scroller = chip.closest(".cms-list__chips")?.getBoundingClientRect();
          const box = chip.getBoundingClientRect();
          return scroller !== undefined && box.left >= scroller.left - 1 && box.right <= scroller.right + 1;
        });
    await expect.poll(inRow).toBe(true);
    // The tools hide the chips' row (display: none) while four moves land. A scroll written to the hidden row is
    // clamped to 0 (Chromium, Firefox) or ignored (WebKit): either way the ninth chip is off the row until revealed.
    await openTools(page, true);
    for (const at of [5, 6, 7, 8]) {
      await press(tool(page, "Move later"), true);
      await expect(chips(page).nth(at)).toHaveAttribute("aria-current", "true");
    }
    await closeTools(page, true);
    await twoFrames(page);
    expect(await inRow()).toBe(true);
  });
});

test.describe("the frame scrolls with the page at 1280 x 800", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("B10: the frame is the list's box less the pad, and moves with the page in the same frame (no listener)", async ({
    page,
    demo,
  }) => {
    await demo.openEditor({ extra: "&stack=1" });
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    await expect(row(page)).toBeVisible();
    await twoFrames(page);
    const found = await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>("#hero-list");
      const frame = host?.querySelector(":scope > .cms-list__frame");
      if (!host || !frame) return undefined;
      // Room to scroll either way (CSSOM, which CSP allows).
      document.body.style.setProperty("padding-bottom", "200vh");
      const inset = () => {
        const box = host.getBoundingClientRect();
        const f = frame.getBoundingClientRect();
        const l = box.left + host.clientLeft;
        const t = box.top + host.clientTop;
        return {
          top: f.top,
          insets: [f.left - l, f.top - t, l + host.clientWidth - f.right, t + host.clientHeight - f.bottom],
        };
      };
      const before = inset();
      // Read in the same task as the scroll: a frame placed by a scroll listener would lag until the next frame.
      window.scrollBy(0, 150);
      const after = inset();
      return { before, after, scrolled: before.top - after.top };
    });
    expect(found).toBeDefined();
    if (!found) return;
    expect(found.scrolled).toBeGreaterThan(100);
    for (const edge of [...found.before.insets, ...found.after.insets]) expect(Math.abs(edge - 12)).toBeLessThan(1);
  });
});

test.describe("the sheet above the taller bar (B18)", () => {
  async function openPublishWithRow(page: Page, demo: Demo): Promise<void> {
    await demo.openEditor({ extra: "&stack=1" });
    await page.locator(".stack-hero").scrollIntoViewIfNeeded();
    await expect(row(page)).toBeVisible();
    await page.locator(".cms-bar").getByRole("button", { name: "Publish" }).click();
    await expect(page.locator(".cms-sheet")).toBeVisible();
    await twoFrames(page);
  }

  test.describe("at 1280 x 800", () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test("B18: with the row shown, the Publish sheet's bottom edge is above the bar's top", async ({ page, demo }) => {
      await openPublishWithRow(page, demo);
      await expect(row(page)).toBeVisible();
      const sheet = await page.locator(".cms-sheet").boundingBox();
      const bar = await page.locator(".cms-bar").boundingBox();
      if (!sheet || !bar) throw new Error("no sheet or bar box");
      expect(sheet.y + sheet.height).toBeLessThanOrEqual(bar.y);
      expect(sheet.y).toBeGreaterThanOrEqual(0);
    });

    test("review round 10 finding 2, B18: after Done a sheet sits where the plain bar puts it, 112px up, not on the row's height", async ({
      page,
      demo,
      guard,
    }) => {
      guard.allowFailedRequests();
      await demo.openEditor({ extra: "&stack=1" });
      await page.locator(".stack-hero").scrollIntoViewIfNeeded();
      await expect(row(page)).toBeVisible();
      await twoFrames(page);
      const barH = () =>
        page.evaluate(() =>
          (document.querySelector(".cms-bar")?.parentElement as HTMLElement).style.getPropertyValue("--cms-bar-h"),
        );
      expect(Number.parseFloat(await barH())).toBeGreaterThan(112 - 32);
      await page.locator(".cms-bar").getByRole("button", { name: "Done" }).click();
      await expect(page.locator(".cms-bar")).toBeHidden();
      await twoFrames(page);
      expect(await barH()).toBe("");
      // A publish outside editing that conflicts offers its review sheet: it opens with the bar hidden.
      await demo.content("POST", "field", { key: STACK, path: "title", value: "Changed elsewhere" });
      await page.evaluate(() =>
        (window as unknown as { demoEditor: { api: { publish(key: string): Promise<void> } } }).demoEditor.api
          .publish("pages/stack")
          .catch(() => undefined),
      );
      await page.locator(".cms-toast").getByRole("button", { name: "Review changes" }).click();
      await expect(page.locator(".cms-sheet")).toBeVisible();
      await twoFrames(page);
      const sheet = await page.locator(".cms-sheet").boundingBox();
      if (!sheet) throw new Error("no sheet box");
      // Two controls and a gap up (2 × 44 + 24), plus no inset term at 1280 × 800 (as on main).
      expect(Math.abs(sheet.y + sheet.height - (800 - 112))).toBeLessThan(1);
    });
  });

  test.describe("at 390 x 844", () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

    test("B18: on the phone the Publish sheet is a bottom sheet over the bar: on top and whole", async ({
      page,
      demo,
    }) => {
      await openPublishWithRow(page, demo);
      const found = await page.evaluate(() => {
        const sheet = document.querySelector(".cms-sheet");
        if (!sheet) return undefined;
        const box = sheet.getBoundingClientRect();
        const inset = 4;
        const points = [
          [box.left + inset, box.top + inset],
          [box.right - inset, box.top + inset],
          [box.left + inset, box.bottom - inset],
          [box.right - inset, box.bottom - inset],
          [(box.left + box.right) / 2, (box.top + box.bottom) / 2],
        ];
        return {
          covered: points.filter(([x, y]) => !sheet.contains(document.elementFromPoint(x ?? 0, y ?? 0))).length,
          box: { t: box.top, b: box.bottom, l: box.left, r: box.right },
          width: window.innerWidth,
          height: window.innerHeight,
        };
      });
      expect(found).toBeDefined();
      if (!found) return;
      expect(found.covered, "nothing paints over the sheet").toBe(0);
      expect(found.box.t).toBeGreaterThanOrEqual(0);
      expect(found.box.l).toBeGreaterThanOrEqual(0);
      expect(found.box.r).toBeLessThanOrEqual(found.width + 1);
      expect(found.box.b).toBeLessThanOrEqual(found.height + 1);
    });
  });
});
