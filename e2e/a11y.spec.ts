// WCAG 2.2 AA checks of the chrome in a real browser, under the demo's strict CSP (never `bypassCSP`):
//
// - axe-core over the chrome's surfaces (`.cms-root`, which popovers appended to <body> carry too) and the highlighted
//   `.cms-field`s, in every state the chrome can be in, light and dark, at desktop width and at 375px;
// - visible focus (2.4.7), its contrast against what it is drawn on (1.4.11, 3:1), focus not hidden behind the fixed
//   bar or toast (2.4.11) and target size (2.5.8, 24px; the chrome documents 44px) for every Tab stop;
// - reduced motion: transitions are opacity-only.
//
// axe is injected with `page.evaluate`, which no CSP governs, and the guard (fixtures.ts) would fail any test where it
// tripped one. It runs in legacy mode, so it never opens a second page in the context while a widget holds focus.
import AxeBuilder from "@axe-core/playwright";
import { buns, makePng } from "../examples/demo/media-images.ts";
import { LARGE_HERO, largePng } from "./large-upload.ts";
import { expect, test, waitForEditor, type Demo, type Guard } from "./fixtures.ts";
import type { FileChooser, Locator, Page } from "@playwright/test";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SCHEMES = ["light", "dark"] as const;

const tabKey = (browserName: string): string => (browserName === "webkit" ? "Alt+Tab" : "Tab");

/** axe over the chrome only (not the demo page around it), one line per failing node. */
async function axeChrome(page: Page, disabledRules: string[] = []): Promise<string[]> {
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

type AxeRun = (page: Page) => Promise<string[]>;

/**
 * axe without `aria-prohibited-attr`, on Firefox only, for the "media fields at rest" state. Without it Firefox's content
 * process segfaulted there once (EXC_BAD_ACCESS, a null read in XUL called from JIT code, in the macOS crash report),
 * while that rule walked `<section aria-labelledby>` whose labelling heading is a field carrying the chrome's
 * `aria-describedby`; with it, it has passed. The DOM is the same as in states that pass, so it is the browser, not our
 * markup (#3 PR 3 diagnosis). Chromium and WebKit run the full rule set there, and Firefox on every other state.
 */
const axeWithoutProhibitedAttrOnFirefox =
  (browserName: string): AxeRun =>
  (page) =>
    axeChrome(page, browserName === "firefox" ? ["aria-prohibited-attr"] : []);

/** Runs axe in light and dark, the page staying in whatever state the test built. */
async function expectNoAxeViolations(page: Page, run: AxeRun = (target) => axeChrome(target)): Promise<void> {
  const found: string[] = [];
  for (const colorScheme of SCHEMES) {
    await page.emulateMedia({ colorScheme });
    found.push(...(await run(page)).map((line) => `[${colorScheme}] ${line}`));
  }
  await page.emulateMedia({ colorScheme: null });
  expect(found).toEqual([]);
}

async function editText(page: Page, field: Locator, text: string): Promise<void> {
  await field.click();
  await expect(field).toHaveAttribute("contenteditable", /^(plaintext-only|true)$/);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await expect(field).toHaveAttribute("data-cms-state", /^(saved|failed)$/);
}

const barButton = (page: Page, name: string) => page.locator(".cms-bar").getByRole("button", { name, exact: true });

interface StateContext {
  page: Page;
  demo: Demo;
  guard: Guard;
}

interface ChromeState {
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
 * check on them.
 */
const FIREFOX_AXE_SEGFAULT = "Firefox content process segfaults (EXC_BAD_ACCESS in XUL from JIT code) during axe here";

const popoverState = (name: string, selector: string, ready: (popover: Locator) => Promise<void>): ChromeState => ({
  name: `${name} popover open`,
  async setup({ page, demo }) {
    await demo.openEditor();
    await page.locator(selector).click();
    const popover = page.locator(".cms-popover");
    await expect(popover).toBeVisible();
    await ready(popover);
  },
});

// ---------- The media widget's popover states (`?media=1`, the test store's switches) ----------

const MEDIA_PNG = () => ({ name: "buns.png", mimeType: "image/png", buffer: makePng(200, 120, buns) });

async function openMedia(page: Page, query = ""): Promise<void> {
  await page.goto(`/?edit=1&media=1${query}`);
  await waitForEditor(page);
}

async function setMedia(page: Page, mode: Record<string, unknown>): Promise<void> {
  expect((await page.request.post("/__test/media", { data: mode })).ok()).toBe(true);
}

/** Opens the hero and, with `file`, picks it through Replace (or Choose file on an empty hero). */
async function openHero(page: Page, file?: Parameters<FileChooser["setFiles"]>[0]): Promise<Locator> {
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

const mediaState = (name: string, setup: (context: StateContext) => Promise<void>): ChromeState => ({
  name: `media popover: ${name}`,
  setup,
});

const MEDIA_STATES: ChromeState[] = [
  mediaState("picker on an empty field", async ({ page, demo }) => {
    await demo.seed({ key: "pages/gallery", draft: { title: "Gallery", hero: null } });
    await openMedia(page);
    const popover = await openHero(page);
    await expect(popover.getByRole("button", { name: "Choose file" })).toBeFocused();
  }),
  mediaState("filled, alt text focused", async ({ page }) => {
    await openMedia(page);
    const popover = await openHero(page);
    await expect(popover.getByLabel("Alt text")).toBeFocused();
  }),
  mediaState("decorative", async ({ page }) => {
    await openMedia(page);
    const popover = await openHero(page);
    await popover.getByLabel("Decorative: screen readers skip it").check();
    await expect(popover.getByLabel("Alt text")).toBeDisabled();
  }),
  mediaState("uploading, determinate", async ({ page }) => {
    // Held by the demo server after 1 MB of a body larger than any socket buffer: it stays mid-upload, with a percent.
    await setMedia(page, { holdAfterBytes: 1_000_000 });
    await openMedia(page, LARGE_HERO);
    const popover = await openHero(page, largePng("buns.png"));
    await expect(popover.locator(".cms-media__file .cms-media__meta")).toHaveText(/^32 MB · \d+%$/);
  }),
  mediaState("processing, the alt text kept and asked about", async ({ page }) => {
    await setMedia(page, { process: "async", readyAfterPolls: 50 });
    await openMedia(page);
    const popover = await openHero(page, MEDIA_PNG());
    await expect(popover.locator(".cms-media__file .cms-media__meta")).toHaveText(/Processing…$/);
    await expect(popover.getByText("Is it still right?", { exact: false })).toBeVisible();
  }),
  mediaState("server busy, trying again", async ({ page, guard }) => {
    // The 503 the store answers is logged by the browser.
    guard.allowFailedRequests();
    await setMedia(page, { busy: 1, retryAfterMs: 30_000 });
    await openMedia(page);
    const popover = await openHero(page, MEDIA_PNG());
    await expect(popover).toContainText("The server is busy. Trying again in");
  }),
  mediaState("ready", async ({ page }) => {
    await openMedia(page);
    const popover = await openHero(page, MEDIA_PNG());
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", "/media/m3");
  }),
  mediaState("wrong type refused", async ({ page }) => {
    await openMedia(page);
    const popover = await openHero(page, {
      name: "menu.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF"),
    });
    await expect(popover.locator(".cms-diff:visible")).toContainText("PDF isn’t supported");
  }),
  {
    ...mediaState("job failed, with Retry", async ({ page }) => {
      await setMedia(page, { process: "async", readyAfterPolls: 1, fail: "the image is too tall" });
      await openMedia(page);
      const popover = await openHero(page, MEDIA_PNG());
      await expect(popover.getByRole("button", { name: "Retry" })).toBeFocused({ timeout: 15_000 });
    }),
    fixmeOnFirefox: true,
  },
  {
    ...mediaState("gave up waiting, with Keep waiting", async ({ page }) => {
      await setMedia(page, { process: "async", readyAfterPolls: 50 });
      await openMedia(page, "&mediaJobTimeout=1500");
      const popover = await openHero(page, MEDIA_PNG());
      await expect(popover.getByRole("button", { name: "Keep waiting" })).toBeFocused({ timeout: 15_000 });
    }),
    fixmeOnFirefox: true,
  },
  mediaState("saved image no longer found", async ({ page, demo }) => {
    await demo.seed({ key: "pages/gallery", draft: { title: "Gallery", hero: { id: "m99", alt: "Gone" } } });
    await openMedia(page);
    const popover = await openHero(page);
    await expect(popover).toContainText("The image saved here can’t be found.");
  }),
  {
    name: "media fields at rest: an empty wrapper, and the No alt text chip on a focused field",
    axe: axeWithoutProhibitedAttrOnFirefox,
    async setup({ page, demo }) {
      await demo.seed({
        key: "pages/gallery",
        draft: { title: "Gallery", hero: null, card: { id: "m2", alt: "" } },
      });
      await openMedia(page);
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
    async setup({ page }) {
      await setMedia(page, { process: "async", readyAfterPolls: 2 });
      await openMedia(page);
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
    async setup({ page }) {
      await openMedia(page);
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
    async setup({ page }) {
      await setMedia(page, { process: "async", readyAfterPolls: 500 });
      await openMedia(page);
      const popover = await openHero(page, MEDIA_PNG());
      await expect(popover.locator(".cms-media__file .cms-media__meta")).toHaveText(/Processing…$/);
      await page.mouse.click(4, 4);
      await expect(popover).toBeHidden();
      await expect(page.locator(".cms-media-veil")).toBeVisible();
      await expect(page.locator(".cms-media-veil")).toHaveText("buns.png · Processing…");
    },
  },
];

const STATES: ChromeState[] = [
  ...MEDIA_STATES,
  {
    name: "idle bar",
    async setup({ demo }) {
      await demo.openEditor();
    },
  },
  {
    name: "badge shown on a focused field",
    async setup({ page, demo }) {
      await demo.openEditor();
      await page.locator("#home-price").focus();
      await expect(page.locator(".cms-badge")).toHaveText("Price · number");
    },
  },
  {
    name: "text widget editing in place",
    async setup({ page, demo }) {
      await demo.openEditor();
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
    async setup({ page, demo }) {
      await demo.openEditor();
      await page.locator(".lede p").click();
      await page.keyboard.press("Alt+F10");
      await expect(page.locator(".cms-toolbar .cms-tooltip")).toBeVisible();
    },
  },
  {
    name: "rich text link row, with the refused-address line",
    async setup({ page, demo }) {
      await demo.openEditor();
      await page.locator(".lede p").click();
      await page.keyboard.press("ControlOrMeta+k");
      await page.keyboard.type("javascript:x");
      await page.keyboard.press("Enter");
      await expect(page.locator(".cms-toolbar .cms-error")).toBeVisible();
    },
  },
  {
    name: "rich text paste options",
    async setup({ page, demo }) {
      await demo.openEditor();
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
    async setup({ page, demo }) {
      await demo.openEditor({ richtext: "fallback" });
      await page.locator(".lede").click();
      await expect(page.locator(".cms-popover--note")).toContainText("Plain text only");
    },
  },
  {
    name: "Publish sheet with diffs",
    async setup({ page, demo }) {
      await demo.openEditor();
      await editText(page, page.locator("#home-title"), "A new title");
      await editText(page, page.locator("#about-body"), "A new body");
      await barButton(page, "Publish").click();
      const sheet = page.getByRole("dialog", { name: "Publish these documents?" });
      await expect(sheet.locator(".cms-diff li")).toHaveCount(2);
    },
  },
  {
    name: "Publish sheet with scheduling and the past-time note",
    async setup({ page, demo }) {
      await demo.openEditor({ scheduling: true });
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
    async setup({ page, demo }) {
      await demo.openEditor({ scheduling: true });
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
    async setup({ page, demo }) {
      await demo.seed({ key: "pages/about", draft: { title: "Never published", body: "Draft only" } });
      await demo.openEditor();
      await editText(page, page.locator("#about-title"), "Still never published");
      await barButton(page, "Discard").click();
      const sheet = page.getByRole("dialog", { name: "Discard drafts for these documents?" });
      await expect(sheet).toContainText("discarding deletes pages/about");
    },
  },
  {
    name: "Revisions drawer with the Restore confirm",
    async setup({ page, demo }) {
      await demo.openEditor();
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
    async setup({ page, demo }) {
      await demo.openEditor();
      await barButton(page, "Revisions").click();
      const sheet = page.getByRole("dialog", { name: "Revisions" });
      await sheet.getByRole("button", { name: "Unpublish" }).click();
      await expect(sheet.getByRole("button", { name: "Cancel" })).toBeFocused();
      await expect(sheet).toContainText("Take pages/home off the live site?");
    },
  },
  {
    name: "error toast with Retry after a failed save",
    async setup({ page, demo, guard }) {
      guard.allowFailedRequests();
      await page.route("**/api/content/field", (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "internal", message: "The disk is full" } }),
        }),
      );
      await demo.openEditor();
      await editText(page, page.locator("#home-title"), "Will not save");
      const toast = page.locator(".cms-toast");
      await expect(toast).toHaveAttribute("data-kind", "error");
      await expect(toast.getByRole("button", { name: "Retry" })).toBeVisible();
    },
  },
  {
    name: "conflict toast",
    async setup({ page, demo, guard }) {
      guard.allowFailedRequests();
      await demo.openEditor();
      await demo.content("POST", "field", { key: "pages/about", path: "title", value: "Changed elsewhere" });
      await editText(page, page.locator("#about-title"), "Mine");
      const toast = page.locator(".cms-toast");
      await expect(toast.getByRole("button", { name: "Keep mine (overwrite)" })).toBeVisible();
      await expect(toast.getByRole("button", { name: "Take theirs (reload field)" })).toBeVisible();
    },
  },
  {
    name: "locked field focused, its reason in the badge and the toast",
    async setup({ page, demo }) {
      // The reason toast hides itself after a few seconds; a paused clock keeps it up while axe runs.
      await page.clock.install();
      await demo.openEditor();
      const footer = page.locator("#site-footer");
      await footer.click();
      await expect(page.locator(".cms-toast")).toContainText("Not editable");
      await expect(page.locator(".cms-badge")).toHaveClass(/cms-badge--locked/);
    },
  },
  {
    name: "collapsed to Edit this page after Done",
    async setup({ page, demo }) {
      await demo.openEditor();
      await barButton(page, "Done").click();
      await expect(page.getByRole("button", { name: "Edit this page" })).toBeVisible();
    },
  },
];

test.describe("axe, desktop", () => {
  for (const state of STATES) {
    test(`no WCAG 2.2 AA violations: ${state.name}`, async ({ page, demo, guard, browserName }) => {
      test.fixme(browserName === "firefox" && state.fixmeOnFirefox === true, FIREFOX_AXE_SEGFAULT);
      await state.setup({ page, demo, guard });
      await expectNoAxeViolations(page, state.axe?.(browserName));
    });
  }
});

test.describe("axe, 375px wide", () => {
  test.use({ viewport: { width: 375, height: 740 } });
  for (const state of STATES) {
    test(`no WCAG 2.2 AA violations at 375px: ${state.name}`, async ({ page, demo, guard, browserName }) => {
      test.fixme(browserName === "firefox" && state.fixmeOnFirefox === true, FIREFOX_AXE_SEGFAULT);
      await state.setup({ page, demo, guard });
      await expectNoAxeViolations(page, state.axe?.(browserName));
    });
  }
});

// ---------- Visible focus, focus not obscured, target size ----------

interface FocusStop {
  name: string;
  chrome: boolean;
  focusVisible: boolean;
  dateInput: boolean;
  /** Whether plain `:focus` matches, to tell a missing ring apart from focus that isn't on the element at all. */
  focus: boolean;
  focusWithin: boolean;
  outlineStyle: string;
  outlineWidth: number;
  outline: Rgba;
  background: Rgba;
  /** The fixed surfaces covering every sampled point of the element, or null when any point shows it. */
  hiddenBy: string[] | null;
  width: number;
  height: number;
  /** 44px is what the chrome documents for its buttons and inputs; anything else needs the 24px of 2.5.8. */
  documentedTarget: boolean;
}

type Rgba = [number, number, number, number];

/** Everything about the focused element the checks need, measured in the page. */
const measureFocus = (page: Page): Promise<FocusStop | null> =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return null;
    const chrome = active.closest(".cms-root") !== null;
    if (!chrome && !active.classList.contains("cms-field")) return null;

    const parse = (color: string): [number, number, number, number] => {
      const parts = (/rgba?\(([^)]+)\)/.exec(color)?.[1] ?? "0,0,0,0")
        .split(/[\s,/]+/)
        .filter(Boolean)
        .map(Number);
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const over = (top: number[], bottom: number[]): [number, number, number, number] => {
      const alpha = top[3] ?? 1;
      return [0, 1, 2].map((i) => (top[i] ?? 0) * alpha + (bottom[i] ?? 0) * (1 - alpha)).concat(1) as [
        number,
        number,
        number,
        number,
      ];
    };
    // The canvas behind everything, in the page's used color scheme. CSSOM writes are allowed under the CSP.
    const probe = document.createElement("div");
    probe.style.backgroundColor = "Canvas";
    document.documentElement.append(probe);
    let background = parse(getComputedStyle(probe).backgroundColor);
    probe.remove();
    // The outline sits outside the element (offset), so what it is drawn on is the ancestors' background.
    const layers: number[][] = [];
    for (let node = active.parentElement; node; node = node.parentElement) {
      const layer = parse(getComputedStyle(node).backgroundColor);
      if (layer[3] > 0) layers.push(layer);
      if (layer[3] === 1) break;
    }
    for (const layer of layers.reverse()) background = over(layer, background);

    const style = getComputedStyle(active);
    const rect = active.getBoundingClientRect();
    const target = active.matches("input[type=checkbox]") ? (active.closest("label") ?? active) : active;
    const targetRect = target.getBoundingClientRect();

    const left = Math.max(rect.left, 0);
    const right = Math.min(rect.right, innerWidth);
    const top = Math.max(rect.top, 0);
    const bottom = Math.min(rect.bottom, innerHeight);
    let hiddenBy: string[] | null = [];
    if (right - left < 1 || bottom - top < 1) hiddenBy = ["outside the viewport"];
    else {
      for (const fx of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        for (const fy of [0.05, 0.25, 0.5, 0.75, 0.95]) {
          const hit = document.elementFromPoint(left + (right - left) * fx, top + (bottom - top) * fy);
          if (!hit || hit === active || active.contains(hit) || hit.contains(active)) {
            hiddenBy = null;
            break;
          }
          const surface = hit.closest(".cms-bar, .cms-toast, .cms-sheet, .cms-popover, .cms-enter");
          const label = surface ? `.${surface.className.split(" ").at(-1) ?? ""}` : hit.tagName.toLowerCase();
          if (!hiddenBy.includes(label)) hiddenBy.push(label);
        }
        if (hiddenBy === null) break;
      }
    }

    const name = active.id
      ? `#${active.id}`
      : `${active.tagName.toLowerCase()}${active instanceof HTMLInputElement ? `[type=${active.type}]` : ""}:${(
          active.getAttribute("aria-label") ??
          active.textContent ??
          ""
        )
          .trim()
          .slice(0, 30)}`;
    return {
      name,
      chrome,
      focusVisible: active.matches(":focus-visible"),
      dateInput: active.matches('input:is([type="date"], [type="datetime-local"])'),
      focus: active.matches(":focus"),
      focusWithin: active.matches(":focus-within"),
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth) || 0,
      outline: parse(style.outlineColor),
      background,
      hiddenBy,
      width: targetRect.width,
      height: targetRect.height,
      documentedTarget: active.matches(".cms-btn, .cms-input"),
    };
  });

const luminance = ([r, g, b]: Rgba): number => {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

const contrast = (a: Rgba, b: Rgba): number => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
};

const hex = ([r, g, b]: Rgba): string =>
  `#${[r, g, b].map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;

/** Every problem with one Tab stop, as readable lines; empty when it passes. */
function focusProblems(stop: FocusStop): string[] {
  const problems: string[] = [];
  const at = stop.name;
  // Chromium and WebKit never match :focus-visible on a date input, so chrome.css rings these on :focus-within. The
  // outline and contrast checks below apply to them like any other control.
  if (!stop.focusVisible && !(stop.dateInput && stop.focusWithin))
    problems.push(
      `${at}: keyboard focus does not match :focus-visible (:focus ${stop.focus}, :focus-within ${stop.focusWithin}) (2.4.7)`,
    );
  if (stop.outlineStyle === "none" || stop.outlineStyle === "hidden" || stop.outlineWidth <= 0) {
    problems.push(`${at}: no focus outline (outline ${stop.outlineStyle} ${stop.outlineWidth}px) (2.4.7)`);
  } else {
    const outline: Rgba = [
      ...([0, 1, 2].map((i) => stop.outline[i]! * stop.outline[3] + stop.background[i]! * (1 - stop.outline[3])) as [
        number,
        number,
        number,
      ]),
      1,
    ];
    const ratio = contrast(outline, stop.background);
    if (ratio < 3) {
      problems.push(
        `${at}: focus outline ${hex(outline)} on ${hex(stop.background)} is ${ratio.toFixed(2)}:1, under 3:1 (1.4.11)`,
      );
    }
  }
  if (
    stop.hiddenBy?.some((surface) => [".cms-bar", ".cms-toast", ".cms-enter", "outside the viewport"].includes(surface))
  ) {
    problems.push(`${at}: focused but entirely hidden by ${stop.hiddenBy.join(", ")} (2.4.11)`);
  }
  if (stop.chrome) {
    const min = stop.documentedTarget ? 44 : 24;
    if (stop.width < min - 0.5 || stop.height < min - 0.5) {
      problems.push(
        `${at}: target ${stop.width.toFixed(1)}×${stop.height.toFixed(1)}px, under ${min}px (${stop.documentedTarget ? "documented --cms-control-h" : "2.5.8"})`,
      );
    }
  }
  return problems;
}

/**
 * Presses Tab `presses` times from wherever focus is, measuring every stop in the chrome or on a field, in light and
 * in dark. `within` stops the walk when focus leaves that surface (a popover commits and closes when left).
 */
async function walkFocus(
  page: Page,
  browserName: string,
  presses: number,
  options: { within?: string; includeCurrent?: boolean } = {},
): Promise<{ stops: string[]; problems: string[] }> {
  const stops: string[] = [];
  const problems: string[] = [];
  const check = async () => {
    for (const colorScheme of SCHEMES) {
      await page.emulateMedia({ colorScheme });
      const stop = await measureFocus(page);
      if (!stop) return;
      if (colorScheme === "light") stops.push(stop.name);
      problems.push(...focusProblems(stop).map((line) => `[${colorScheme}] ${line}`));
    }
  };
  if (options.includeCurrent) await check();
  for (let press = 0; press < presses; press++) {
    if (options.within) {
      const next = await page.evaluate(
        (selector) => document.activeElement?.closest(selector) !== null,
        options.within,
      );
      // About to leave: measuring the next stop would commit and close the surface under test.
      if (!next) break;
    }
    await page.keyboard.press(tabKey(browserName));
    if (options.within) {
      const inside = await page.evaluate(
        (selector) => document.activeElement?.closest(selector) !== null,
        options.within,
      );
      if (!inside) break;
    }
    await check();
  }
  await page.emulateMedia({ colorScheme: null });
  // A date input in WebKit is several Tab stops (month, day, year) on one element: report each problem once.
  return { stops, problems: [...new Set(problems)] };
}

/**
 * Focuses `target` the way a keyboard user arrives: programmatic focus after a click doesn't count as keyboard focus
 * for `:focus-visible` (Firefox is strict about it), so step away and back with Shift+Tab, Tab.
 */
async function keyboardFocus(page: Page, browserName: string, target: Locator): Promise<void> {
  await target.focus();
  await page.keyboard.press(`Shift+${tabKey(browserName)}`);
  await page.keyboard.press(tabKey(browserName));
  await expect(target).toBeFocused();
}

for (const width of [1280, 375]) {
  test.describe(`visible focus, ${width}px wide`, () => {
    test.use({ viewport: { width, height: width === 375 ? 740 : 720 } });

    test("every field and bar control has a visible, contrasting, unobscured focus ring and a large target", async ({
      page,
      demo,
      browserName,
    }) => {
      await demo.openEditor();
      const { stops, problems } = await walkFocus(page, browserName, 15);
      expect(stops).toHaveLength(15);
      expect(problems).toEqual([]);
    });

    for (const [type, selector] of [
      ["toggle", "#home-live"],
      ["select", "#home-status"],
      ["number", "#home-price"],
      ["tags", "#home-tags"],
      ["date", "#home-date"],
      ["url", "#home-link"],
    ] as const) {
      test(`every control in the ${type} popover`, async ({ page, demo, browserName }) => {
        await demo.openEditor();
        await page.locator(selector).focus();
        await page.keyboard.press("Enter");
        await expect(page.locator(".cms-popover")).toBeVisible();
        const { stops, problems } = await walkFocus(page, browserName, 8, {
          within: ".cms-popover",
          includeCurrent: true,
        });
        expect(stops.length).toBeGreaterThanOrEqual(2);
        expect(problems).toEqual([]);
      });
    }

    test("the text field while editing in place", async ({ page, demo, browserName }) => {
      await demo.openEditor();
      await page.locator("#about-body").focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#about-body")).toHaveAttribute("contenteditable", /^(plaintext-only|true)$/);
      const { problems } = await walkFocus(page, browserName, 0, { includeCurrent: true });
      expect(problems).toEqual([]);
    });

    test("every control in the Publish sheet, with scheduling", async ({ page, demo, browserName }) => {
      await demo.openEditor({ scheduling: true });
      await editText(page, page.locator("#about-body"), "Changed");
      await barButton(page, "Publish").focus();
      await page.keyboard.press("Enter");
      const sheet = page.getByRole("dialog", { name: "Publish these documents?" });
      await expect(sheet.locator(".cms-diff li")).toHaveCount(1);
      await keyboardFocus(page, browserName, sheet.getByRole("button", { name: "Close" }));
      const { stops, problems } = await walkFocus(page, browserName, 6, { within: ".cms-sheet", includeCurrent: true });
      expect(stops.length).toBeGreaterThanOrEqual(4);
      expect(problems).toEqual([]);
    });

    test("every control in the Revisions drawer and its confirm prompt", async ({ page, demo, browserName }) => {
      await demo.openEditor();
      await barButton(page, "Revisions").focus();
      await page.keyboard.press("Enter");
      const sheet = page.getByRole("dialog", { name: "Revisions" });
      await expect(sheet.getByRole("button", { name: /^Restore revision/ })).toHaveCount(1);
      await keyboardFocus(page, browserName, sheet.getByRole("button", { name: "Close" }));
      const drawer = await walkFocus(page, browserName, 6, { within: ".cms-sheet", includeCurrent: true });
      expect(drawer.stops.length).toBeGreaterThanOrEqual(4);

      await keyboardFocus(page, browserName, sheet.getByRole("button", { name: "Unpublish" }));
      await page.keyboard.press("Enter");
      await expect(sheet.getByRole("button", { name: "Cancel" })).toBeFocused();
      const prompt = await walkFocus(page, browserName, 1, { within: ".cms-sheet", includeCurrent: true });
      expect(prompt.stops).toEqual(["button:Cancel", "button:Confirm"]);
      expect([...drawer.problems, ...prompt.problems]).toEqual([]);
    });

    test("the error toast's buttons", async ({ page, demo, guard, browserName }) => {
      guard.allowFailedRequests();
      await page.route("**/api/content/field", (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "internal", message: "The disk is full" } }),
        }),
      );
      await demo.openEditor();
      await editText(page, page.locator("#home-title"), "Will not save");
      const toast = page.locator(".cms-toast");
      await keyboardFocus(page, browserName, toast.getByRole("button", { name: "Retry" }));
      const { stops, problems } = await walkFocus(page, browserName, 1, { within: ".cms-toast", includeCurrent: true });
      expect(stops).toEqual(["button:Retry", "button:Close"]);
      expect(problems).toEqual([]);
    });

    test("Edit this page, after Done", async ({ page, demo, browserName }) => {
      await demo.openEditor();
      await barButton(page, "Done").focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("button", { name: "Edit this page" })).toBeFocused();
      const { stops, problems } = await walkFocus(page, browserName, 0, { includeCurrent: true });
      expect(stops).toEqual(["button:Edit this page"]);
      expect(problems).toEqual([]);
    });
  });
}

test.describe("a short window", () => {
  // Set before the page opens: Firefox stalls navigating a page whose viewport was resized while on about:blank.
  test.use({ viewport: { width: 1024, height: 420 } });

  test("a popover control is not hidden behind the bar when its field sits near the bottom", async ({ page, demo }) => {
    await demo.openEditor();
    // Every field, in order: each popover control and each in-place field must show at least partly when focused.
    const problems: string[] = [];
    for (const selector of ["#home-live", "#home-status", "#home-price", "#home-tags", "#home-date", "#home-link"]) {
      await page.locator(selector).focus();
      await page.keyboard.press("Enter");
      await expect(page.locator(".cms-popover")).toBeVisible();
      const stop = await measureFocus(page);
      if (stop) problems.push(...focusProblems(stop));
      await page.keyboard.press("Escape");
      await expect(page.locator(".cms-popover")).toHaveCount(0);
    }
    expect(problems).toEqual([]);
  });
});

/**
 * What covers Cancel in an open popover, or is wrong with where it is: nothing when the whole button is in the window
 * and on top at its corners and centre.
 */
const cancelProblems = (page: Page): Promise<string[]> =>
  page.locator(".cms-popover .cms-popover__actions button").evaluate((cancel) => {
    const rect = cancel.getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > innerHeight || rect.left < 0 || rect.right > innerWidth) {
      return [`outside the viewport: ${Math.round(rect.top)}–${Math.round(rect.bottom)} of ${innerHeight}`];
    }
    const problems: string[] = [];
    for (const [fx, fy] of [
      [0.5, 0.5],
      [0.05, 0.05],
      [0.95, 0.05],
      [0.05, 0.95],
      [0.95, 0.95],
    ] as const) {
      const hit = document.elementFromPoint(rect.left + rect.width * fx, rect.top + rect.height * fy);
      if (hit && (hit === cancel || cancel.contains(hit))) continue;
      const surface = hit?.closest(".cms-bar, .cms-toast, .cms-sheet, .cms-popover, .cms-enter");
      problems.push(`at ${fx},${fy}: ${surface ? surface.className : (hit?.tagName ?? "nothing")}`);
    }
    return problems;
  });

for (const { name, viewport } of [
  { name: "a short window", viewport: { width: 1024, height: 420 } },
  // Short enough that the sheet, capped at --cms-sheet-max-h, overflows once the line shows.
  { name: "a short bottom sheet", viewport: { width: 375, height: 200 } },
]) {
  test.describe(`${name}, with the incomplete-value line`, () => {
    test.use({ viewport });

    test("Cancel stays in view and on top of the bar once the line shows", async ({ page, demo }) => {
      await demo.openEditor();
      await page.locator("#home-price").focus();
      await page.keyboard.press("Enter");
      const popover = page.locator(".cms-popover");
      await expect(popover.getByRole("spinbutton")).toBeFocused();
      // Scroll so Cancel only just fits at the bottom of the window, as for a field near the bottom of the page: the
      // line then pushes it out. The bottom sheet is fixed, so scrolling the page changes nothing there.
      await page.evaluate(() => {
        const cancel = document.querySelector(".cms-popover .cms-popover__actions button");
        if (!cancel) throw new Error("no Cancel");
        window.scrollBy(0, cancel.getBoundingClientRect().bottom - innerHeight + 4);
      });
      expect(await cancelProblems(page)).toEqual([]);
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("1e");
      await page.keyboard.press("Enter");
      await expect(popover.locator(".cms-diff .cms-error")).toBeVisible();
      await expect(popover.getByRole("spinbutton")).toBeFocused();
      await expect.poll(() => cancelProblems(page)).toEqual([]);
      await expect(popover.locator(".cms-diff .cms-error")).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
      await expect(popover).toHaveCount(0);
    });
  });
}

// ---------- Reduced motion ----------

/** Every chrome element with a running transition, and what it transitions. */
const transitions = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".cms-root, .cms-root *, .cms-field")].flatMap((node) => {
      const style = getComputedStyle(node);
      const properties = style.transitionProperty.split(",").map((part) => part.trim());
      const durations = style.transitionDuration.split(",").map((part) => parseFloat(part) * 1000);
      return properties
        .map((property, index) => ({ property, duration: durations[index % durations.length] ?? 0 }))
        .filter(({ duration }) => duration > 0)
        .map(({ property, duration }) => ({
          node:
            ["cms-badge", "cms-popover", "cms-sheet", "cms-toast"].find((name) => node.classList.contains(name)) ??
            node.className.toString(),
          property,
          duration,
        }));
    }),
  );

test.describe("reduced motion", () => {
  test("with prefers-reduced-motion: reduce, every chrome transition is opacity-only and at most 120ms", async ({
    page,
    demo,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.install();
    await demo.openEditor();
    // Bring up the animated surfaces: the toast (paused clock: it stays) and a popover. The sheet and the badge are in
    // the DOM, hidden, and their computed transitions are the same.
    await page.locator("#site-footer").click();
    await expect(page.locator(".cms-toast")).toBeVisible();
    await page.locator("#home-status").click();
    await expect(page.locator(".cms-popover")).toBeVisible();

    const reduced = await transitions(page);
    const surfaces = new Set(reduced.map((entry) => entry.node));
    expect([...surfaces].sort()).toEqual(
      expect.arrayContaining(["cms-badge", "cms-popover", "cms-sheet", "cms-toast"]),
    );
    expect(reduced.filter((entry) => entry.property !== "opacity" || entry.duration > 120)).toEqual([]);
  });

  test("without the preference the same surfaces also move, so the reduced rule is what removes it", async ({
    page,
    demo,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await demo.openEditor();
    expect(
      (await transitions(page)).filter((entry) => entry.property === "transform").map((entry) => entry.node),
    ).toEqual(expect.arrayContaining(["cms-toast", "cms-sheet", "cms-badge"]));
  });

  test("no chrome element runs a CSS animation under reduced motion", async ({ page, demo }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await demo.openEditor();
    await page.locator("#home-tags").click();
    await expect(page.locator(".cms-popover")).toBeVisible();
    const animated = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".cms-root, .cms-root *, .cms-field")]
        .filter((node) => getComputedStyle(node).animationName !== "none")
        .map((node) => node.className.toString()),
    );
    expect(animated).toEqual([]);
  });
});
