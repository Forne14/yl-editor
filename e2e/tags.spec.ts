// Compact tag chips (#81, docs/specs/artefacts/2026-12-compact-chips-r2.html → 8 · Done when): what happy-dom can't
// prove. The remove target's size with a mouse and on touch, that no target covers another target, another chip or any
// tag's text, when the badge shows, the keys in a real browser, removal by hover-click, keyboard and tap, axe on the open
// popover, and the badge inside the 390px bottom sheet. The key rules themselves are src/chrome/tags-core.test.ts.
import { axeChrome, FIREFOX_AXE_SEGFAULT } from "./chrome-states.ts";
import { expect, test, type Demo } from "./fixtures.ts";
import type { Locator, Page } from "@playwright/test";

const HOME = "pages/home";
/** Enough tags for several rows at every width, and one long enough to wrap inside its chip. */
const MANY = [
  "design",
  "print",
  "zine",
  "risograph",
  "letterpress",
  "bookbinding",
  "typography",
  "a long tag pasted from the spring programme notes, kept whole",
];

const popover = (page: Page) => page.locator(".cms-popover:not(.cms-popover--note)");
const chip = (page: Page, name: string) => popover(page).locator(".cms-chip", { hasText: name });
const removeButton = (page: Page, name: string) => popover(page).getByRole("button", { name: `Remove ${name}` });

async function expectDraft(demo: Demo, value: unknown): Promise<void> {
  await expect
    .poll(async () => ((await demo.readDoc(HOME))?.draft as Record<string, unknown> | undefined)?.["tags"])
    .toEqual(value);
}

/** Opens the tags popover and waits for its input. The demo's tags are "bakery" and "local". */
async function openTags(page: Page, demo: Demo): Promise<Locator> {
  await demo.openEditor();
  await page.locator("#home-tags").click();
  const input = popover(page).getByRole("textbox", { name: "Add tag" });
  await expect(input).toBeFocused();
  return input;
}

/** Adds `tags` through the input: one value with commas, as a paste would be. */
async function addTags(input: Locator, tags: readonly string[]): Promise<void> {
  // A comma inside a tag would split it: the long tag's comma is part of the fixture's words, so swap it out.
  await input.fill(`${tags.map((tag) => tag.replaceAll(",", ";")).join(",")},`);
  await expect(input).toHaveValue("");
}

/**
 * The ruled hit map, from rendered boxes: how many targets overlap a target, another chip, any tag's text, or the
 * popover's title above the chips (PR #85 review round 4).
 */
const overlaps = (page: Page) =>
  page.evaluate(() => {
    const overlap = (a: DOMRect, b: DOMRect) =>
      a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const chips = [...document.querySelectorAll(".cms-popover .cms-chip")].map((row) => ({
      chip: row.getBoundingClientRect(),
      // The text's line boxes, not its span's box, so a wrapped tag's empty corner doesn't count as text.
      lines: [...(row.querySelector(".cms-chip__label")?.getClientRects() ?? [])],
      target: row.querySelector(".cms-chip__remove")?.getBoundingClientRect() ?? new DOMRect(),
    }));
    const found: string[] = [];
    const title = document.querySelector(".cms-popover .cms-popover__title")?.getBoundingClientRect();
    chips.forEach((a, i) => {
      if (title && overlap(a.target, title)) found.push(`target ${i} over the title`);
    });
    chips.forEach((a, i) =>
      chips.forEach((b, j) => {
        if (b.lines.some((line) => overlap(a.target, line))) found.push(`target ${i} over the text of chip ${j}`);
        if (i === j) return;
        if (j > i && overlap(a.target, b.target)) found.push(`target ${i} over target ${j}`);
        if (overlap(a.target, b.chip)) found.push(`target ${i} over chip ${j}`);
      }),
    );
    return { count: chips.length, found };
  });

/** One target's rendered size, rounded to a tenth of a pixel: "24×24". */
const sizeOf = (target: Locator) =>
  target.evaluate((button) => {
    const { width, height } = button.getBoundingClientRect();
    return `${Math.round(width * 10) / 10}×${Math.round(height * 10) / 10}`;
  });

/** Each target's rendered size, rounded to a tenth of a pixel. */
const targetSizes = (page: Page) =>
  popover(page)
    .locator(".cms-chip__remove")
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const { width, height } = button.getBoundingClientRect();
        return `${Math.round(width * 10) / 10}×${Math.round(height * 10) / 10}`;
      }),
    );

test.describe("with a mouse", () => {
  test("the badge is hidden at rest and takes no pointer; on hover it shows, a 24 × 24 target", async ({
    page,
    demo,
  }) => {
    await openTags(page, demo);
    expect(await page.evaluate(() => matchMedia("(hover: hover)").matches)).toBe(true);
    const x = removeButton(page, "local");
    await expect(x).toHaveCSS("opacity", "0");
    await expect(x).toHaveCSS("pointer-events", "none");
    await chip(page, "local").hover();
    await expect(x).toHaveCSS("opacity", "1");
    await expect(x).toHaveCSS("pointer-events", "auto");
    // Once its pop-in has finished, the button's box is the target.
    await expect.poll(() => sizeOf(x)).toBe("24×24");
    // The other chip's badge stays hidden.
    await expect(removeButton(page, "bakery")).toHaveCSS("opacity", "0");
  });

  test("a hovered target covers no other chip and no tag's text, across several rows", async ({ page, demo }) => {
    const input = await openTags(page, demo);
    await addTags(input, MANY);
    // Each badge in turn, hovered, at its full size: only one shows at a time with a mouse.
    for (const name of ["bakery", "zine", "bookbinding"]) {
      await chip(page, name).hover();
      await expect.poll(() => sizeOf(removeButton(page, name))).toBe("24×24");
      const { found } = await overlaps(page);
      // Hidden targets are scaled down; the hovered one is what a click can reach. Only its overlaps count here.
      const index = await chip(page, name).evaluate((row) => [...row.parentElement!.children].indexOf(row));
      expect(found.filter((line) => line.startsWith(`target ${index} `))).toEqual([]);
    }
  });

  test("a hover and click on the × removes the tag at once, announces it and focuses the input", async ({
    page,
    demo,
  }) => {
    const input = await openTags(page, demo);
    await chip(page, "bakery").hover();
    await removeButton(page, "bakery").click();
    await expect(popover(page).locator(".cms-chip__label")).toHaveText(["local"]);
    await expect(input).toBeFocused();
    await expect(page.locator(".cms-live")).toHaveText("Removed bakery.");
    await page.keyboard.press("Enter");
    await expect(popover(page)).toHaveCount(0);
    await expectDraft(demo, ["local"]);
  });

  test("a chip with keyboard focus shows the ring and its badge", async ({ page, demo }) => {
    await openTags(page, demo);
    await page.keyboard.press("Backspace");
    const focused = chip(page, "local");
    await expect(focused).toBeFocused();
    expect(await focused.evaluate((row) => row.matches(":focus-visible"))).toBe(true);
    await expect(focused).toHaveCSS("outline-style", "solid");
    await expect(removeButton(page, "local")).toHaveCSS("opacity", "1");
    await expect(removeButton(page, "bakery")).toHaveCSS("opacity", "0");
  });
});

test.describe("the keys", () => {
  test("← → Home End move between chips, one Tab stop, and the stop stays where focus left it", async ({
    page,
    demo,
    browserName,
  }) => {
    const input = await openTags(page, demo);
    await addTags(input, ["print", "zine"]);
    const back = browserName === "webkit" ? "Alt+Shift+Tab" : "Shift+Tab";
    const forward = browserName === "webkit" ? "Alt+Tab" : "Tab";
    await page.keyboard.press(back);
    await expect(chip(page, "bakery")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(chip(page, "bakery")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(chip(page, "local")).toBeFocused();
    await page.keyboard.press("End");
    await expect(chip(page, "zine")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(chip(page, "zine")).toBeFocused();
    await page.keyboard.press("Home");
    await expect(chip(page, "bakery")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    // One Tab stop: Tab leaves the chips for the input, and Shift+Tab comes back to the chip last focused.
    await page.keyboard.press(forward);
    await expect(input).toBeFocused();
    await page.keyboard.press(back);
    await expect(chip(page, "local")).toBeFocused();
    await expect(popover(page).locator('.cms-chip[tabindex="0"]')).toHaveCount(1);
    expect(await demo.changes()).toEqual([]);
  });

  test("Delete and Backspace on a chip remove it: focus to the next, else the previous, else the input", async ({
    page,
    demo,
  }) => {
    const input = await openTags(page, demo);
    await addTags(input, ["print"]);
    // Backspace in the empty input focuses the last chip and removes nothing.
    await page.keyboard.press("Backspace");
    await expect(chip(page, "print")).toBeFocused();
    await expect(popover(page).locator(".cms-chip")).toHaveCount(3);
    await page.keyboard.press("Home");
    await page.keyboard.press("Delete");
    await expect(popover(page).locator(".cms-chip__label")).toHaveText(["local", "print"]);
    await expect(chip(page, "local")).toBeFocused();
    await expect(page.locator(".cms-live")).toHaveText("Removed bakery.");
    await page.keyboard.press("End");
    await page.keyboard.press("Backspace");
    await expect(chip(page, "local")).toBeFocused();
    await expect(page.locator(".cms-live")).toHaveText("Removed print.");
    await page.keyboard.press("Delete");
    await expect(popover(page).locator(".cms-chip")).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(page.locator(".cms-live")).toHaveText("Removed local.");
    // Backspace in an input with text deletes text, not a chip.
    await page.keyboard.type("rye");
    await page.keyboard.press("Backspace");
    await expect(input).toHaveValue("ry");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(popover(page)).toHaveCount(0);
    await expectDraft(demo, ["ry"]);
  });

  test("Esc on a focused chip cancels the whole edit and writes nothing", async ({ page, demo }) => {
    await openTags(page, demo);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Delete");
    await expect(popover(page).locator(".cms-chip")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(popover(page)).toHaveCount(0);
    await expect(page.locator("#home-tags")).toBeFocused();
    await expect(page.locator("#home-tags")).toHaveText("bakery, local");
    expect(await demo.changes()).toEqual([]);
  });
});

test.describe("axe on the open popover", () => {
  test("with a chip focused and its badge showing", async ({ page, demo, browserName }) => {
    test.skip(browserName === "firefox", FIREFOX_AXE_SEGFAULT);
    await openTags(page, demo);
    await page.keyboard.press("Backspace");
    await expect(removeButton(page, "local")).toHaveCSS("opacity", "1");
    expect(await axeChrome(page)).toEqual([]);
  });

  test("with every chip removed (the grid is hidden)", async ({ page, demo, browserName }) => {
    test.skip(browserName === "firefox", FIREFOX_AXE_SEGFAULT);
    await openTags(page, demo);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Delete");
    await page.keyboard.press("Delete");
    await expect(popover(page).getByRole("textbox", { name: "Add tag" })).toBeFocused();
    expect(await axeChrome(page)).toEqual([]);
  });
});

test.describe("on a touch screen, 1280px wide", () => {
  test.use({ hasTouch: true, viewport: { width: 1280, height: 800 } });

  test("every badge shows at rest, each a 44 × 44 target covering no other target, chip or tag's text", async ({
    page,
    demo,
  }) => {
    const input = await openTags(page, demo);
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    await addTags(input, MANY);
    for (const x of await popover(page).locator(".cms-chip__remove").all()) await expect(x).toHaveCSS("opacity", "1");
    expect(new Set(await targetSizes(page))).toEqual(new Set(["44×44"]));
    const { count, found } = await overlaps(page);
    expect(count).toBe(MANY.length + 2);
    expect(found).toEqual([]);
  });

  test("a tap on the × removes the tag and focuses the input", async ({ page, demo }) => {
    const input = await openTags(page, demo);
    await removeButton(page, "local").tap();
    await expect(popover(page).locator(".cms-chip__label")).toHaveText(["bakery"]);
    await expect(input).toBeFocused();
    await expect(page.locator(".cms-live")).toHaveText("Removed local.");
  });

  test("a tap on a tag's text removes nothing", async ({ page, demo }) => {
    await openTags(page, demo);
    await popover(page).locator(".cms-chip__label", { hasText: "bakery" }).tap();
    await expect(popover(page).locator(".cms-chip")).toHaveCount(2);
    await expect(popover(page)).toBeVisible();
  });
});

test.describe("on a touch screen, 390px wide (the bottom sheet)", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("every badge sits inside the sheet, unclipped, and no target covers another target, chip or text", async ({
    page,
    demo,
  }) => {
    const input = await openTags(page, demo);
    await addTags(input, MANY);
    const sheet = popover(page);
    expect(await sheet.evaluate((node) => getComputedStyle(node).position)).toBe("fixed");
    const { clipped, scrollsSideways } = await sheet.evaluate((node) => {
      const box = node.getBoundingClientRect();
      // The sheet's visible inside: its padding box, which clips a badge that reaches past it.
      const left = box.left + node.clientLeft;
      const right = left + node.clientWidth;
      const clippedBadges = [...node.querySelectorAll(".cms-chip__remove")].flatMap((button) => {
        // The badge is space-4 (16px), drawn centred in its button's box.
        const r = button.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const badge = { left: cx - 8, right: cx + 8, top: cy - 8, bottom: cy + 8 };
        const top = box.top + node.clientTop - node.scrollTop;
        const inside = badge.left >= left && badge.right <= right && badge.top >= top;
        return inside ? [] : [button.getAttribute("aria-label")];
      });
      return { clipped: clippedBadges, scrollsSideways: node.scrollWidth > node.clientWidth };
    });
    expect(clipped).toEqual([]);
    expect(scrollsSideways).toBe(false);
    expect(new Set(await targetSizes(page))).toEqual(new Set(["44×44"]));
    expect((await overlaps(page)).found).toEqual([]);
  });
});
