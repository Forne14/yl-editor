// Publish readiness (#84), the browser facts only: keyboard and focus on the sheet's rows, Go to field (focus and
// scroll, never open), and the host markup coming back. The field markers moved to #102 (Chrome: field markers for
// publish readiness). The rules are in src/chrome/readiness-core.test.ts, the wiring in
// readiness-sheet.test.ts. The demo's `?publishrule=1` renders `stories/atlas`: its draft has no images (on the page)
// and no category (not on the page), and its publish rule asks for both.
import { expect, test } from "./fixtures.ts";
import type { Page } from "@playwright/test";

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
  await expect(desktop).toHaveAttribute("data-cms-state", "idle");
});

test("after Go to field, Done gives the page back with no chrome attribute left", async ({ page, demo }) => {
  await demo.openEditor({ extra: "&publishrule=1" });
  await openSheet(page);
  await goTo(page, "Add a desktop image").click();
  await expect(page.locator("#story-desktop")).toBeFocused();
  await page.locator(".cms-bar").getByRole("button", { name: "Done" }).click();
  for (const id of ["#story-desktop", "#story-phone"]) {
    for (const name of ["data-cms-state", "aria-describedby", "tabindex", "class"])
      await expect(page.locator(id)).not.toHaveAttribute(name, /.*/);
  }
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
