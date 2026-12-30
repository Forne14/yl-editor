// The list tag and the controls around it, in a real browser (#74, the list tag covers the first item's toolbar; ruled
// option B in docs/specs/artefacts/2026-12-list-tag.html). The tag sits on the outline's bottom edge at its end, and
// where a control and the chrome's drawing meet, the control wins: toolbars, chips, Add and its reason paint above the
// outline, its tag, the bands and the separators.
//
// The check is a hit test, not a box comparison: the outline, bands and separators are `pointer-events: none`, so for
// the check only they are set to auto (through CSSOM: the demo's CSP refuses a style tag), and `elementFromPoint` at
// each visible control's centre, and 4px inside its top and bottom edges, must find the control itself. The tag inherits the
// frame's value, so a tag painted over a control fails too.
import { expect, test } from "./fixtures.ts";
import type { Locator, Page } from "@playwright/test";

const TEAM = "#team-list";
const CREW = "#crew-list";
const PROJECTS = "#project-list";

interface Probe {
  /** The controls tested, by a short name. */
  probed: string[];
  /** Whether the focused element was among them. */
  focusedProbed: boolean;
  /** "<control> at its <point>: <what was hit>", for every point a control lost. */
  misses: string[];
}

/** Hit-tests every visible control in the list with the chrome's drawing made hit-testable for the check only. */
async function probe(page: Page, list: string, scroll = true): Promise<Probe> {
  return page.evaluate(
    ([selector, scroll]) => {
      const root = document.querySelector(String(selector));
      if (!root) throw new Error(`no ${selector}`);
      const name = (node: Element | null): string => {
        if (!node) return "nothing";
        const label = node.getAttribute("aria-label");
        return `${node.tagName.toLowerCase()}.${[...node.classList].join(".")}${label ? ` "${label}"` : ""}`;
      };
      const drawn = [...root.querySelectorAll<HTMLElement>(".cms-list__frame, .cms-item__band, .cms-item__sep")];
      for (const node of drawn) node.style.setProperty("pointer-events", "auto");
      try {
        const controls = [
          ...root.querySelectorAll<HTMLElement>(
            ".cms-item__tools .cms-btn, .cms-list__add-button, .cms-list__reason, .cms-list__undo",
          ),
        ].filter((control) => {
          const box = control.getBoundingClientRect();
          if (box.width === 0 || box.height === 0) return false;
          // A toolbar at rest is transparent and takes no pointer: nothing to win there.
          const tools = control.closest(".cms-item__tools");
          return !tools || getComputedStyle(tools).pointerEvents !== "none";
        });
        // One item is active at a time (#105); an open one counts only without hover.
        const ACTIVE = "[data-cms-active], [data-cms-open], .cms-item--dragging";
        const misses: string[] = [];
        for (const control of controls) {
          // Centred, clear of the fixed editing bar. A test that holds a hover passes `scroll: false` and scrolls first:
          // a scroll moves the page under a resting pointer, which can end the hover.
          if (scroll) control.scrollIntoView({ block: "center", inline: "nearest" });
          const box = control.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const points: [string, number][] = [
            ["top", box.top + 4],
            ["centre", box.top + box.height / 2],
            ["bottom", box.bottom - 4],
          ];
          for (const [point, y] of points) {
            const hit = document.elementFromPoint(x, y);
            if (hit && control.contains(hit)) continue;
            // Ruled on #74: an active item (open, dragged, hovered or focused) paints above its neighbours, so a control of
            // an item at rest may sit under it. An active item's own controls must always win.
            const coveringItem = hit?.closest(".cms-item");
            const ownItem = control.closest(".cms-item");
            if (coveringItem && coveringItem !== ownItem && coveringItem.matches(ACTIVE) && !ownItem?.matches(ACTIVE)) {
              continue;
            }
            misses.push(`${name(control)} at its ${point}: ${name(hit)}`);
          }
        }
        return {
          probed: controls.map(name),
          focusedProbed: controls.some((control) => control === document.activeElement),
          misses,
        };
      } finally {
        for (const node of drawn) node.style.removeProperty("pointer-events");
      }
    },
    [list, scroll] as const,
  );
}

/**
 * Every visible control in the list is on top. `minimum` guards against a vacuous pass: at least that many controls
 * were probed, and the focused one among them when `focused` is set.
 */
async function expectControlsOnTop(
  page: Page,
  list: string,
  { minimum, focused = false }: { minimum: number; focused?: boolean },
): Promise<void> {
  // Off every list, so no hover adds a toolbar the test didn't ask for.
  await page.mouse.move(0, 0);
  // Misses and counts from one probe: a scroll inside it can put an item under the pointer and change the controls.
  await expect
    .poll(async () => {
      const { probed, focusedProbed, misses } = await probe(page, list);
      if (misses.length > 0) return misses;
      if (probed.length < minimum) return [`probed ${probed.length} of at least ${minimum}:`, ...probed];
      if (focused && !focusedProbed) return ["the focused control wasn't probed:", ...probed];
      return [];
    })
    .toEqual([]);
}

/** Focuses the item's grip and waits until its toolbar has faded in. */
async function focusGrip(item: Locator): Promise<number> {
  await item.locator(".cms-item__grip").focus();
  const tools = item.locator(".cms-item__tools");
  await expect(tools).toHaveCSS("opacity", "1");
  return tools.locator(".cms-btn:not(.cms-item__chip)").count();
}

async function box(node: Locator) {
  const found = await node.boundingBox();
  if (!found) throw new Error("not visible");
  return found;
}

test.describe("the list tag sits clear of every control", () => {
  test("a keyed column: Add at rest, the first toolbar with its grip focused", async ({ page, demo }) => {
    await demo.openEditor({ lists: true });
    await expect(page.locator(`${TEAM} .cms-list__tag`)).toHaveText("Team · 2 of 4");
    await expectControlsOnTop(page, TEAM, { minimum: 1 });

    const buttons = await focusGrip(page.locator(`${TEAM} .team__member`).first());
    await expectControlsOnTop(page, TEAM, { minimum: buttons + 1, focused: true });
  });

  test("one item focused, the next hovered: only the hovered toolbar shows, and it is whole (#105)", async ({
    page,
    demo,
  }) => {
    await demo.openEditor({ lists: true });
    const members = page.locator(`${TEAM} .team__member`);
    await page.locator(TEAM).evaluate((list) => list.scrollIntoView({ block: "center" }));
    const buttons = await focusGrip(members.first());
    // Its toolbar sits on the line it shares with the focused item, whose own goes.
    await members.nth(1).hover({ position: { x: 8, y: 8 } });
    await expect(members.nth(1).locator(".cms-item__tools")).toHaveCSS("opacity", "1");
    await expect(members.first().locator(".cms-item__tools")).toHaveCSS("opacity", "0");
    // One toolbar's buttons, not two.
    await expect
      .poll(async () => {
        const { probed, misses } = await probe(page, TEAM, false);
        const tools = probed.filter((control) => control.includes("cms-item__"));
        return misses.length > 0 ? misses : tools.length === buttons ? [] : [`probed ${tools.length}:`, ...tools];
      })
      .toEqual([]);
  });

  test("a keyed row: the first toolbar with its grip focused", async ({ page, demo }) => {
    await demo.openEditor({ rowlist: true });
    await expect(page.locator(CREW)).toHaveClass(/cms-list--row/);

    // The crew list offers no Add, so its toolbar's buttons are all there is to probe.
    const buttons = await focusGrip(page.locator(`${CREW} .crew__member`).first());
    await expectControlsOnTop(page, CREW, { minimum: buttons, focused: true });
  });

  test("a narrow grid: the first toolbar reaches over its neighbour and still wins", async ({ page, demo }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await demo.openEditor({ rowlist: true });
    await expect(page.locator(CREW)).toHaveClass(/cms-list--grid/);
    const members = page.locator(`${CREW} .crew__member`);

    const buttons = await focusGrip(members.first());
    // The case this guards: five 44px buttons are wider than a cell, so the last ones sit over the next item.
    const lastButton = await box(members.first().locator(".cms-item__tools .cms-btn:not(.cms-item__chip)").last());
    expect(lastButton.x + lastButton.width).toBeGreaterThan((await box(members.nth(1))).x);
    await expectControlsOnTop(page, CREW, { minimum: buttons, focused: true });
  });

  test("a value list whose first card is ordered: its toolbar with the grip focused", async ({ page, demo }) => {
    await demo.openEditor({ valuelist: true, extra: "&nolead=1" });
    const first = page.locator(`${PROJECTS} > .project`).first();
    await expect(first).toHaveClass(/cms-item/);
    await expect(page.locator("#project-lantern")).toHaveCount(0);

    const buttons = await focusGrip(first);
    await expectControlsOnTop(page, PROJECTS, { minimum: buttons, focused: true });
  });

  test("a full keyed list: Add and its reason are on top", async ({ page, demo }) => {
    await demo.openEditor({ lists: true });
    const add = page.locator(`${TEAM} .cms-list__add-button`);
    for (const count of [3, 4]) {
      await add.click();
      await expect(page.locator(`${TEAM} .team__member`)).toHaveCount(count);
      await page.keyboard.press("Escape");
    }
    await expect(add).toHaveAttribute("aria-disabled", "true");
    await expect(page.locator(`${TEAM} .cms-list__tag`)).toHaveText("Team · 4 of 4");
    await expect(page.locator(`${TEAM} .cms-list__reason`)).not.toBeEmpty();
    await expectControlsOnTop(page, TEAM, { minimum: 2 });
  });

  test("the worst case: no pad, squeezed items, the last grip focused in a full list", async ({ page, demo }) => {
    await demo.openEditor({ lists: true });
    const add = page.locator(`${TEAM} .cms-list__add-button`);
    for (const count of [3, 4]) {
      await add.click();
      await expect(page.locator(`${TEAM} .team__member`)).toHaveCount(count);
      await page.keyboard.press("Escape");
    }
    // The tag on the outline and the last line's controls as close as host CSS can bring them.
    await page.evaluate((selector) => {
      const list = document.querySelector<HTMLElement>(selector);
      if (!list) throw new Error(`no ${selector}`);
      // The token is declared on every chrome node (`.cms-root`), as a host theme sets it, not on the list.
      for (const node of list.querySelectorAll<HTMLElement>(".cms-root"))
        node.style.setProperty("--cms-list-pad", "0px");
      for (const member of list.querySelectorAll<HTMLElement>(".team__member")) {
        member.style.setProperty("font-size", "6px");
        member.style.setProperty("line-height", "1");
      }
    }, TEAM);

    const buttons = await focusGrip(page.locator(`${TEAM} .team__member`).last());
    await expectControlsOnTop(page, TEAM, { minimum: buttons + 2, focused: true });
  });

  test("an item at rest never covers the tag", async ({ page, demo }) => {
    await demo.openEditor({ valuelist: true, extra: "&nolead=1" });
    const tag = page.locator(`${PROJECTS} .cms-list__tag`);
    await expect(tag).toHaveText("Projects · 3");
    // No pad, and the cards the chrome doesn't order hidden, so the last line is ordered cards meeting the tag's top half.
    await page.locator(PROJECTS).evaluate((list) => {
      for (const node of list.querySelectorAll<HTMLElement>(".cms-root"))
        node.style.setProperty("--cms-list-pad", "0px");
      for (const card of list.querySelectorAll<HTMLElement>(".project:not(.cms-item)")) {
        card.style.setProperty("display", "none");
      }
    });
    await page.mouse.move(0, 0);
    await expect
      .poll(() =>
        tag.evaluate((node) => {
          const frame = node.closest<HTMLElement>(".cms-list__frame");
          frame?.style.setProperty("pointer-events", "auto");
          const box = node.getBoundingClientRect();
          const cards = [...document.querySelectorAll(".project.cms-item")].map((card) => card.getBoundingClientRect());
          const met = cards.some((card) => card.bottom > box.top + 4 && card.left < box.right && card.right > box.left);
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + 4);
          frame?.style.removeProperty("pointer-events");
          return met && hit !== null && node.contains(hit)
            ? "tag on top"
            : `met ${met}, hit ${hit?.className ?? "nothing"}`;
        }),
      )
      .toBe("tag on top");
  });

  test("a tag wider than its list cuts its label, never its count", async ({ page, demo }) => {
    await demo.openEditor({ lists: true });
    await page.locator(TEAM).evaluate((list) => list.style.setProperty("width", "80px"));
    const tag = page.locator(`${TEAM} .cms-list__tag`);
    const label = tag.locator(".cms-list__tag-label");
    await expect(label).toHaveText("Team");
    await expect(tag).toHaveText("Team · 2 of 4");

    await expect.poll(() => label.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
    // The tag itself never overflows, so the count after the label is shown whole, inside the outline.
    expect(await tag.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    const frame = await box(page.locator(`${TEAM} > .cms-list__frame`));
    const drawn = await box(tag);
    expect(drawn.x).toBeGreaterThanOrEqual(frame.x - 0.5);
    expect(drawn.x + drawn.width).toBeLessThanOrEqual(frame.x + frame.width + 0.5);
  });
});

test.describe("on a touch screen, every chip is on top", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  // `hasTouch` alone turns hover off in all three engines: assert it, so no engine passes by showing toolbars instead.
  const expectHoverless = async (page: Page) =>
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);

  test("a keyed column", async ({ page, demo }) => {
    await demo.openEditor({ lists: true });
    await expectHoverless(page);
    await expect(page.locator(`${TEAM} .cms-item__chip`)).toHaveCount(2);
    // Two chips and Add.
    await expectControlsOnTop(page, TEAM, { minimum: 3 });
  });

  test("a keyed grid", async ({ page, demo }) => {
    await demo.openEditor({ rowlist: true });
    await expectHoverless(page);
    await expect(page.locator(CREW)).toHaveClass(/cms-list--grid/);
    const chips = await page.locator(`${CREW} .cms-item__chip`).count();
    expect(chips).toBeGreaterThan(1);
    await expectControlsOnTop(page, CREW, { minimum: chips });
  });

  test("an open toolbar reaching over the next item stays on top", async ({ page, demo }) => {
    await demo.openEditor({ rowlist: true });
    await expectHoverless(page);
    const members = page.locator(`${CREW} .crew__member`);
    await members.first().locator(".cms-item__chip").tap();
    await expect(members.first()).toHaveAttribute("data-cms-open", /.*/);
    const tools = members.first().locator(".cms-item__tools .cms-btn:not(.cms-item__chip)");
    await expect(tools.last()).toBeVisible();
    // The case this guards: the open toolbar is wider than its cell, so its last buttons sit over the next item.
    const last = await box(tools.last());
    expect(last.x + last.width).toBeGreaterThan((await box(members.nth(1))).x);
    await expectControlsOnTop(page, CREW, { minimum: (await tools.count()) + 1 });
  });

  test("a value list whose first card is ordered", async ({ page, demo }) => {
    await demo.openEditor({ valuelist: true, extra: "&nolead=1" });
    await expectHoverless(page);
    const chips = await page.locator(`${PROJECTS} .cms-item__chip`).count();
    expect(chips).toBeGreaterThan(1);
    await expectControlsOnTop(page, PROJECTS, { minimum: chips });
  });
});
