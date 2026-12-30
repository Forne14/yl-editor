// An item's toolbar in a real browser (#105, an item's toolbar can be reached by pointer, and only one shows at a time).
// The rules are item-tools-core.test.ts's; these are the browser's facts: that a real pointer gets from an item to its
// toolbar over the gap between them in every layout, which toolbars are drawn, what a scroll under a still mouse sends,
// and what a touch screen shows. `lists=1` is the team column, `rowlist=1` the crew (a row, a grid once narrow),
// `valuelist=1` the project cards. All three leave 3.75rem between items, as docs/chrome.md asks.
import { expect, test } from "./fixtures.ts";
import type { Locator, Page } from "@playwright/test";

const TEAM = "#team-list";
const CREW = "#crew-list";
const PROJECTS = "#project-list";

interface Point {
  x: number;
  y: number;
}

async function box(node: Locator) {
  const found = await node.boundingBox();
  if (!found) throw new Error("not visible");
  return found;
}

const item = (page: Page, list: string, index: number) => page.locator(`${list} .cms-item`).nth(index);
const toolbar = (of: Locator) => of.locator(":scope > .cms-item__tools");

/** Scrolls the list's middle to the window's, clear of the editing bar, with the pointer off every list. */
async function settle(page: Page, list: string): Promise<void> {
  await page.locator(list).evaluate((node) => node.scrollIntoView({ block: "center" }));
  await page.mouse.move(0, 0);
}

/** Only `of` shows its toolbar in the whole page: the attribute, and what is drawn and takes the pointer. */
async function expectOnly(page: Page, of: Locator | null): Promise<void> {
  await expect(page.locator("[data-cms-active]")).toHaveCount(of ? 1 : 0);
  if (of) await expect(of).toHaveAttribute("data-cms-active", "");
  await expect
    .poll(() =>
      page.locator(".cms-item__tools").evaluateAll(
        (nodes) =>
          nodes.filter((node) => {
            const style = getComputedStyle(node);
            return style.pointerEvents !== "none" || Number(style.opacity) > 0;
          }).length,
      ),
    )
    .toBe(of ? 1 : 0);
}

/** Moves in short steps, as a hand does. */
async function travel(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.move(to.x, to.y, { steps: 25 });
}

/** The pointer is on `of`'s toolbar, which takes it. */
async function expectReached(page: Page, of: Locator, at: Point): Promise<void> {
  await expectOnly(page, of);
  expect(
    await toolbar(of).evaluate((node, { x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return hit !== null && node.contains(hit);
    }, at),
  ).toBe(true);
}

const LAYOUTS: { name: string; list: string; index: number; open: object; narrow?: boolean; axis?: RegExp }[] = [
  { name: "a column", list: TEAM, index: 1, open: { lists: true } },
  { name: "a row", list: CREW, index: 1, open: { rowlist: true }, axis: /cms-list--row/ },
  // The third of four, two to a line: under the first, so a slanted path crosses a neighbour's cell.
  { name: "a grid", list: CREW, index: 2, open: { rowlist: true }, narrow: true, axis: /cms-list--grid/ },
  // The last ordered card, on the second line.
  { name: "a value list", list: PROJECTS, index: 2, open: { valuelist: true } },
];

test.describe("a pointer gets from an item to its toolbar", () => {
  for (const { name, list, index, open, narrow, axis } of LAYOUTS) {
    test(`${name}: straight up, over the gap`, async ({ page, demo }) => {
      if (narrow) await page.setViewportSize({ width: 390, height: 844 });
      await demo.openEditor(open);
      if (axis) await expect(page.locator(list)).toHaveClass(axis);
      await settle(page, list);
      const target = item(page, list, index);
      const cell = await box(target);
      const tools = await box(toolbar(target));
      // Straight up from inside the item to the part of its toolbar above it.
      const x = (Math.max(cell.x, tools.x) + Math.min(cell.x + cell.width, tools.x + tools.width)) / 2;
      const to = { x, y: tools.y + tools.height / 2 };
      // The case this guards: in a keyed list there is a gap between the two (a value list's toolbar meets its card).
      if (list !== PROJECTS) expect(cell.y).toBeGreaterThan(tools.y + tools.height);
      await travel(page, { x, y: cell.y + cell.height / 2 }, to);
      await expectReached(page, target, to);
    });

    test(`${name}: slanted, from the far corner to the toolbar's top edge`, async ({ page, demo }) => {
      if (narrow) await page.setViewportSize({ width: 390, height: 844 });
      await demo.openEditor(open);
      if (axis) await expect(page.locator(list)).toHaveClass(axis);
      await settle(page, list);
      const target = item(page, list, index);
      const cell = await box(target);
      const tools = await box(toolbar(target));
      // A column's toolbar is at the right, the others' at the item's left.
      const fromLeft = list === TEAM;
      const from = { x: fromLeft ? cell.x + 4 : cell.x + cell.width - 4, y: cell.y + cell.height - 4 };
      // Above the line between the items before it is over the toolbar: across the item above, where there is one.
      const to = { x: tools.x + 12, y: tools.y + 4 };
      await travel(page, from, to);
      await expectReached(page, target, to);
    });
  }
});

test("one item focused, another hovered: one toolbar; a key brings it back, pointing at nothing too", async ({
  page,
  demo,
}) => {
  await demo.openEditor({ lists: true });
  await settle(page, TEAM);
  const [ana, ben] = [item(page, TEAM, 0), item(page, TEAM, 1)];
  await toolbar(ana).locator(".cms-item__grip").focus();
  await expectOnly(page, ana);
  await ben.hover();
  await expectOnly(page, ben);
  await page.keyboard.press("Shift");
  await expectOnly(page, ana);
  const { x, y } = await box(ben);
  await page.mouse.move(x + 12, y + 6);
  await expectOnly(page, ben);
  await page.mouse.move(0, 0);
  await expectOnly(page, ana);
});

test("Escape hides the hovered toolbar until the pointer has left the item and come back", async ({ page, demo }) => {
  await demo.openEditor({ lists: true });
  await settle(page, TEAM);
  const ben = item(page, TEAM, 1);
  const cell = await box(ben);
  await page.mouse.move(cell.x + 20, cell.y + 10);
  await expectOnly(page, ben);
  await page.keyboard.press("Escape");
  await expectOnly(page, null);
  await page.mouse.move(cell.x + 40, cell.y + 12, { steps: 5 });
  await expectOnly(page, null);
  await page.mouse.move(0, 0);
  await page.mouse.move(cell.x + 20, cell.y + 10);
  await expectOnly(page, ben);
});

test("a scroll under a still mouse changes nothing until the mouse moves", async ({ page, demo }) => {
  await demo.openEditor({ lists: true });
  // Room to scroll, whatever the page's height.
  await page.evaluate(() => document.body.style.setProperty("padding-bottom", "200vh"));
  await settle(page, TEAM);
  const [ana, ben] = [item(page, TEAM, 0), item(page, TEAM, 1)];
  const before = await box(ana);
  const at = { x: before.x + 20, y: before.y + before.height / 2 };
  await page.mouse.move(at.x, at.y);
  await expectOnly(page, ana);
  // Ben goes under the mouse. A browser then sends the mouse's events again, at the same coordinates.
  const by = (await box(ben)).y - before.y;
  await page.evaluate((top) => window.scrollBy({ top, behavior: "instant" }), by);
  await expect.poll(async () => Math.abs((await box(ben)).y - before.y)).toBeLessThan(2);
  // Long enough for the browser to have sent them.
  await page.waitForTimeout(300);
  await expectOnly(page, ana);
  await page.mouse.move(at.x + 3, at.y);
  await expectOnly(page, ben);
});

test("in the gap between two items the one whose half holds the pointer shows, and a Move there hands over", async ({
  page,
  demo,
}) => {
  await demo.openEditor({ lists: true });
  await settle(page, TEAM);
  const [first, second] = [item(page, TEAM, 0), item(page, TEAM, 1)];
  const upper = await box(first);
  const lower = await box(second);
  const line = (upper.y + upper.height + lower.y) / 2;
  expect(lower.y - upper.y - upper.height).toBeGreaterThan(44);
  // Left of the toolbars, a few px either side of the line: straight up isn't towards a toolbar at the right.
  await page.mouse.move(upper.x + 6, line + 6);
  await expectOnly(page, second);
  await page.mouse.move(upper.x + 6, line - 6);
  await expectOnly(page, first);

  // The second item's toolbar lies in the gap. Its Move up takes the item away from under the pointer and keeps its
  // toolbar; the next move of the mouse is judged where the items are now.
  await page.mouse.move(lower.x + 6, lower.y + 6);
  await expectOnly(page, second);
  const name = await second.locator(".team__name").textContent();
  const up = toolbar(second).locator('[data-action="up"]');
  const press = await box(up);
  await up.click();
  await expect(first.locator(".team__name")).toHaveText(name ?? "");
  await expectOnly(page, first);
  await page.mouse.move(press.x + press.width / 2, line + 12);
  await expectOnly(page, second);
});

// A touch laptop: `(hover: hover)` and a finger. Only Chromium can send a touch without turning hover off (CDP).
test("a tap in the gap brings a toolbar up without pressing the button under the finger (T11)", async ({
  page,
  demo,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "touch input needs CDP");
  await demo.openEditor({ lists: true });
  expect(await page.evaluate(() => matchMedia("(hover: hover)").matches)).toBe(true);
  await settle(page, TEAM);
  const ben = item(page, TEAM, 1);
  const remove = await box(toolbar(ben).locator('[data-action="remove"]'));
  // The lower half of Remove, still hidden: in Ben's cell, under the line.
  const at = { x: Math.round(remove.x + remove.width / 2), y: Math.round(remove.y + remove.height - 8) };
  await page.evaluate(() => {
    const seen = window as unknown as { clicks: number };
    seen.clicks = 0;
    window.addEventListener("click", () => (seen.clicks += 1), true);
  });
  const clicks = () => page.evaluate(() => (window as unknown as { clicks: number }).clicks);
  const cdp = await page.context().newCDPSession(page);
  const tap = async () => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...at, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await tap();
  // Not a vacuous pass: the tap's click came.
  await expect.poll(clicks).toBe(1);
  await expectOnly(page, ben);
  await expect(page.locator(`${TEAM} .team__member`)).toHaveCount(2);
  await tap();
  await expect(page.locator(`${TEAM} .team__member`)).toHaveCount(1);
  await cdp.detach();
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("opening a chip in one list closes the open one in another", async ({ page, demo }) => {
    await demo.openEditor({ lists: true, rowlist: true });
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    const chips = [TEAM, CREW].map((list) => item(page, list, 1).locator(".cms-item__chip"));
    const [team, crew] = chips as [Locator, Locator];
    await team.tap();
    await expect(team).toHaveAttribute("aria-expanded", "true");
    await expect(item(page, TEAM, 1).locator(".cms-item__remove")).toBeVisible();
    await crew.tap();
    await expect(crew).toHaveAttribute("aria-expanded", "true");
    await expect(team).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("[data-cms-open]")).toHaveCount(1);
    await expect(item(page, TEAM, 1).locator(".cms-item__remove")).toBeHidden();
    // Every item keeps its chip.
    await expect(page.locator(".cms-item__chip:visible")).toHaveCount(await page.locator(".cms-item").count());
  });
});
