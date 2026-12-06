// Value lists in a real browser (#68): `/?edit=1&valuelist=1` renders the project cards, a grid ordered by the strings
// in `pages/projects:project_order`. Stored: scout, ghost (no card), atlas, harbor, kiln (rendered `inert`). Moss has a
// card but isn't stored. Lantern, the host's pinned lead, comes first with no `edit.item`. Only scout, atlas and harbor
// are ordered, so they are the three the chrome counts. The rules
// (neighbours, hidden values, what a stale write resolves to) are the unit layer's; these are the browser's facts:
// focus, the pointer, what a reload keeps, what a card's own field still does, axe.
import AxeBuilder from "@axe-core/playwright";
import { editText, FIREFOX_AXE_SEGFAULT } from "./chrome-states.ts";
import { expect, test, type Demo } from "./fixtures.ts";
import type { Locator, Page } from "@playwright/test";

const ORDER = "pages/projects";
const card = (page: Page, slug: string) => page.locator(`#project-${slug}`);
const titles = (page: Page) => page.locator("#project-list .project__title").allTextContents();
const tool = (page: Page, slug: string, action: "up" | "down" | "grip") =>
  card(page, slug).locator(action === "grip" ? ".cms-item__grip" : `.cms-item__tools [data-action="${action}"]`);

async function expectStored(demo: Demo, expected: string[]): Promise<void> {
  await expect
    .poll(async () => {
      const doc = await demo.readDoc(ORDER);
      // Before the first write there is no draft: the published payload is what is stored.
      const payload = (doc?.draft ?? doc?.published) as { project_order?: string[] } | undefined;
      return payload?.project_order;
    })
    .toEqual(expected.map((slug) => `pages/${slug}`));
}

async function box(node: Locator) {
  const found = await node.boundingBox();
  if (!found) throw new Error("not visible");
  return found;
}

/** The list's outline box, and the pad as drawn: how far the outline reaches left of the list's box. */
async function outline(page: Page) {
  const list = page.locator("#project-list");
  const frame = await box(list.locator(":scope > .cms-list__frame"));
  return { frame, pad: (await box(list)).x - frame.x };
}

test.describe("a value list", () => {
  test("Move up and Move down keep focus on a button that still works", async ({ page, demo }) => {
    await demo.openEditor({ valuelist: true });
    await expect(page.locator("#project-list .cms-list__tag")).toHaveText("Projects · 3");

    await tool(page, "atlas", "up").focus();
    await expect(page.locator(":focus")).toHaveAttribute("aria-label", "Move Atlas up");
    await page.keyboard.press("Enter");
    // Stored values the page doesn't show (ghost, kiln) keep their places; the cards not ordered stay where they are.
    await expect.poll(() => titles(page)).toEqual(["Lantern", "Atlas", "Scout", "Harbor", "Kiln", "Moss"]);
    await expectStored(demo, ["atlas", "scout", "ghost", "harbor", "kiln"]);
    await expect(page.locator(".cms-live")).toHaveText("Atlas moved to position 1 of 3.");
    // Atlas is first now, so focus took the move that still works.
    await expect(page.locator(":focus")).toHaveAttribute("aria-label", "Move Atlas down");

    await page.keyboard.press("Enter");
    await expect.poll(() => titles(page)).toEqual(["Lantern", "Scout", "Atlas", "Harbor", "Kiln", "Moss"]);
    await expectStored(demo, ["scout", "atlas", "ghost", "harbor", "kiln"]);
    await expect(page.locator(".cms-live")).toHaveText("Atlas moved to position 2 of 3.");
    await expect(page.locator(":focus")).toHaveAttribute("aria-label", "Move Atlas down");
  });

  test("an arrow key on the handle moves the item and focus stays on the handle", async ({ page, demo }) => {
    await demo.openEditor({ valuelist: true });
    await tool(page, "scout", "grip").focus();
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => titles(page)).toEqual(["Lantern", "Atlas", "Scout", "Harbor", "Kiln", "Moss"]);
    await expectStored(demo, ["ghost", "atlas", "scout", "harbor", "kiln"]);
    await expect(page.locator(".cms-live")).toHaveText("Scout moved to position 2 of 3.");
    await expect(page.locator(":focus")).toHaveAttribute("aria-label", /^Drag to reorder Scout/);
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => titles(page)).toEqual(["Lantern", "Scout", "Atlas", "Harbor", "Kiln", "Moss"]);
    await expect(page.locator(":focus")).toHaveAttribute("aria-label", /^Drag to reorder Scout/);
  });

  test("dragging a card's handle moves it, and the stored order holds after a reload", async ({ page, demo }) => {
    await demo.openEditor({ valuelist: true });
    const scout = card(page, "scout");
    await scout.hover();
    const grip = tool(page, "scout", "grip");
    await grip.hover();
    const start = await box(grip);
    // The right half of Harbor, first on the second line (the lead holds the first cell): past every ordered card's
    // middle, so Scout goes after Harbor.
    const harbor = await box(card(page, "harbor"));
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(harbor.x + harbor.width - 4, harbor.y + harbor.height / 2, { steps: 15 });
    await expect(scout).toHaveClass(/cms-item--dragging/);
    await page.mouse.up();
    await expect.poll(() => titles(page)).toEqual(["Lantern", "Atlas", "Harbor", "Scout", "Kiln", "Moss"]);
    await expectStored(demo, ["ghost", "atlas", "harbor", "scout", "kiln"]);
    await expect(page.locator(".cms-live")).toHaveText("Scout moved to position 3 of 3.");

    await page.reload();
    await expect(page.locator(".cms-bar")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-editor-ready", "true");
    await expect.poll(() => titles(page)).toEqual(["Lantern", "Atlas", "Harbor", "Scout", "Kiln", "Moss"]);
    await expectStored(demo, ["ghost", "atlas", "harbor", "scout", "kiln"]);
  });

  test("a card not stored and a card that is inert show no toolbar", async ({ page, demo }) => {
    await demo.openEditor({ valuelist: true });
    await expect(card(page, "kiln")).toHaveAttribute("inert", "");
    for (const slug of ["lantern", "moss", "kiln"]) {
      await expect(card(page, slug)).toBeVisible();
      await expect(card(page, slug).locator(".cms-item__tools, .cms-item__grip, .cms-item__chip")).toHaveCount(0);
    }
    for (const slug of ["scout", "atlas", "harbor"]) {
      await expect(card(page, slug).locator(".cms-item__grip")).toHaveCount(1);
    }
    // Move down on Harbor, the last ordered card, is inert: Kiln and Moss are no neighbours.
    await expect(tool(page, "harbor", "down")).toHaveAttribute("aria-disabled", "true");
  });

  // A write from elsewhere makes this page's version stale, so the move is refused as a conflict (contract: conflict →
  // actionConflict + catch-up). The "resolved to nothing" announcement (itemMoveGone) is the unit layer's: it needs a
  // write on this page's own chain ahead of the move.
  test("a stale page says the document changed, writes nothing and catches up", async ({ page, demo, guard }) => {
    guard.allowFailedRequests();
    await demo.openEditor({ valuelist: true });
    await expect(card(page, "atlas").locator(".cms-item__grip")).toHaveCount(1);
    // Another editor takes Atlas out of the order after this page loaded: Scout's next neighbour is gone.
    const written = await demo.content("POST", "field", {
      key: ORDER,
      path: "project_order",
      value: ["pages/scout", "pages/ghost", "pages/harbor", "pages/kiln"],
    });
    expect(written.status).toBe(200);

    await tool(page, "scout", "down").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".cms-live")).toHaveText(
      "Move Scout down did nothing: pages/projects has changed since this page loaded. The page now shows the latest version.",
    );
    // Caught up: Atlas isn't stored any more, so it is no longer ordered, and nothing was written over the other edit.
    await expect(card(page, "atlas").locator(".cms-item__grip")).toHaveCount(0);
    await expect(page.locator("#project-list .cms-list__tag")).toHaveText("Projects · 2");
    await expectStored(demo, ["scout", "ghost", "harbor", "kiln"]);
  });

  test("a title field inside a card still edits its own project document", async ({ page, demo }) => {
    await demo.openEditor({ valuelist: true });
    await editText(page, card(page, "atlas").locator(".project__title"), "Atlas Two");
    await expect
      .poll(async () => ((await demo.readDoc("pages/atlas"))?.draft as { title?: string } | undefined)?.title)
      .toBe("Atlas Two");
    // The order's document is untouched, and the card is still ordered.
    await expectStored(demo, ["scout", "ghost", "atlas", "harbor", "kiln"]);
    await tool(page, "atlas", "up").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => titles(page)).toEqual(["Lantern", "Atlas Two", "Scout", "Harbor", "Kiln", "Moss"]);
  });

  // Geometry, option B (ruled after review round 3): each ordered card's band is its own box plus the pad, its toolbar
  // sits on the band's top edge at the card's left, and the outline is the list's box plus the pad. The rule is the
  // unit layer's (value-bands.test.ts); these are the boxes a real browser draws.
  test("each ordered card's band is the card's own box plus the pad", async ({ page, demo }) => {
    await demo.openEditor({ valuelist: true });
    const { pad } = await outline(page);
    expect(pad).toBeGreaterThan(0);
    for (const slug of ["scout", "atlas", "harbor"]) {
      const own = await box(card(page, slug));
      const band = await box(card(page, slug).locator(".cms-item__band"));
      expect(band.x).toBeCloseTo(own.x - pad, 0);
      expect(band.y).toBeCloseTo(own.y - pad, 0);
      expect(band.width).toBeCloseTo(own.width + 2 * pad, 0);
      expect(band.height).toBeCloseTo(own.height + 2 * pad, 0);
    }
  });

  test("at the demo's wide row gap, the first row's band and toolbar stay inside the outline", async ({
    page,
    demo,
  }) => {
    await demo.openEditor({ valuelist: true });
    const { frame, pad } = await outline(page);
    const scout = card(page, "scout");
    // The case round 3 found: a row gap wider than twice the pad (Scout is in row 1, Harbor in row 2).
    const gap = (await box(card(page, "harbor"))).y - ((await box(scout)).y + (await box(scout)).height);
    expect(gap).toBeGreaterThan(2 * pad);
    await scout.hover();
    const band = await box(scout.locator(".cms-item__band"));
    const tools = await box(scout.locator(".cms-item__tools"));
    expect(band.y).toBeGreaterThanOrEqual(frame.y - 0.5);
    expect(band.x).toBeGreaterThanOrEqual(frame.x - 0.5);
    expect(band.x + band.width).toBeLessThanOrEqual(frame.x + frame.width + 0.5);
    // The toolbar is centred on the band's top edge, which is on or inside the outline; it starts at the card's left.
    expect(tools.y + tools.height / 2).toBeCloseTo(band.y, 0);
    expect(tools.x).toBeGreaterThanOrEqual(frame.x - 0.5);
    expect(tools.x).toBeCloseTo((await box(scout)).x, 0);
  });

  test("with one stored card in its row, its toolbar sits on that card", async ({ page, demo }) => {
    // Only Scout is stored: round 3 found its toolbar at the list's right edge, over Moss's column.
    const written = await demo.content("POST", "field", {
      key: ORDER,
      path: "project_order",
      value: ["pages/scout"],
    });
    expect(written.status).toBe(200);
    await demo.openEditor({ valuelist: true });
    await expect(page.locator("#project-list .cms-list__tag")).toHaveText("Projects · 1");
    const scout = card(page, "scout");
    await scout.hover();
    const own = await box(scout);
    const tools = await box(scout.locator(".cms-item__tools"));
    expect(tools.x).toBeCloseTo(own.x, 0);
    expect(tools.x + tools.width).toBeLessThanOrEqual(own.x + own.width);
  });

  test("the list chrome passes axe, light and dark", async ({ page, demo, browserName }) => {
    test.skip(browserName === "firefox", FIREFOX_AXE_SEGFAULT);
    await demo.openEditor({ valuelist: true });
    await card(page, "atlas").hover();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      const { violations } = await new AxeBuilder({ page })
        .setLegacyMode()
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .include("#project-list")
        .analyze();
      expect(violations.map((violation) => `[${colorScheme}] ${violation.id}`)).toEqual([]);
    }
  });
});
