// Publish readiness (#84), the browser facts only: keyboard and focus on the sheet's rows, Go to field (focus and
// scroll, never open), and the host markup coming back. Then the field markers (#102, field markers for publish
// readiness): which marked field shows its message and which wear a sign under a real pointer, Tab and scroll, where a
// sign sits, and that it leaves an item's toolbar alone. The rules are in src/chrome/readiness-core.test.ts and
// signs.test.ts, the wiring in readiness-sheet.test.ts and readiness-marks.test.ts. The demo's `?publishrule=1` renders
// `stories/atlas`: its draft has no images (on the page) and no category (not on the page), and its publish rule asks
// for both, and for a role for each person in its credits, when it has any.
import { axeChrome, barButton, FIREFOX_AXE_SEGFAULT, SCHEMES } from "./chrome-states.ts";
import { expect, test, type Demo } from "./fixtures.ts";
import type { Locator, Page } from "@playwright/test";

const sheet = (page: Page) => page.locator(".cms-sheet");
const row = (page: Page) => sheet(page).locator('li[data-key="stories/atlas"]');
const goTo = (page: Page, message: string) => row(page).getByRole("button", { name: `Go to field: ${message}` });

test.beforeEach(async ({ demo }) => {
  await demo.seed({
    key: "stories/atlas",
    published: { title: "Atlas", cover: { desktop: "d.png", phone: "p.png" }, category: "app" },
    draft: { title: "Atlas", cover: { desktop: "", phone: "" } },
  });
});

async function openSheet(page: Page): Promise<void> {
  const title = page.locator("#story-title");
  await title.click();
  await title.fill("Atlas, a wayfinding app");
  await title.press("Enter");
  await expect(title).toHaveAttribute("data-cms-state", "saved");
  await page.locator(".cms-bar").getByRole("button", { name: "Publish" }).click();
  await expect(row(page).locator(".cms-readiness")).toBeVisible();
}

test("the row lists what is missing: Go to field for the fields on the page, Not on this page for the rest", async ({
  page,
  demo,
}) => {
  await demo.openEditor({ extra: "&publishrule=1" });
  await openSheet(page);
  await expect(row(page).locator(".cms-readiness__title")).toHaveText("3 things to fix before this can go live");
  await expect(goTo(page, "Add a desktop image")).toBeVisible();
  await expect(goTo(page, "Add a phone image")).toBeVisible();
  await expect(row(page).locator(".cms-readiness__item", { hasText: "Pick a category" })).toContainText(
    "Not on this page",
  );
  // Only one document is listed and it is held back: Confirm is off, and the sheet says why.
  await expect(sheet(page).getByRole("button", { name: "Publish", exact: true })).toBeDisabled();
});

test("Go to field works from the keyboard, closes the sheet, focuses the field without opening it", async ({
  page,
  demo,
}) => {
  await demo.openEditor({ extra: "&publishrule=1" });
  await openSheet(page);
  const button = goTo(page, "Add a desktop image");
  await button.focus();
  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toBeHidden();
  const desktop = page.locator("#story-desktop");
  await expect(desktop).toBeFocused();
  await expect(desktop).toBeInViewport();
  await expect(desktop).not.toHaveAttribute("contenteditable", /.*/);
  await expect(desktop).toHaveAttribute("data-cms-state", "unready");
});

test("after Go to field, Done gives the page back exactly, with no chrome attribute or sign left", async ({
  page,
  demo,
}) => {
  await demo.openEditor({ extra: "&publishrule=1" });
  await openSheet(page);
  await page.keyboard.press("Escape");
  const markup = () => page.locator("main").evaluate((node) => node.outerHTML);
  await barButton(page, "Done").click();
  const before = await markup();
  await page.locator(".cms-enter").click();
  await barButton(page, "Publish").click();
  await goTo(page, "Add a desktop image").click();
  await expect(page.locator("#story-desktop")).toBeFocused();
  await expect(page.locator(".cms-sign:visible")).toHaveCount(1);
  await barButton(page, "Done").click();
  for (const id of ["#story-desktop", "#story-phone"]) {
    for (const name of ["data-cms-state", "aria-describedby", "tabindex", "class"])
      await expect(page.locator(id)).not.toHaveAttribute(name, /.*/);
  }
  expect(await markup()).toBe(before);
  await expect(page.locator(".cms-sign")).toHaveCount(0);
});

test("an issue on the whole cover reaches the cover fields: Go to field focuses the first", async ({ page, demo }) => {
  // No cover at all: the rule names `cover` itself, a path above the page's two cover fields (ruled in review round 1).
  await demo.seed({
    key: "stories/atlas",
    published: { title: "Atlas", cover: { desktop: "d.png", phone: "p.png" }, category: "app" },
    draft: { title: "Atlas" },
  });
  await demo.openEditor({ extra: "&publishrule=1" });
  await openSheet(page);
  await expect(row(page).locator(".cms-readiness__title")).toHaveText("2 things to fix before this can go live");
  // The category is the only issue not on this page; the cover's has Go to field.
  await expect(row(page).getByText("Not on this page")).toHaveCount(1);
  const cover = row(page).getByRole("button", { name: /^Go to field: / });
  await expect(cover).toHaveCount(1);
  await cover.focus();
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toBeHidden();
  await expect(page.locator("#story-desktop")).toBeFocused();
  await expect(page.locator("#story-desktop")).not.toHaveAttribute("contenteditable", /.*/);
});

// ---------- Field markers (#102) ----------

const DESKTOP = "#story-desktop";
const PHONE = "#story-phone";
const badge = (page: Page) => page.locator(".cms-badge");
const role = (page: Page, key: string) => page.locator(`[data-edit-field="stories/atlas:credits[_key=${key}].role"]`);

/** Marks the story from the keyboard, so the pointer stays where it is. */
async function mark(page: Page, message = "Add a desktop image"): Promise<void> {
  await goTo(page, message).focus();
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toBeHidden();
}

/** The signs drawn, by the marked field whose top right corner each is on: "?" for one that is on none. */
const signed = (page: Page) =>
  page.evaluate(() => {
    const fields = [...document.querySelectorAll<HTMLElement>('[data-cms-state="unready"]')];
    return [...document.querySelectorAll<HTMLElement>(".cms-sign")]
      .filter((node) => node.getClientRects().length > 0)
      .map((node) => {
        const sign = node.getBoundingClientRect();
        const on = fields.find((field) => {
          const { right, top } = field.getBoundingClientRect();
          return Math.abs(sign.left + sign.width / 2 - right) < 1.5 && Math.abs(sign.top + sign.height / 2 - top) < 1.5;
        });
        return on ? (on.dataset["editField"] ?? "").replace("stories/atlas:", "") : "?";
      });
  });

/** Every sign drawn that lies over an item toolbar or chip that shows, by their boxes. */
const overTools = (page: Page) =>
  page.evaluate(() => {
    const boxes = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)]
        .filter((node) => node.getClientRects().length > 0 && getComputedStyle(node).pointerEvents !== "none")
        .map((node) => node.getBoundingClientRect());
    const tools = boxes(".cms-item__tools");
    const signs = [...document.querySelectorAll<HTMLElement>(".cms-sign")]
      .filter((node) => node.getClientRects().length > 0)
      .map((node) => node.getBoundingClientRect());
    return {
      tools: tools.length,
      over: signs.filter((sign) =>
        tools.some(
          (tool) =>
            sign.left < tool.right && sign.right > tool.left && sign.top < tool.bottom && sign.bottom > tool.top,
        ),
      ).length,
    };
  });

/** A story ready but for the roles of two people, and its desktop image when asked. */
const seedCredits = (demo: Demo, desktop: string, ...credits: { _key: string; name: string; role?: string }[]) =>
  demo.seed({
    key: "stories/atlas",
    published: { title: "Atlas", cover: { desktop: "d.png", phone: "p.png" }, category: "app" },
    draft: { title: "Atlas", cover: { desktop, phone: "p.png" }, category: "app", credits },
  });

/** Room to scroll, whatever the page's height. */
const addRoom = (page: Page) => page.evaluate(() => document.body.style.setProperty("padding-bottom", "200vh"));

const centre = (node: Locator) => node.evaluate((element) => element.scrollIntoView({ block: "center" }));

test("Go to field marks both cover fields: a message on the focused one, a sign on the other, wherever the pointer rests", async ({
  page,
  demo,
}) => {
  await demo.openEditor({ extra: "&publishrule=1" });
  await addRoom(page);
  // Where the phone field will be once Go to field has centred the desktop one: the pointer waits there.
  await openSheet(page);
  await centre(page.locator(DESKTOP));
  const box = await page.locator(PHONE).boundingBox();
  if (!box) throw new Error("the phone field isn't visible");
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.mouse.move(at.x, at.y);
  await mark(page);
  await expect(page.locator(DESKTOP)).toHaveAttribute("data-cms-state", "unready");
  await expect(page.locator(PHONE)).toHaveAttribute("data-cms-state", "unready");
  // Not a vacuous pass: the scroll did bring the phone field under the resting pointer.
  await expect
    .poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("p")?.id, at))
    .toBe("story-phone");
  await expect(badge(page)).toBeVisible();
  await expect(badge(page)).toHaveText("Add a desktop image");
  await expect.poll(() => signed(page)).toEqual(["cover.phone"]);
  // It moves inside the field it rests on: that one is pointed at now.
  await page.mouse.move(at.x + 3, at.y);
  await expect(badge(page)).toHaveText("Add a phone image");
  await expect.poll(() => signed(page)).toEqual(["cover.desktop"]);
});

test("Tab moves the message and swaps the signs; saving a marked field clears its mark only", async ({
  page,
  demo,
  browserName,
}) => {
  await demo.openEditor({ extra: "&publishrule=1" });
  await openSheet(page);
  await mark(page);
  await expect(badge(page)).toHaveText("Add a desktop image");
  await expect.poll(() => signed(page)).toEqual(["cover.phone"]);
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  const phone = page.locator(PHONE);
  await expect(phone).toBeFocused();
  await expect(badge(page)).toHaveText("Add a phone image");
  await expect.poll(() => signed(page)).toEqual(["cover.desktop"]);

  await page.keyboard.press("Enter");
  await expect(phone).toHaveAttribute("contenteditable", /^(plaintext-only|true)$/);
  await page.keyboard.type("p.png");
  await page.keyboard.press("Enter");
  await expect(phone).toHaveAttribute("data-cms-state", "saved");
  await expect(page.locator(DESKTOP)).toHaveAttribute("data-cms-state", "unready");
  await expect.poll(() => signed(page)).toEqual(["cover.desktop"]);
});

test("a marked list item keeps its mark when it is moved", async ({ page, demo }) => {
  await seedCredits(demo, "d.png", { _key: "ana", name: "Ana", role: "Editor" }, { _key: "ben", name: "Ben" });
  await demo.openEditor({ extra: "&publishrule=1" });
  await openSheet(page);
  await mark(page, "Add a role for this person");
  const ben = role(page, "ben");
  await expect(ben).toBeFocused();
  await expect(ben).toHaveAttribute("data-cms-state", "unready");
  await expect(role(page, "ana")).toHaveAttribute("data-cms-state", "idle");
  const items = page.locator("#story-credits > .cms-item");
  await items.nth(1).locator('[data-action="up"]').click();
  await expect(items.first().locator(".credit__name")).toHaveText("Ben");
  await expect(ben).toHaveAttribute("data-cms-state", "unready");
  await expect(role(page, "ana")).toHaveAttribute("data-cms-state", "idle");
  // Focus is on its toolbar now, and the pointer away: the field wears its sign, unless the toolbar lies over it.
  await page.mouse.move(0, 0);
  await page.locator("#story-title").focus();
  await expect.poll(() => signed(page)).toEqual(["credits[_key=ben].role"]);
});

test("the focused marked field in a list has a thicker outline than the others, wherever the pointer rests", async ({
  page,
  demo,
}) => {
  await seedCredits(
    demo,
    "d.png",
    { _key: "ana", name: "Ana" },
    { _key: "ben", name: "Ben" },
    { _key: "cleo", name: "Cleo" },
  );
  await demo.openEditor({ extra: "&publishrule=1" });
  await openSheet(page);
  await goTo(page, "Add a role for this person").first().focus();
  await page.keyboard.press("Enter");
  await expect(role(page, "ana")).toBeFocused();
  await role(page, "cleo").hover();
  // The pointer's field has the message, so the outline alone says where the focus is.
  await expect.poll(() => signed(page)).toContain("credits[_key=ben].role");
  const outline = (key: string) =>
    role(page, key).evaluate((node) => {
      const { outlineStyle, outlineColor, outlineWidth } = getComputedStyle(node);
      return { look: `${outlineStyle} ${outlineColor}`, width: parseFloat(outlineWidth) };
    });
  const [focused, rest, hovered] = [await outline("ana"), await outline("ben"), await outline("cleo")];
  expect(rest.width).toBeGreaterThan(0);
  expect(focused.width).toBeGreaterThan(rest.width);
  expect(hovered.width).toBe(rest.width);
  expect(rest.look).toContain("solid");
  expect([focused.look, hovered.look]).toEqual([rest.look, rest.look]);
});

test("a sign follows its field on a scroll and a layout change, and so does the message", async ({ page, demo }) => {
  await demo.openEditor({ extra: "&publishrule=1" });
  await addRoom(page);
  await openSheet(page);
  await mark(page);
  await expect.poll(() => signed(page)).toEqual(["cover.phone"]);
  const top = async () => (await page.locator(".cms-sign").boundingBox())?.y ?? NaN;
  const gap = async () => {
    const [said, field] = [await badge(page).boundingBox(), await page.locator(DESKTOP).boundingBox()];
    return said && field ? Math.round(field.y - said.y - said.height) : NaN;
  };
  const [before, above] = [await top(), await gap()];
  await page.evaluate(() => window.scrollBy({ top: 60, behavior: "instant" }));
  await expect.poll(async () => Math.abs(before - 60 - (await top()))).toBeLessThan(2);
  await expect.poll(() => signed(page)).toEqual(["cover.phone"]);
  // Something above grows, with no scroll the page asked for.
  await page.locator("#story-title").evaluate((node) => node.style.setProperty("padding-top", "40px"));
  await expect.poll(() => signed(page)).toEqual(["cover.phone"]);
  await expect.poll(gap).toBe(above);
  // Out of the window, it isn't drawn at the window's edge.
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" }));
  await expect.poll(() => signed(page)).toEqual([]);
});

test("a sign hides while an item's toolbar lies over it, and is back once the toolbar goes", async ({ page, demo }) => {
  await seedCredits(demo, "", { _key: "ana", name: "Ana" }, { _key: "ben", name: "Ben" });
  await demo.openEditor({ extra: "&publishrule=1" });
  await addRoom(page);
  await openSheet(page);
  await mark(page);
  await centre(page.locator("#story-credits"));
  await page.mouse.move(0, 0);
  const roles = ["credits[_key=ana].role", "credits[_key=ben].role"];
  await expect.poll(() => signed(page)).toEqual(roles);
  // The first item's toolbar sits on the list's outline, over the item's top right corner.
  await page.locator("#story-credits .credit__name").first().hover();
  await expect.poll(() => signed(page)).not.toContain(roles[0]);
  await expect.poll(() => overTools(page)).toEqual({ tools: 1, over: 0 });
  await page.mouse.move(0, 0);
  await expect.poll(() => signed(page)).toEqual(roles);
});

test.describe("390px wide", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a full-width field's sign stays wholly inside the window", async ({ page, demo }) => {
    await demo.openEditor({ extra: "&publishrule=1" });
    await openSheet(page);
    await mark(page);
    await expect.poll(() => signed(page)).toEqual(["cover.phone"]);
    await page.evaluate(() => document.body.style.setProperty("padding-inline", "0"));
    const edges = () =>
      page.evaluate(() => {
        const sign = document.querySelector(".cms-sign")?.getBoundingClientRect();
        const field = document.querySelector("#story-phone")?.getBoundingClientRect();
        const width = document.documentElement.clientWidth;
        return { field: Math.round((field?.right ?? 0) - width), sign: Math.round((sign?.right ?? 0) - width) };
      });
    await expect.poll(edges).toEqual({ field: 0, sign: 0 });
  });
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("no sign lies over an item's chip", async ({ page, demo }) => {
    await seedCredits(demo, "", { _key: "ana", name: "Ana" }, { _key: "ben", name: "Ben" });
    await demo.openEditor({ extra: "&publishrule=1" });
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    await openSheet(page);
    await mark(page);
    await centre(page.locator("#story-credits"));
    // The first item's chip is over its corner, as its toolbar would be.
    await expect.poll(() => signed(page)).not.toContain("credits[_key=ana].role");
    await expect.poll(() => overTools(page)).toEqual({ tools: 2, over: 0 });
  });
});

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 375, height: 740 },
]) {
  test.describe(`axe, ${viewport.width}px wide`, () => {
    test.use({ viewport });
    test("no WCAG 2.2 AA violations on a marked page", async ({ page, demo, browserName }) => {
      test.skip(browserName === "firefox", FIREFOX_AXE_SEGFAULT);
      await demo.openEditor({ extra: "&publishrule=1" });
      await openSheet(page);
      await mark(page);
      await expect(badge(page)).toHaveText("Add a desktop image");
      await expect.poll(() => signed(page)).toEqual(["cover.phone"]);
      for (const colorScheme of SCHEMES) {
        await page.emulateMedia({ colorScheme });
        expect(await axeChrome(page), colorScheme).toEqual([]);
      }
    });
  });
}
