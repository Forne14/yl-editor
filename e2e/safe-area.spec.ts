// #69: the chrome stays clear of the safe area insets a `viewport-fit=cover` page gets on a phone with a notch, a
// rounded corner or a home indicator, and is where it always was when there are none. Geometry, so it is proved here
// only. Playwright can't set insets in Firefox or WebKit, so chrome.css is served with each `env(safe-area-inset-X)`
// replaced by a length; the last test checks the real `env()` in Chromium.
import { expect, test, type Demo } from "./fixtures.ts";
import type { Locator, Page } from "@playwright/test";

interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface Screen {
  name: string;
  width: number;
  height: number;
  insets: Insets;
}

const NONE: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
const LANDSCAPE: Screen = {
  name: "iPhone landscape",
  width: 844,
  height: 390,
  insets: { top: 0, right: 47, bottom: 21, left: 47 },
};
const PORTRAIT: Screen = {
  name: "iPhone portrait",
  width: 390,
  height: 844,
  insets: { top: 47, right: 0, bottom: 34, left: 0 },
};
/** One cutout, on one side: the two side insets differ. */
const ONE_SIDE: Screen = { ...LANDSCAPE, name: "one cutout", insets: { top: 0, right: 0, bottom: 21, left: 47 } };
/** Over 40em with a top inset, which a phone on its side doesn't have. */
const TABLET: Screen = {
  name: "tablet",
  width: 1024,
  height: 768,
  insets: { top: 24, right: 0, bottom: 20, left: 0 },
};
/** Under 40em with side insets: a small phone on its side. */
const SMALL_LANDSCAPE: Screen = { ...LANDSCAPE, name: "small phone landscape", width: 600 };
const ZERO: Screen = { ...LANDSCAPE, name: "no insets", insets: NONE };
const ZERO_NARROW: Screen = { ...PORTRAIT, name: "no insets, narrow", insets: NONE };
const DESKTOP: Screen = { name: "desktop", width: 1280, height: 800, insets: NONE };

const WIDE = [LANDSCAPE, ONE_SIDE, TABLET, ZERO];
const NARROW = [PORTRAIT, SMALL_LANDSCAPE, ZERO_NARROW];

/** --cms-space-4, the gap the surfaces keep where the inset is smaller; --cms-space-1 above the toolbar. */
const GAP = 16;
const TOOLBAR_GAP = 4;
/** --cms-space-2, the gap a toolbar tooltip keeps from the window's edge where the inset is smaller. */
const TOOLTIP_GAP = 8;

/**
 * Opens the editor on `screen`, with its insets in chrome.css and `theme`, a host's rules, after it. Call it again for
 * the next screen.
 */
async function openOn(
  page: Page,
  demo: Demo,
  screen: Screen,
  options: Parameters<Demo["openEditor"]>[0] = {},
  theme = "",
): Promise<void> {
  await page.unroute("**/pkg/chrome/chrome.css");
  await page.route("**/pkg/chrome/chrome.css", async (route) => {
    const response = await route.fetch();
    const css = await response.text();
    const body = css.replace(
      /env\(safe-area-inset-(top|right|bottom|left)\)/g,
      (_, side: keyof Insets) => `${screen.insets[side]}px`,
    );
    await route.fulfill({ response, body: `${body}\n${theme}` });
  });
  await page.setViewportSize({ width: screen.width, height: screen.height });
  await demo.openEditor(options);
}

/**
 * How far each edge of the surface is from the same edge of the window, once it has stopped moving. In whole pixels:
 * engines round a percentage of a fractional size differently.
 */
async function edges(surface: Locator): Promise<Insets & { width: number; height: number }> {
  await expect(surface).toBeVisible();
  return surface.evaluate(async (node) => {
    await Promise.allSettled(node.getAnimations().map((animation) => animation.finished));
    const rect = node.getBoundingClientRect();
    // "+ 0" turns -0 into 0.
    const round = (value: number) => Math.round(value) + 0;
    return {
      top: round(rect.top),
      right: round(innerWidth - rect.right),
      bottom: round(innerHeight - rect.bottom),
      left: round(rect.left),
      width: round(rect.width),
      height: round(rect.height),
    };
  });
}

/** The surface's visible controls (itself, when it is one) that reach into an inset, or that it has none to check. */
async function controlsInInsets(surface: Locator, insets: Insets): Promise<string[]> {
  return surface.evaluate((node, inset) => {
    const controls = [node, ...node.querySelectorAll("*")].filter(
      (control) => control.matches("button, input, select, textarea, a[href]") && control.getClientRects().length > 0,
    );
    if (controls.length === 0) return ["no controls"];
    return controls.flatMap((control) => {
      const rect = control.getBoundingClientRect();
      const room = [
        rect.top - inset.top,
        innerWidth - inset.right - rect.right,
        innerHeight - inset.bottom - rect.bottom,
        rect.left - inset.left,
      ].map((value) => Math.round(value));
      return room.some((value) => value < 0) ? [`${control.textContent || control.tagName}: ${room.join(" ")}`] : [];
    });
  }, insets);
}

const bar = (page: Page) => page.locator(".cms-bar");
/** The sheet's bottom over 40em (B18, #83): two controls and a gap up, or the bar's height and a gap each side when the
 * bar is taller (it wraps on narrow wide screens, and grows with a stacked list's row), plus what the inset lifts it by. */
async function sheetBottom(page: Page, insetBottom: number): Promise<number> {
  const barHeight = (await edges(bar(page))).height;
  return Math.round(Math.max(2 * 44 + 24, barHeight + 2 * GAP) + Math.max(0, insetBottom - GAP));
}
const enter = (page: Page) => page.locator(".cms-enter");
const toast = (page: Page) => page.locator(".cms-toast");
const sheet = (page: Page) => page.locator(".cms-sheet");
const popover = (page: Page) => page.locator(".cms-popover");
const toolbar = (page: Page) => page.locator(".cms-toolbar");
const price = (page: Page) => page.locator("#home-price");
const lede = (page: Page) => page.locator(".lede");

/** Takes a field out of the page's flow, to a place in the document. */
const moveTo = (field: Locator, place: { left: number; top: number }) =>
  field.evaluate((node: HTMLElement, { left, top }) => {
    node.style.setProperty("position", "absolute");
    node.style.setProperty("margin", "0");
    node.style.setProperty("top", `${top}px`);
    node.style.setProperty("left", `${left}px`);
  }, place);

/** Opens a field from the keyboard, so the browser doesn't scroll to reach it. */
async function open(page: Page, field: Locator): Promise<void> {
  await field.evaluate((node: HTMLElement) => node.focus({ preventScroll: true }));
  await page.keyboard.press("Enter");
}

async function openPrice(page: Page): Promise<void> {
  await open(page, price(page));
  await expect(popover(page).getByRole("spinbutton")).toBeFocused();
}

async function closePopover(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(popover(page)).toHaveCount(0);
}

async function openToolbar(page: Page): Promise<void> {
  await open(page, lede(page));
  await expect(toolbar(page)).toBeVisible();
  await expect(lede(page)).toBeFocused();
}

async function closeToolbar(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(toolbar(page)).toHaveCount(0);
}

const openRevisions = (page: Page) => bar(page).getByRole("button", { name: "Revisions" }).click();

/** A failed save's toast, which has buttons and stays. Route the save to fail first. */
async function failedSaveToast(page: Page): Promise<void> {
  await openPrice(page);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("77");
  await page.keyboard.press("Enter");
  await expect(toast(page)).toHaveAttribute("data-kind", "error");
}

/** `--cms-toast-max-w`'s default, 40rem, in pixels. */
const toastCap = (page: Page) =>
  page.evaluate(() => 40 * parseFloat(getComputedStyle(document.documentElement).fontSize));

/** The toast's width: 40rem, or the window less the larger side's gap where that is less. Centred. */
async function expectToastAtCap(page: Page, screen: Screen): Promise<void> {
  const side = Math.max(GAP, screen.insets.left, screen.insets.right);
  const width = Math.min(await toastCap(page), screen.width - 2 * side);
  const box = await edges(toast(page));
  expect(Math.abs(box.width - width), `${box.width}px wide, not ${width}px`).toBeLessThanOrEqual(1);
  expect(Math.abs(box.left - box.right)).toBeLessThanOrEqual(1);
}

/** Larger text, as a reader may set it, so surfaces sized in em reach their caps. It moves no media query. */
const largeText = (page: Page, size: string) =>
  page.evaluate((value) => document.documentElement.style.setProperty("font-size", value), size);

test("the Edit button keeps its gap or the inset, whichever is larger, at the right and bottom", async ({
  page,
  demo,
}) => {
  for (const screen of [...WIDE, ...NARROW]) {
    await test.step(screen.name, async () => {
      await openOn(page, demo, screen);
      await bar(page).getByRole("button", { name: "Done" }).click();
      expect(await edges(enter(page))).toMatchObject({
        right: Math.max(GAP, screen.insets.right),
        bottom: Math.max(GAP, screen.insets.bottom),
      });
      expect(await controlsInInsets(enter(page), screen.insets)).toEqual([]);
    });
  }
});

test("over 40em the bar keeps its gap or the inset, whichever is larger, at the left, right and bottom", async ({
  page,
  demo,
}) => {
  for (const screen of WIDE) {
    await test.step(screen.name, async () => {
      await openOn(page, demo, screen);
      expect(await edges(bar(page))).toMatchObject({
        left: Math.max(GAP, screen.insets.left),
        right: Math.max(GAP, screen.insets.right),
        bottom: Math.max(GAP, screen.insets.bottom),
      });
      expect(await controlsInInsets(bar(page), screen.insets)).toEqual([]);
    });
  }
});

test("the toast keeps its gap or the inset at the top, and is never wider than the larger side inset allows", async ({
  page,
  demo,
  guard,
}) => {
  guard.allowFailedRequests();
  await page.route("**/api/content/field", (route) => route.fulfill({ status: 500, json: {} }));
  for (const screen of [...WIDE, ...NARROW]) {
    await test.step(screen.name, async () => {
      await openOn(page, demo, screen);
      await failedSaveToast(page);
      const box = await edges(toast(page));
      expect(box.top).toBe(Math.max(GAP, screen.insets.top));
      expect(Math.abs(box.left - box.right)).toBeLessThanOrEqual(1);
      expect(await controlsInInsets(toast(page), screen.insets)).toEqual([]);
      // A word that can't wrap takes the toast to its cap: 40rem, or the window less its gaps where that is less.
      await toast(page)
        .locator(".cms-toast__message")
        .evaluate((node) => {
          node.textContent = "x".repeat(400);
        });
      await expectToastAtCap(page, screen);
      // ...and wraps inside it, rather than running past its edge.
      expect(
        await toast(page)
          .locator(".cms-toast__message")
          .evaluate((node) => {
            const toastNode = node.closest(".cms-toast") as HTMLElement;
            const padding = parseFloat(getComputedStyle(toastNode).paddingRight);
            return node.getBoundingClientRect().right - (toastNode.getBoundingClientRect().right - padding);
          }),
      ).toBeLessThanOrEqual(1);
    });
  }
});

test("a long toast uses its full width up to the cap, and on a phone each button stays on one line", async ({
  page,
  demo,
  guard,
}) => {
  guard.allowFailedRequests();
  await page.route("**/api/content/field", (route) => route.fulfill({ status: 500, json: {} }));
  for (const screen of [PORTRAIT, ZERO_NARROW, SMALL_LANDSCAPE, LANDSCAPE, DESKTOP]) {
    await test.step(screen.name, async () => {
      await openOn(page, demo, screen);
      await failedSaveToast(page);
      // Each button's text on one line, with the default strings: centring once halved the room they wrap in.
      const lines = await toast(page)
        .locator(".cms-toast__actions button")
        .evaluateAll((buttons) =>
          buttons.map((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
          }),
        );
      expect(lines.length).toBeGreaterThan(0);
      expect(
        lines.every((count) => count === 1),
        `lines per button: ${lines.join(", ")}`,
      ).toBe(true);
      await toast(page)
        .locator(".cms-toast__message")
        .evaluate((node) => {
          node.textContent = "Somebody else saved this field while you were editing it. ".repeat(6);
        });
      await expectToastAtCap(page, screen);
      expect(await controlsInInsets(toast(page), screen.insets)).toEqual([]);
    });
  }
});

test("a toast with no buttons has no empty actions row", async ({ page, demo, guard }) => {
  guard.allowFailedRequests();
  await page.route("**/api/content/field", (route) => route.fulfill({ status: 500, json: {} }));
  await openOn(page, demo, ZERO);
  await failedSaveToast(page);
  const actions = toast(page).locator(".cms-toast__actions");
  await actions.evaluate((node) => node.replaceChildren());
  // Long enough to wrap: an empty actions row would then wrap below it, with the row gap above it.
  await toast(page)
    .locator(".cms-toast__message")
    .evaluate((node) => {
      node.textContent = "A message long enough to fill the toast's width and wrap. ".repeat(4);
    });
  await expect(actions).toBeHidden();
  // The message and the toast's padding, --cms-space-2 above and below: no row gap, no row.
  const message = await edges(toast(page).locator(".cms-toast__message"));
  expect(Math.abs((await edges(toast(page))).height - (message.height + 16))).toBeLessThanOrEqual(1);
});

test("over 40em the sheet rises with the bar and keeps its gap or the inset at the right", async ({ page, demo }) => {
  for (const screen of WIDE) {
    await test.step(screen.name, async () => {
      await openOn(page, demo, screen);
      await openRevisions(page);
      expect(await edges(sheet(page))).toMatchObject({
        right: Math.max(GAP, screen.insets.right),
        bottom: await sheetBottom(page, screen.insets.bottom),
      });
      expect(await controlsInInsets(sheet(page), screen.insets)).toEqual([]);
    });
  }
});

test("over 40em a sheet with more than fits is capped by the insets in both directions", async ({ page, demo }) => {
  const short: Screen = { ...ZERO, name: "no insets, 300px high", height: 300 };
  const shortTablet: Screen = { ...TABLET, name: "top inset, 320px high", width: 844, height: 320 };
  for (const screen of [LANDSCAPE, ONE_SIDE, shortTablet, short, ZERO]) {
    await test.step(screen.name, async () => {
      await openOn(page, demo, screen);
      // Filled after it opens, then the text is enlarged, so the bar's own buttons stay easy to press.
      await openRevisions(page);
      await largeText(page, "200%");
      await sheet(page)
        .locator(".cms-sheet__body")
        .evaluate((node: HTMLElement) => node.style.setProperty("min-height", "2000px"));
      const box = await edges(sheet(page));
      expect(box).toMatchObject({
        left: Math.max(GAP, screen.insets.left),
        right: Math.max(GAP, screen.insets.right),
      });
      const room = screen.height - box.bottom - screen.insets.top;
      expect(box.height).toBeCloseTo(Math.min(0.7 * screen.height, room), 0);
      expect(box.top).toBeGreaterThanOrEqual(screen.insets.top);
    });
  }
});

test("under 40em the bar, sheet and popover fill the insets, and their controls stay out of them", async ({
  page,
  demo,
}) => {
  for (const screen of NARROW) {
    await test.step(screen.name, async () => {
      await openOn(page, demo, screen);
      const filled = { left: 0, right: 0, bottom: 0 };
      const sides = (gap: number) => ({
        left: Math.max(gap, screen.insets.left),
        right: Math.max(gap, screen.insets.right),
      });
      expect(await edges(bar(page))).toMatchObject(filled);
      expect(await edges(bar(page).locator(".cms-bar__actions"))).toMatchObject(sides(GAP));
      expect(await controlsInInsets(bar(page), screen.insets)).toEqual([]);

      await openPrice(page);
      expect(await edges(popover(page))).toMatchObject(filled);
      expect(await edges(popover(page).getByRole("spinbutton"))).toMatchObject(sides(12));
      expect(await controlsInInsets(popover(page), screen.insets)).toEqual([]);
      await closePopover(page);

      await openRevisions(page);
      expect(await edges(sheet(page))).toMatchObject(filled);
      expect(await edges(sheet(page).locator(".cms-sheet__header"))).toMatchObject(sides(GAP));
      expect(await controlsInInsets(sheet(page), screen.insets)).toEqual([]);
    });
  }
});

test("over 40em the popover is under its field, held inside the window and the insets at both sides", async ({
  page,
  demo,
}) => {
  for (const screen of WIDE) {
    await test.step(screen.name, async () => {
      await openOn(page, demo, screen);
      for (const { from, expected } of [
        { from: 120, expected: { left: 120 } },
        // At the left edge, and partly past it: at the inset, which may be zero.
        { from: 0, expected: { left: screen.insets.left } },
        { from: -30, expected: { left: screen.insets.left } },
        { from: screen.width - 60, expected: { right: Math.max(GAP, screen.insets.right) } },
      ]) {
        await moveTo(price(page), { left: from, top: 40 });
        await openPrice(page);
        expect(await edges(popover(page)), `field at ${from}`).toMatchObject(expected);
        expect(await controlsInInsets(popover(page), screen.insets)).toEqual([]);
        await closePopover(page);
      }
    });
  }
});

test("on a page scrolled sideways the popover is held inside the window, not the document", async ({ page, demo }) => {
  for (const screen of WIDE) {
    await test.step(screen.name, async () => {
      await openOn(page, demo, screen);
      await page.evaluate(() => {
        document.body.style.setProperty("width", "3000px");
      });
      for (const { from, expected } of [
        { from: 120, expected: { left: 120 } },
        { from: -10, expected: { left: screen.insets.left } },
        { from: screen.width - 60, expected: { right: Math.max(GAP, screen.insets.right) } },
      ]) {
        await moveTo(price(page), { left: 700 + from, top: 40 });
        await price(page).evaluate((node: HTMLElement) => node.style.setProperty("min-width", "80px"));
        await page.evaluate(() => window.scrollTo(700, 0));
        // A press on the part in the window: a key would first scroll the whole field into view in Firefox and WebKit.
        await page.mouse.click(from + 30, 50);
        await expect(popover(page).getByRole("spinbutton")).toBeFocused();
        expect(await edges(popover(page)), `field at ${from}`).toMatchObject(expected);
        expect(await page.evaluate(() => window.scrollX)).toBe(700);
        await closePopover(page);
      }
    });
  }
});

test("over 40em a popover as wide as the window ends at the gap or the inset on both sides", async ({ page, demo }) => {
  for (const screen of [LANDSCAPE, ONE_SIDE, ZERO]) {
    for (const field of ["#home-price", "#gallery-hero"]) {
      await test.step(`${screen.name}, ${field}`, async () => {
        await openOn(page, demo, screen, { media: true });
        await largeText(page, "400%");
        await open(page, page.locator(field));
        expect(await edges(popover(page))).toMatchObject({
          left: Math.max(GAP, screen.insets.left),
          right: Math.max(GAP, screen.insets.right),
        });
      });
    }
  }
});

/** The popover starts `--cms-space-2` under its field, wherever that is now. */
async function expectUnderPrice(page: Page): Promise<void> {
  await expect(async () => {
    const field = await edges(price(page));
    const box = await edges(popover(page));
    expect(Math.abs(box.top - (field.top + field.height + 8))).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 5000 });
}

test("turning the phone from portrait to landscape leaves an open popover under its field, which has moved", async ({
  page,
  demo,
}) => {
  await openOn(page, demo, ZERO_NARROW);
  // The host's layout depends on the window's height, so the field isn't where it was.
  await page.locator(".facts").evaluate((node: HTMLElement) => node.style.setProperty("margin-top", "30vh"));
  await openPrice(page);
  const before = await price(page).evaluate((node) => node.getBoundingClientRect().top + scrollY);
  await page.setViewportSize({ width: ZERO.width, height: ZERO.height });
  await expect(popover(page)).toHaveCSS("position", "absolute");
  await expectUnderPrice(page);
  expect((await edges(popover(page))).left).toBe((await edges(price(page))).left);
  const after = await price(page).evaluate((node) => node.getBoundingClientRect().top + scrollY);
  expect(Math.abs(after - before)).toBeGreaterThan(50);
});

test("on a page whose body is positioned and centred the popover is under its field and inside the window", async ({
  page,
  demo,
}) => {
  await openOn(page, demo, { name: "desktop", width: 1400, height: 800, insets: NONE });
  await page.evaluate(() => {
    for (const [name, value] of Object.entries({
      position: "relative",
      "max-width": "1000px",
      "min-height": "3000px",
      margin: "0 auto",
      border: "10px solid",
    }))
      document.body.style.setProperty(name, value);
    window.scrollTo(0, 100);
  });
  // In the body's coordinates, whose left edge is near 200 in the window.
  await moveTo(price(page), { left: 1120, top: 300 });
  await openPrice(page);
  expect((await edges(popover(page))).right).toBe(GAP);
  await expectUnderPrice(page);
  await closePopover(page);

  await moveTo(price(page), { left: 100, top: 300 });
  await openPrice(page);
  await expectUnderPrice(page);
  expect((await edges(popover(page))).left).toBe((await edges(price(page))).left);
});

test("an open popover follows the window's width at once: only its opacity is transitioned", async ({ page, demo }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openOn(page, demo, { ...LANDSCAPE, width: 1000 });
  await moveTo(price(page), { left: 600, top: 40 });
  await openPrice(page);
  expect(await popover(page).evaluate((node) => getComputedStyle(node).transitionProperty)).toBe("opacity");
  expect(await edges(popover(page))).toMatchObject({ right: 47 });
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(() => edges(popover(page))).toMatchObject({ right: 47 });
});

for (const { name, screen } of [
  { name: "over 40em", screen: LANDSCAPE },
  // Short, so the bottom sheet overflows once the line shows and has to scroll inside itself.
  { name: "under 40em", screen: { ...PORTRAIT, height: 200 } },
]) {
  test(`${name}, the popover's actions scrolled into view stop above the bottom inset`, async ({ page, demo }) => {
    await openOn(page, demo, screen);
    await openPrice(page);
    const cancel = popover(page).getByRole("button", { name: "Cancel" });
    // Cancel only just fits: the line under the input then pushes it out, and the popover scrolls it back.
    await cancel.evaluate((node) => window.scrollBy(0, node.getBoundingClientRect().bottom - innerHeight + 4));
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("1e");
    await page.keyboard.press("Enter");
    await expect(popover(page).locator(".cms-error")).toBeVisible();
    await expect.poll(async () => (await edges(cancel)).bottom).toBeGreaterThanOrEqual(screen.insets.bottom);
  });
}

test("over 40em the toolbar is above its field, held inside the window and the insets at the left, right and top", async ({
  page,
  demo,
}) => {
  for (const screen of WIDE) {
    await test.step(screen.name, async () => {
      await openOn(page, demo, screen);
      const keepTop = Math.max(TOOLBAR_GAP, screen.insets.top);
      const height = screen.height;
      for (const { at, expected } of [
        { at: { left: 100, top: 200 }, expected: { left: 100, bottom: height - 200 + TOOLBAR_GAP } },
        { at: { left: 0, top: 200 }, expected: { left: Math.max(GAP, screen.insets.left) } },
        { at: { left: screen.width - 100, top: 200 }, expected: { right: Math.max(GAP, screen.insets.right) } },
        { at: { left: 100, top: 10 }, expected: { top: keepTop } },
      ]) {
        await moveTo(lede(page), at);
        await openToolbar(page);
        expect(await edges(toolbar(page)), `field at ${at.left}, ${at.top}`).toMatchObject(expected);
        expect(await controlsInInsets(toolbar(page), screen.insets)).toEqual([]);
        await closeToolbar(page);
      }
      // It stays at the top while its field scrolls past.
      await page.evaluate(() => document.body.style.setProperty("min-height", "3000px"));
      await moveTo(lede(page), { left: 100, top: 200 });
      await openToolbar(page);
      await page.evaluate(() => window.scrollTo(0, 190));
      await expect.poll(() => edges(toolbar(page))).toMatchObject({ top: keepTop });
    });
  }
});

test("over 40em a toolbar as wide as the window ends at the gap or the inset on both sides", async ({ page, demo }) => {
  for (const screen of [LANDSCAPE, ONE_SIDE, ZERO]) {
    await test.step(screen.name, async () => {
      await openOn(page, demo, screen);
      await largeText(page, "400%");
      await openToolbar(page);
      expect(await edges(toolbar(page))).toMatchObject({
        left: Math.max(GAP, screen.insets.left),
        right: Math.max(GAP, screen.insets.right),
      });
    });
  }
});

test("under 40em the docked toolbar fills the insets, and its buttons stay out of them", async ({ page, demo }) => {
  for (const screen of NARROW) {
    await test.step(screen.name, async () => {
      await openOn(page, demo, screen);
      await openToolbar(page);
      expect(await edges(toolbar(page))).toMatchObject({ top: 0, left: 0, right: 0 });
      expect(await edges(toolbar(page).getByRole("button", { name: "Bold" }))).toMatchObject({
        top: Math.max(TOOLBAR_GAP, screen.insets.top),
        left: Math.max(TOOLBAR_GAP, screen.insets.left),
      });
      expect(await controlsInInsets(toolbar(page), screen.insets)).toEqual([]);
    });
  }
});

const tooltip = (page: Page) => toolbar(page).locator(".cms-tooltip");

/** Shows the first toolbar button's tooltip (Bold, by Alt+F10) or the last's (Done, by ArrowLeft from Bold). */
async function showTooltip(page: Page, name: "Bold" | "Done"): Promise<Locator> {
  await page.keyboard.press("Alt+F10");
  await expect(toolbar(page).getByRole("button", { name: "Bold", exact: true })).toBeFocused();
  if (name === "Done") await page.keyboard.press("ArrowLeft");
  const button = toolbar(page).getByRole("button", { name, exact: true });
  await expect(button).toBeFocused();
  await expect(tooltip(page)).toHaveText(new RegExp(`^${name}`));
  return button;
}

/** The first Esc hides the tooltip, the second goes back to the text, the third ends the edit. */
async function closeToolbarFromButton(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(lede(page)).toBeFocused();
  await closeToolbar(page);
}

/** The tooltip keeps max(8px, the side's inset) from both edges of the window, and still overlaps the button it names. */
async function expectTooltipInside(page: Page, button: Locator, insets: Insets): Promise<void> {
  const tip = await edges(tooltip(page));
  const box = await edges(button);
  const label = `${await tooltip(page).textContent()}: ${tip.left} | ${tip.width} | ${tip.right}`;
  expect(tip.left, label).toBeGreaterThanOrEqual(Math.max(TOOLTIP_GAP, insets.left));
  expect(tip.right, label).toBeGreaterThanOrEqual(Math.max(TOOLTIP_GAP, insets.right));
  const window = tip.left + tip.width + tip.right;
  expect(tip.left + box.right, label).toBeLessThan(window);
  expect(box.left + tip.right, label).toBeLessThan(window);
}

/** Bold's and Done's tooltips, on the toolbar of the lede where it is now. */
async function expectFirstAndLastTooltipsInside(page: Page, insets: Insets): Promise<void> {
  await openToolbar(page);
  await expectTooltipInside(page, await showTooltip(page, "Bold"), insets);
  await expectTooltipInside(page, await showTooltip(page, "Done"), insets);
  await closeToolbarFromButton(page);
}

/** A host theme that borders the toolbar: the tooltip is placed from its padding box, inside the border. */
const BORDERED_TOOLBAR = ".cms-toolbar { border: 12px solid currentColor; }";

// One test per screen: each opens the editor four times, and all of them in one test ran close to the time limit.
for (const screen of NARROW) {
  test(`under 40em the docked toolbar's first and last tooltips stay inside the window and the insets: ${screen.name}`, async ({
    page,
    demo,
  }) => {
    for (const theme of ["", BORDERED_TOOLBAR]) {
      await test.step(theme ? "bordered toolbar" : "plain toolbar", async () => {
        await openOn(page, demo, screen, {}, theme);
        await expectFirstAndLastTooltipsInside(page, screen.insets);
      });
    }
  });
}

for (const screen of [...WIDE, DESKTOP]) {
  test(`over 40em the floating toolbar's first and last tooltips stay inside the window and the insets at either edge: ${screen.name}`, async ({
    page,
    demo,
  }) => {
    for (const theme of ["", BORDERED_TOOLBAR]) {
      await test.step(theme ? "bordered toolbar" : "plain toolbar", async () => {
        await openOn(page, demo, screen, {}, theme);
        for (const left of [0, screen.width - 100]) {
          await moveTo(lede(page), { left, top: 200 });
          await expectFirstAndLastTooltipsInside(page, screen.insets);
        }
      });
    }
  });
}

test("a tooltip showing while the window is resized is placed again with its toolbar, inside the window", async ({
  page,
  demo,
}) => {
  // Floating at the left edge, then docked; docked, then floating at the right edge.
  for (const { name, from, to, left } of [
    { name: "Bold" as const, from: ZERO, to: ZERO_NARROW, left: 0 },
    { name: "Done" as const, from: ZERO_NARROW, to: ZERO, left: ZERO.width - 100 },
  ]) {
    await test.step(`${name}, ${from.width}px to ${to.width}px`, async () => {
      await openOn(page, demo, from);
      await moveTo(lede(page), { left, top: 200 });
      await openToolbar(page);
      const button = await showTooltip(page, name);
      await expectTooltipInside(page, button, from.insets);
      await page.setViewportSize({ width: to.width, height: to.height });
      await expect(async () => {
        await expect(button).toBeFocused();
        await expectTooltipInside(page, button, to.insets);
      }).toPass({ timeout: 5000 });
    });
  }
});

test("the browser's own env() insets reach the bar, sheet, toolbar, popover and Edit button, and turning the phone moves an open one", async ({
  page,
  demo,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "only Chromium can be given insets (CDP)");
  const cdp = await page.context().newCDPSession(page);
  const turn = async (screen: Screen) => {
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: screen.insets });
    await page.setViewportSize({ width: screen.width, height: screen.height });
  };
  await turn(LANDSCAPE);
  // The demo doesn't opt in to the insets; a host does, with viewport-fit=cover.
  await page.route(/\/\?edit=1/, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace("initial-scale=1", "initial-scale=1, viewport-fit=cover");
    await route.fulfill({ response, body });
  });
  await demo.openEditor();
  expect(await edges(bar(page))).toMatchObject({ left: 47, right: 47, bottom: 21 });
  await openRevisions(page);
  expect(await edges(sheet(page))).toMatchObject({
    right: 47,
    bottom: await sheetBottom(page, LANDSCAPE.insets.bottom),
  });

  await moveTo(lede(page), { left: 0, top: 200 });
  await openToolbar(page);
  expect(await edges(toolbar(page))).toMatchObject({ left: 47 });
  await turn(PORTRAIT);
  await expect.poll(() => edges(toolbar(page))).toMatchObject({ top: 0, left: 0, right: 0 });
  expect(await controlsInInsets(toolbar(page), PORTRAIT.insets)).toEqual([]);
  await closeToolbar(page);

  await turn(LANDSCAPE);
  await moveTo(price(page), { left: 780, top: 40 });
  await openPrice(page);
  expect(await edges(popover(page))).toMatchObject({ right: 47 });
  await turn(PORTRAIT);
  await expect.poll(() => edges(popover(page))).toMatchObject({ left: 0, right: 0, bottom: 0 });
  expect(await controlsInInsets(popover(page), PORTRAIT.insets)).toEqual([]);
  await turn(LANDSCAPE);
  await expect.poll(() => edges(popover(page))).toMatchObject({ right: 47 });
  await closePopover(page);

  await bar(page).getByRole("button", { name: "Done" }).click();
  expect(await edges(enter(page))).toMatchObject({ right: 47, bottom: 21 });
});
