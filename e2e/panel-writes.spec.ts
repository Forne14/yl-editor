// A host panel saving fields through the editor's session (#98), with the demo's SEO panel (`?seo=1`): it edits two
// fields of pages/about that the page doesn't show, and the About heading that it does. Writes are held or recorded on
// the network, and every outcome is checked in the database.
import { axeChrome, barButton, FIREFOX_AXE_SEGFAULT, SCHEMES } from "./chrome-states.ts";
import { expect, test, type Demo } from "./fixtures.ts";
import type { Locator, Page } from "@playwright/test";

const BODY = "A small bakery on the corner.";

const sheet = (page: Page) => page.locator(".cms-sheet");
const toast = (page: Page) => page.locator(".cms-toast__message");
const changes = (page: Page) => page.locator(".cms-bar .cms-bar__changes");
const heading = (page: Page) => sheet(page).getByLabel("Page heading");
const seoTitle = (page: Page) => sheet(page).getByLabel("SEO title");
const seoDescription = (page: Page) => sheet(page).getByLabel("SEO description");
const saveButton = (page: Page) => sheet(page).getByRole("button", { name: "Save SEO" });

/** The panel has read the document once its controls take text. */
async function panelRead(page: Page): Promise<void> {
  await expect(heading(page)).toHaveValue("About us");
  await expect(heading(page)).toBeEditable();
}

async function openPanel(page: Page, demo: Demo): Promise<void> {
  await demo.openEditor({ extra: "&seo=1" });
  await barButton(page, "SEO").click();
  await panelRead(page);
}

/** Clicks near the left edge, clear of the sheet on the right. */
async function openField(field: Locator): Promise<void> {
  await field.click({ position: { x: 4, y: 4 } });
  await expect(field).toHaveAttribute("contenteditable", /^(plaintext-only|true)$/);
}

/** The body and answer of every field write, in the order sent. */
function fieldWrites(page: Page) {
  const sent: unknown[] = [];
  const statuses: number[] = [];
  const isField = (url: string) => new URL(url).pathname === "/api/content/field";
  page.on("request", (request) => {
    if (isField(request.url())) sent.push((request.postDataJSON() as { value: unknown }).value);
  });
  page.on("response", (response) => {
    if (isField(response.url())) statuses.push(response.status());
  });
  return { sent, statuses };
}

const draftOf = async (demo: Demo) => (await demo.readDoc("pages/about"))?.draft;

test("a save of fields the page doesn't show counts, is listed in Publish, and publishing puts it live", async ({
  page,
  demo,
}) => {
  await openPanel(page, demo);
  await expect(changes(page)).toHaveAttribute("data-documents", "0");
  await seoTitle(page).fill("Bread in town");
  await seoDescription(page).fill("Baked every morning.");
  await saveButton(page).click();
  await expect(changes(page)).toHaveAttribute("data-documents", "1");

  await barButton(page, "Publish").click();
  const about = sheet(page).locator('li[data-key="pages/about"]');
  await expect(sheet(page).locator("li[data-key]")).toHaveCount(1);
  await expect(about.locator('li[data-path="seoTitle"]')).toContainText("Bread in town");
  await expect(about.locator('li[data-path="seoDescription"]')).toContainText("Baked every morning.");
  await sheet(page).locator(".cms-sheet__actions").getByRole("button", { name: "Publish", exact: true }).click();
  await expect(sheet(page)).toBeHidden();
  expect((await demo.readDoc("pages/about"))?.published).toEqual({
    title: "About us",
    body: BODY,
    seoTitle: "Bread in town",
    seoDescription: "Baked every morning.",
  });
});

test("a page field saved straight after a panel save lands with no conflict", async ({ page, demo }) => {
  const writes = fieldWrites(page);
  await openPanel(page, demo);
  await seoTitle(page).fill("Bread in town");
  await saveButton(page).click();
  await expect(changes(page)).toHaveAttribute("data-documents", "1");

  const body = page.locator("#about-body");
  await openField(body);
  await body.fill("Open early.");
  await body.press("Enter");
  await expect(body).toHaveAttribute("data-cms-state", "saved");
  expect(writes.statuses).toEqual([200, 200]);
  expect(await draftOf(demo)).toEqual({ title: "About us", body: "Open early.", seoTitle: "Bread in town" });
});

test("another editor's change refuses the save, the panel keeps its text, and saving again after it lands", async ({
  page,
  demo,
  guard,
}) => {
  guard.allowFailedRequests();
  await openPanel(page, demo);
  await heading(page).fill("My heading");
  await seoTitle(page).fill("My SEO title");

  const version = (await demo.readDoc("pages/about"))?.version;
  const theirs = await demo.content("POST", "field", {
    key: "pages/about",
    path: "title",
    value: "Their heading",
    expectedVersion: version,
  });
  expect(theirs.status).toBe(200);

  await saveButton(page).click();
  await expect(toast(page)).toHaveText(
    "Not saved: pages/about changed since this page loaded. The page now shows the latest version.",
  );
  await expect(page.locator("#about-title")).toHaveText("Their heading");
  await expect(heading(page)).toHaveValue("My heading");
  await expect(seoTitle(page)).toHaveValue("My SEO title");
  expect(await draftOf(demo)).toEqual({ title: "Their heading", body: BODY });

  // The panel has read again: it says what is stored now beside its own text.
  await expect(heading(page)).toHaveAccessibleDescription("Saved now: Their heading");
  await saveButton(page).click();
  await expect(page.locator("#about-title")).toHaveText("My heading");
  expect(await draftOf(demo)).toEqual({ title: "My heading", body: BODY, seoTitle: "My SEO title" });
});

test("a field open on the page when the panel saves: its edit is stored first, then the panel's value wins", async ({
  page,
  demo,
}) => {
  const writes = fieldWrites(page);
  await openPanel(page, demo);
  await heading(page).fill("Panel heading");
  const title = page.locator("#about-title");
  await openField(title);
  await title.fill("Page heading");

  // Submitted without a press or a focus move, either of which would close the field before the panel saved: a panel
  // whose save runs after the editor's action finds a field open like this.
  await sheet(page)
    .locator("form")
    .evaluate((form: HTMLFormElement) => form.requestSubmit());

  await expect.poll(() => writes.statuses).toEqual([200, 200]);
  expect(writes.sent).toEqual(["Page heading", "Panel heading"]);
  await expect(title).toHaveText("Panel heading");
  await expect(title).not.toHaveAttribute("contenteditable");
  expect(await draftOf(demo)).toEqual({ title: "Panel heading", body: BODY });
});

test("while a panel save is on its way its field doesn't open and focus stays in the panel, then it opens", async ({
  page,
  demo,
}) => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let arrive!: () => void;
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  await page.route(
    (url) => url.pathname === "/api/content/field",
    async (route) => {
      arrive();
      await released;
      await route.continue();
    },
  );
  await openPanel(page, demo);
  await heading(page).fill("Panel heading");
  await heading(page).press("Enter");
  await arrived;

  const title = page.locator("#about-title");
  // The chrome's click handling alone: a real press moves focus to the field, which is the browser's doing.
  await title.dispatchEvent("click");
  await expect(title).not.toHaveAttribute("contenteditable");
  await expect(heading(page)).toBeFocused();

  release();
  await expect(title).toHaveText("Panel heading");
  await expect(heading(page)).toBeFocused();
  await openField(title);
});

test("the panel opens, takes text and saves by keyboard, and focus stays in it", async ({
  page,
  demo,
  browserName,
}) => {
  // WebKit on macOS moves plain Tab between form controls only; Option+Tab reaches buttons too.
  const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
  await demo.openEditor({ extra: "&seo=1" });
  const opener = barButton(page, "SEO");
  for (let presses = 0; presses < 40; presses++) {
    if (await opener.evaluate((node) => node === document.activeElement)) break;
    await page.keyboard.press(tab);
  }
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page)).toBeFocused();
  await panelRead(page);

  await page.keyboard.press(tab);
  await expect(seoTitle(page)).toBeFocused();
  await page.keyboard.type("Bread in town");
  await page.keyboard.press(tab);
  await expect(seoDescription(page)).toBeFocused();
  await page.keyboard.press(tab);
  await expect(saveButton(page)).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(toast(page)).toHaveText("Draft saved");
  await expect(changes(page)).toHaveAttribute("data-documents", "1");
  await expect(saveButton(page)).toBeFocused();
  expect(await draftOf(demo)).toEqual({ title: "About us", body: BODY, seoTitle: "Bread in town" });
});

test("axe finds no WCAG 2.2 AA violation with the panel open", async ({ page, demo, browserName }) => {
  test.skip(browserName === "firefox", FIREFOX_AXE_SEGFAULT);
  await openPanel(page, demo);
  for (const colorScheme of SCHEMES) {
    await page.emulateMedia({ colorScheme });
    expect(await axeChrome(page), colorScheme).toEqual([]);
  }
});
