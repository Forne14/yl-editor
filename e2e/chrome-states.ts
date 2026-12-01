// The chrome's states, built from a fresh tenant each, shared by the specs that sweep them: a11y.spec.ts runs axe on
// them with the chrome's own defaults, theme.spec.ts with the example host theme linked. A state leaves the page in it.
import AxeBuilder from "@axe-core/playwright";
import { buns, makePng } from "../examples/demo/media-images.ts";
import { LARGE_HERO, largePng } from "./large-upload.ts";
import { editorUrl, expect, waitForEditor, type Demo, type Guard, type HostTheme } from "./fixtures.ts";
import type { FileChooser, Locator, Page } from "@playwright/test";

export const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
export const SCHEMES = ["light", "dark"] as const;

/** axe over the chrome only (not the demo page around it), one line per failing node. */
export async function axeChrome(page: Page, disabledRules: string[] = []): Promise<string[]> {
  let builder = new AxeBuilder({ page }).setLegacyMode().withTags(WCAG_TAGS).include(".cms-root");
  if ((await page.locator(".cms-field").count()) > 0) builder = builder.include(".cms-field");
  if (disabledRules.length > 0) builder = builder.disableRules(disabledRules);
  const { violations } = await builder.analyze();
  return violations.flatMap((violation) =>
    violation.nodes.map(
      (node) =>
        `${violation.id} on ${node.target.join(" ")}: ${node.failureSummary?.replace(/\s+/g, " ").trim() ?? ""}`,
    ),
  );
}

export type AxeRun = (page: Page) => Promise<string[]>;

/**
 * axe without `aria-prohibited-attr`, on Firefox only, for the "media fields at rest" state. Without it Firefox's content
 * process segfaulted there once (EXC_BAD_ACCESS, a null read in XUL called from JIT code, in the macOS crash report),
 * while that rule walked `<section aria-labelledby>` whose labelling heading is a field carrying the chrome's
 * `aria-describedby`; with it, it has passed. The DOM is the same as in states that pass, so it is the browser, not our
 * markup (#3 PR 3 diagnosis). Chromium and WebKit run the full rule set there, and Firefox on every other state.
 */
export const axeWithoutProhibitedAttrOnFirefox =
  (browserName: string): AxeRun =>
  (page) =>
    axeChrome(page, browserName === "firefox" ? ["aria-prohibited-attr"] : []);

export async function editText(page: Page, field: Locator, text: string): Promise<void> {
  await field.click();
  await expect(field).toHaveAttribute("contenteditable", /^(plaintext-only|true)$/);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await expect(field).toHaveAttribute("data-cms-state", /^(saved|failed)$/);
}

export const barButton = (page: Page, name: string) =>
  page.locator(".cms-bar").getByRole("button", { name, exact: true });

export interface StateContext {
  page: Page;
  demo: Demo;
  guard: Guard;
  /** The host theme to link, or none for the chrome's own defaults. */
  theme?: HostTheme | undefined;
}

export interface ChromeState {
  name: string;
  /** Builds the state from a fresh tenant and leaves the page in it. */
  setup(context: StateContext): Promise<void>;
  /** How axe runs on it, per engine. Default: the full rule set. */
  axe?: (browserName: string) => AxeRun;
  /** The axe check is `test.fixme` on Firefox, at every width (see FIREFOX_AXE_SEGFAULT). */
  fixmeOnFirefox?: true;
}

/**
 * Firefox's content process segfaults during the axe walk of these media states, at desktop width and at 375px:
 * EXC_BAD_ACCESS, a null read in XUL called from JIT code, in the macOS crash report, whichever rule set runs. The DOM
 * matches states that pass, so it is the browser, not our markup (#3 PR 3 diagnosis). Chromium and WebKit run the full
 * check on them. Narrowed on 2026-12-01 (#62): axe's `target-size` rule alone crashes it, on the visible popover buttons,
 * in Playwright's Firefox 159 and in stock Firefox 161 (`channel: "moz-firefox"`). Idle, colour-scheme switches, a
 * getComputedStyle/getBoundingClientRect walk, an elementsFromPoint sweep and the other rules don't. A static copy of the
 * same DOM doesn't crash either.
 */
export const FIREFOX_AXE_SEGFAULT =
  "Firefox content process segfaults (EXC_BAD_ACCESS in XUL from JIT code) during axe here";

export const popoverState = (
  name: string,
  selector: string,
  ready: (popover: Locator) => Promise<void>,
): ChromeState => ({
  name: `${name} popover open`,
  async setup({ page, demo, theme }) {
    await demo.openEditor({ theme });
    await page.locator(selector).click();
    const popover = page.locator(".cms-popover");
    await expect(popover).toBeVisible();
    await ready(popover);
  },
});

// ---------- The media widget's popover states (`?media=1`, the test store's switches) ----------

export const MEDIA_PNG = () => ({ name: "buns.png", mimeType: "image/png", buffer: makePng(200, 120, buns) });

export async function openMedia(page: Page, query = "", theme?: HostTheme): Promise<void> {
  await page.goto(editorUrl({ media: true, theme, extra: query }));
  await waitForEditor(page);
}

export async function setMedia(page: Page, mode: Record<string, unknown>): Promise<void> {
  expect((await page.request.post("/__test/media", { data: mode })).ok()).toBe(true);
}

/** Opens the hero and, with `file`, picks it through Replace (or Choose file on an empty hero). */
export async function openHero(page: Page, file?: Parameters<FileChooser["setFiles"]>[0]): Promise<Locator> {
  await page.locator("#gallery-hero").click();
  const popover = page.locator(".cms-popover.cms-media");
  await expect(popover).toBeVisible();
  if (file) {
    const chooser = page.waitForEvent("filechooser");
    await popover.getByRole("button", { name: /^(Replace|Choose file)$/ }).click();
    await (await chooser).setFiles(file);
  }
  return popover;
}

export const mediaState = (name: string, setup: (context: StateContext) => Promise<void>): ChromeState => ({
  name: `media popover: ${name}`,
  setup,
});

export const MEDIA_STATES: ChromeState[] = [
  mediaState("picker on an empty field", async ({ page, demo, theme }) => {
    await demo.seed({ key: "pages/gallery", draft: { title: "Gallery", hero: null } });
    await openMedia(page, "", theme);
    const popover = await openHero(page);
    await expect(popover.getByRole("button", { name: "Choose file" })).toBeFocused();
  }),
  mediaState("filled, alt text focused", async ({ page, theme }) => {
    await openMedia(page, "", theme);
    const popover = await openHero(page);
    await expect(popover.getByLabel("Alt text")).toBeFocused();
  }),
  mediaState("decorative", async ({ page, theme }) => {
    await openMedia(page, "", theme);
    const popover = await openHero(page);
    await popover.getByLabel("Decorative: screen readers skip it").check();
    await expect(popover.getByLabel("Alt text")).toBeDisabled();
  }),
  mediaState("uploading, determinate", async ({ page, theme }) => {
    // Held by the demo server after 1 MB of a body larger than any socket buffer: it stays mid-upload, with a percent.
    await setMedia(page, { holdAfterBytes: 1_000_000 });
    await openMedia(page, LARGE_HERO, theme);
    const popover = await openHero(page, largePng("buns.png"));
    await expect(popover.locator(".cms-media__file .cms-media__meta")).toHaveText(/^32 MB · \d+%$/);
  }),
  mediaState("processing, the alt text kept and asked about", async ({ page, theme }) => {
    await setMedia(page, { process: "async", readyAfterPolls: 50 });
    await openMedia(page, "", theme);
    const popover = await openHero(page, MEDIA_PNG());
    await expect(popover.locator(".cms-media__file .cms-media__meta")).toHaveText(/Processing…$/);
    await expect(popover.getByText("Is it still right?", { exact: false })).toBeVisible();
  }),
  mediaState("server busy, trying again", async ({ page, guard, theme }) => {
    // The 503 the store answers is logged by the browser.
    guard.allowFailedRequests();
    await setMedia(page, { busy: 1, retryAfterMs: 30_000 });
    await openMedia(page, "", theme);
    const popover = await openHero(page, MEDIA_PNG());
    await expect(popover).toContainText("The server is busy. Trying again in");
  }),
  mediaState("ready", async ({ page, theme }) => {
    await openMedia(page, "", theme);
    const popover = await openHero(page, MEDIA_PNG());
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", "/media/m3");
  }),
  mediaState("wrong type refused", async ({ page, theme }) => {
    await openMedia(page, "", theme);
    const popover = await openHero(page, {
      name: "menu.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF"),
    });
    await expect(popover.locator(".cms-diff:visible")).toContainText("PDF isn’t supported");
  }),
  {
    ...mediaState("job failed, with Retry", async ({ page, theme }) => {
      await setMedia(page, { process: "async", readyAfterPolls: 1, fail: "the image is too tall" });
      await openMedia(page, "", theme);
      const popover = await openHero(page, MEDIA_PNG());
      await expect(popover.getByRole("button", { name: "Retry" })).toBeFocused({ timeout: 15_000 });
    }),
    fixmeOnFirefox: true,
  },
  {
    ...mediaState("gave up waiting, with Keep waiting", async ({ page, theme }) => {
      await setMedia(page, { process: "async", readyAfterPolls: 50 });
      await openMedia(page, "&mediaJobTimeout=1500", theme);
      const popover = await openHero(page, MEDIA_PNG());
      await expect(popover.getByRole("button", { name: "Keep waiting" })).toBeFocused({ timeout: 15_000 });
    }),
    fixmeOnFirefox: true,
  },
  mediaState("saved image no longer found", async ({ page, demo, theme }) => {
    await demo.seed({ key: "pages/gallery", draft: { title: "Gallery", hero: { id: "m99", alt: "Gone" } } });
    await openMedia(page, "", theme);
    const popover = await openHero(page);
    await expect(popover).toContainText("The image saved here can’t be found.");
  }),
  {
    name: "media fields at rest: an empty wrapper, and the No alt text chip on a focused field",
    axe: axeWithoutProhibitedAttrOnFirefox,
    async setup({ page, demo, theme }) {
      await demo.seed({
        key: "pages/gallery",
        draft: { title: "Gallery", hero: null, card: { id: "m2", alt: "" } },
      });
      await openMedia(page, "", theme);
      await expect(page.locator("#gallery-hero")).toHaveAttribute("data-cms-empty", "Add image");
      const card = page.locator("#gallery-card");
      await card.click();
      await expect(page.locator(".cms-popover.cms-media").getByLabel("Alt text")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.locator(".cms-popover.cms-media")).toHaveCount(0);
      // A scroll hides the badge: focus again, without scrolling, until it stays.
      await expect(async () => {
        await card.evaluate((node) => {
          node.blur();
          node.focus({ preventScroll: true });
        });
        await expect(page.locator(".cms-badge--warning")).toBeVisible({ timeout: 500 });
      }).toPass();
    },
  },
  {
    name: "media field ready to save, its badge and toast",
    async setup({ page, theme }) {
      await setMedia(page, { process: "async", readyAfterPolls: 2 });
      await openMedia(page, "", theme);
      const popover = await openHero(page, MEDIA_PNG());
      await expect(popover.locator(".cms-media__file .cms-media__meta")).toHaveText(/Processing…$/);
      await page.mouse.click(4, 4);
      const hero = page.locator("#gallery-hero");
      await expect(hero).toHaveAttribute("data-cms-state", "ready", { timeout: 15_000 });
      await page.locator("#gallery-title").focus();
      await hero.focus();
      await expect(page.locator(".cms-badge")).toHaveText("Hero image · ready to save");
      await expect(page.locator(".cms-toast")).toContainText("Hero image is ready.");
    },
  },
  {
    name: "media field with a file dragged over it",
    async setup({ page, theme }) {
      await openMedia(page, "", theme);
      const hero = page.locator("#gallery-hero");
      const dataTransfer = await page.evaluateHandle(() => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([new Uint8Array([1, 2, 3])], "buns.png", { type: "image/png" }));
        return transfer;
      });
      await hero.dispatchEvent("dragenter", { dataTransfer });
      await hero.dispatchEvent("dragover", { dataTransfer });
      await expect(hero).toHaveClass(/\bcms-field--drop\b/);
      await expect(page.locator(".cms-badge")).toHaveText("Drop to upload to Hero image");
    },
  },
  {
    name: "media field uploading in the background, with its veil",
    async setup({ page, theme }) {
      await setMedia(page, { process: "async", readyAfterPolls: 500 });
      await openMedia(page, "", theme);
      const popover = await openHero(page, MEDIA_PNG());
      await expect(popover.locator(".cms-media__file .cms-media__meta")).toHaveText(/Processing…$/);
      await page.mouse.click(4, 4);
      await expect(popover).toBeHidden();
      await expect(page.locator(".cms-media-veil")).toBeVisible();
      await expect(page.locator(".cms-media-veil")).toHaveText("buns.png · Processing…");
    },
    // Yassine, 2026-12-01 (#62): crashed on Firefox in CI twice running on #66 and once on #63. Lifted under #59.
    fixmeOnFirefox: true,
  },
];

export const STATES: ChromeState[] = [
  ...MEDIA_STATES,
  {
    name: "idle bar",
    async setup({ demo, theme }) {
      await demo.openEditor({ theme });
    },
  },
  {
    name: "badge shown on a focused field",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ theme });
      await page.locator("#home-price").focus();
      await expect(page.locator(".cms-badge")).toHaveText("Price · number");
    },
  },
  {
    name: "text widget editing in place",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ theme });
      await page.locator("#home-title").click();
      await expect(page.locator("#home-title")).toHaveAttribute("contenteditable", /^(plaintext-only|true)$/);
    },
  },
  popoverState("toggle", "#home-live", (popover) => expect(popover.getByRole("switch")).toBeFocused()),
  popoverState("select", "#home-status", (popover) => expect(popover.getByRole("combobox")).toBeFocused()),
  popoverState("number", "#home-price", (popover) => expect(popover.getByRole("spinbutton")).toBeFocused()),
  popoverState("tags", "#home-tags", (popover) => expect(popover.locator(".cms-chip")).toHaveCount(2)),
  popoverState("date", "#home-date", (popover) => expect(popover.locator("input[type=date]")).toBeFocused()),
  popoverState("url", "#home-link", (popover) => expect(popover.getByRole("textbox")).toBeFocused()),
  // A real badInput, refused on Enter: "1e" in the number, one emptied segment of the date. Every engine here makes one.
  // Keys go through the page's keyboard, as a user types them: `locator.press` refocuses the input first.
  popoverState("number, with the incomplete-value line,", "#home-price", async (popover) => {
    const input = popover.getByRole("spinbutton");
    await expect(input).toBeFocused();
    const { keyboard } = popover.page();
    await keyboard.press("ControlOrMeta+a");
    await keyboard.type("1e");
    await keyboard.press("Enter");
    expect(await input.evaluate((node: HTMLInputElement) => node.validity.badInput)).toBe(true);
    await expect(popover.locator(".cms-diff .cms-error")).toBeVisible();
  }),
  popoverState("date, with the incomplete-value line,", "#home-date", async (popover) => {
    const input = popover.locator("input[type=date]");
    await expect(input).toBeFocused();
    const { keyboard } = popover.page();
    await keyboard.press("Backspace");
    await keyboard.press("Enter");
    expect(await input.evaluate((node: HTMLInputElement) => node.validity.badInput)).toBe(true);
    await expect(popover.locator(".cms-diff .cms-error")).toBeVisible();
  }),
  {
    name: "rich text toolbar, with focus and its tooltip on a button",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ theme });
      await page.locator(".lede p").click();
      await page.keyboard.press("Alt+F10");
      await expect(page.locator(".cms-toolbar .cms-tooltip")).toBeVisible();
    },
  },
  {
    name: "rich text link row, with the refused-address line",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ theme });
      await page.locator(".lede p").click();
      await page.keyboard.press("ControlOrMeta+k");
      await page.keyboard.type("javascript:x");
      await page.keyboard.press("Enter");
      await expect(page.locator(".cms-toolbar .cms-error")).toBeVisible();
    },
  },
  {
    name: "rich text paste options",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ theme });
      const lede = page.locator(".lede");
      await lede.locator("p").click();
      await lede.evaluate((node) => {
        const transfer = new DataTransfer();
        transfer.setData("text/html", "<p>Rye <b>daily</b></p>");
        transfer.setData("text/plain", "Rye daily");
        const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: transfer });
        node.dispatchEvent(event);
      });
      await expect(page.locator(".cms-toolbar__paste")).toBeVisible();
    },
  },
  {
    name: "richtext fallback note",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ richtext: "fallback", theme });
      await page.locator(".lede").click();
      await expect(page.locator(".cms-popover--note")).toContainText("Plain text only");
    },
  },
  {
    name: "Publish sheet with diffs",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ theme });
      await editText(page, page.locator("#home-title"), "A new title");
      await editText(page, page.locator("#about-body"), "A new body");
      await barButton(page, "Publish").click();
      const sheet = page.getByRole("dialog", { name: "Publish these documents?" });
      await expect(sheet.locator(".cms-diff li")).toHaveCount(2);
    },
  },
  {
    name: "Publish sheet with scheduling and the past-time note",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ scheduling: true, theme });
      await editText(page, page.locator("#home-title"), "Later title");
      await barButton(page, "Publish").click();
      const sheet = page.getByRole("dialog", { name: "Publish these documents?" });
      await expect(sheet.locator(".cms-diff li")).toHaveCount(1);
      await sheet.getByLabel("Publish at (optional)").fill("2020-01-01T09:00");
      await expect(sheet).toContainText("That time is in the past");
      await expect(sheet.getByRole("button", { name: "Schedule" })).toBeDisabled();
    },
  },
  {
    name: "Publish sheet with scheduling and the half-typed note",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ scheduling: true, theme });
      await editText(page, page.locator("#home-title"), "Later title");
      await barButton(page, "Publish").click();
      const sheet = page.getByRole("dialog", { name: "Publish these documents?" });
      await expect(sheet.locator(".cms-diff li")).toHaveCount(1);
      const input = sheet.getByLabel("Publish at (optional)");
      // A month alone: the first segment, in the en-US layout every engine runs here.
      await input.focus();
      await page.keyboard.type("11");
      await sheet.getByRole("button", { name: "Cancel" }).focus();
      await expect(sheet).toContainText("That date and time isn’t complete");
      await expect(input).toHaveAttribute("aria-invalid", "true");
      await expect(sheet.getByRole("button", { name: "Publish", exact: true })).toBeDisabled();
    },
  },
  {
    name: "Discard sheet with the delete warning",
    async setup({ page, demo, theme }) {
      await demo.seed({ key: "pages/about", draft: { title: "Never published", body: "Draft only" } });
      await demo.openEditor({ theme });
      await editText(page, page.locator("#about-title"), "Still never published");
      await barButton(page, "Discard").click();
      const sheet = page.getByRole("dialog", { name: "Discard drafts for these documents?" });
      await expect(sheet).toContainText("discarding deletes pages/about");
    },
  },
  {
    name: "Revisions drawer with the Restore confirm",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ theme });
      await barButton(page, "Revisions").click();
      const sheet = page.getByRole("dialog", { name: "Revisions" });
      await sheet
        .getByRole("button", { name: /^Restore revision/ })
        .first()
        .click();
      await expect(sheet.getByRole("button", { name: "Cancel" })).toBeFocused();
      await expect(sheet).toContainText("will be replaced");
    },
  },
  {
    name: "Revisions drawer with the Unpublish confirm",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ theme });
      await barButton(page, "Revisions").click();
      const sheet = page.getByRole("dialog", { name: "Revisions" });
      await sheet.getByRole("button", { name: "Unpublish" }).click();
      await expect(sheet.getByRole("button", { name: "Cancel" })).toBeFocused();
      await expect(sheet).toContainText("Take pages/home off the live site?");
    },
  },
  {
    name: "error toast with Retry after a failed save",
    async setup({ page, demo, guard, theme }) {
      guard.allowFailedRequests();
      await page.route("**/api/content/field", (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "internal", message: "The disk is full" } }),
        }),
      );
      await demo.openEditor({ theme });
      await editText(page, page.locator("#home-title"), "Will not save");
      const toast = page.locator(".cms-toast");
      await expect(toast).toHaveAttribute("data-kind", "error");
      await expect(toast.getByRole("button", { name: "Retry" })).toBeVisible();
    },
  },
  {
    name: "conflict toast",
    async setup({ page, demo, guard, theme }) {
      guard.allowFailedRequests();
      await demo.openEditor({ theme });
      await demo.content("POST", "field", { key: "pages/about", path: "title", value: "Changed elsewhere" });
      await editText(page, page.locator("#about-title"), "Mine");
      const toast = page.locator(".cms-toast");
      await expect(toast.getByRole("button", { name: "Keep mine (overwrite)" })).toBeVisible();
      await expect(toast.getByRole("button", { name: "Take theirs (reload field)" })).toBeVisible();
    },
  },
  {
    name: "locked field focused, its reason in the badge and the toast",
    async setup({ page, demo, theme }) {
      // The reason toast hides itself after a few seconds; a paused clock keeps it up while axe runs.
      await page.clock.install();
      await demo.openEditor({ theme });
      const footer = page.locator("#site-footer");
      await footer.click();
      await expect(page.locator(".cms-toast")).toContainText("Not editable");
      await expect(page.locator(".cms-badge")).toHaveClass(/cms-badge--locked/);
    },
  },
  {
    name: "collapsed to Edit this page after Done",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ theme });
      await barButton(page, "Done").click();
      await expect(page.getByRole("button", { name: "Edit this page" })).toBeVisible();
    },
  },
];
