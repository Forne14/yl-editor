// The default media widget in a real browser (spec docs/specs/artefacts/2026-11-media-widget.html §2.2-2.7, §3,
// §8.10, §8.12, §8.13; option B of 2026-11-media-background-save.html), on the demo's `?media=1` page: a hero in a
// wrapper (accept and an 8 MB maxBytes), a card that is the <img> itself, and a footer logo only `owner` may edit.
// Files come through the file chooser (`setInputFiles`); the test store's switches (POST /__test/media) drive 202 jobs,
// failures and the demo's upload throttle.
import type { Locator, Page } from "@playwright/test";
import { buns, makePng } from "../examples/demo/media-images.ts";
import { expect, test, waitForEditor, type Demo } from "./fixtures.ts";
import { LARGE_HERO, largePng } from "./large-upload.ts";

const tabKey = (browserName: string): string => (browserName === "webkit" ? "Alt+Tab" : "Tab");

async function openMedia(page: Page, query = ""): Promise<void> {
  await page.goto(`/?edit=1&media=1${query}`);
  await waitForEditor(page);
}

async function setMedia(page: Page, mode: Record<string, unknown>): Promise<void> {
  const response = await page.request.post("/__test/media", { data: mode });
  expect(response.ok()).toBe(true);
}

// Held by the demo server after its first megabyte (`holdAfterBytes`) until `releaseUpload`: with a body larger than
// any socket buffer (large-upload.ts), the browser reports partial progress for as long as the spec needs.
const holdUpload = (page: Page) => setMedia(page, { holdAfterBytes: 1_000_000 });
const releaseUpload = (page: Page) => setMedia(page, { holdAfterBytes: null });

const png = (name = "buns.png", size = 0) => ({ name, mimeType: "image/png", buffer: makePng(200, 120, buns, size) });

/**
 * Presses `trigger` (a click, or a key on the focused control) and hands `file` to the file chooser it opens: a name
 * (a small PNG of that name), a file built here, or `{ path }` of one on disk.
 */
async function choose(
  page: Page,
  press: () => Promise<void>,
  file: string | ReturnType<typeof png> | { path: string },
): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await press();
  await (await chooser).setFiles(typeof file === "string" ? png(file) : "path" in file ? file.path : file);
}

const popoverOf = (page: Page) => page.locator(".cms-popover.cms-media");
const hero = (page: Page) => page.locator("#gallery-hero");
const button = (scope: Locator, name: string) => scope.getByRole("button", { name, exact: true });
const rowMeta = (popover: Locator) => popover.locator(".cms-media__file .cms-media__meta");

async function storedGallery(demo: Demo) {
  const row = await demo.readDoc("pages/gallery");
  return (row?.draft ?? row?.published ?? {}) as Record<string, unknown>;
}

/** Counts the uploads the page sends. */
function countUploads(page: Page): () => number {
  let count = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/content/media") count += 1;
  });
  return () => count;
}

test.describe("the media widget", () => {
  test("pick, upload with progress, ready, alt text, Done saves { id, alt } and the page image updates", async ({
    page,
    demo,
  }) => {
    await demo.seed({
      key: "pages/gallery",
      draft: { title: "Gallery", hero: null },
      published: { title: "Gallery", hero: null },
    });
    await holdUpload(page);
    await openMedia(page, LARGE_HERO);
    await hero(page).click();
    const popover = popoverOf(page);
    const choose_ = button(popover, "Choose file");
    await expect(choose_).toBeFocused();
    await expect(popover).toContainText("JPEG, PNG, WebP, AVIF");
    await choose(page, () => choose_.click(), { path: largePng("cardamom-buns.png") });
    await expect(popover.locator(".cms-media__name")).toHaveText("cardamom-buns.png");
    // The row's total is the file's size, and a percentage shows while it sends (held: it can't finish yet).
    await expect(rowMeta(popover)).toHaveText(/^32 MB · ([1-9]|[1-9]\d)%$/);
    await expect(popover.getByRole("progressbar", { name: "Uploading cardamom-buns.png" })).toBeVisible();
    await expect(button(popover, "Done")).toHaveAttribute("aria-disabled", "true");
    const alt = popover.getByLabel("Alt text");
    await expect(alt).toBeFocused();
    await alt.fill("Cardamom buns cooling on a rack");
    await releaseUpload(page);
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", /^\/media\/m\d+$/, {
      timeout: 15_000,
    });
    await expect(popover).toContainText("cardamom-buns.png · 200 × 120");
    await expect(alt).toBeFocused();
    await button(popover, "Done").click();
    await expect(popover).toBeHidden();
    await expect(hero(page)).toHaveAttribute("data-cms-state", "saved");
    const saved = (await storedGallery(demo))["hero"] as { id: string; alt: string };
    expect(saved).toEqual({ id: expect.stringMatching(/^m\d+$/), alt: "Cardamom buns cooling on a rack" });
    const img = hero(page).locator("img");
    await expect(img).toHaveAttribute("src", `/media/${saved.id}`);
    await expect(img).toHaveAttribute("alt", "Cardamom buns cooling on a rack");
  });

  test('Decorative stores alt "" and decorative, and the page image gets alt=""', async ({ page, demo }) => {
    await openMedia(page);
    await hero(page).click();
    const popover = popoverOf(page);
    await expect(popover.getByLabel("Alt text")).toHaveValue("A sourdough loaf on a floured board");
    await popover.getByLabel("Decorative: screen readers skip it").check();
    await expect(popover.getByLabel("Alt text")).toBeDisabled();
    await button(popover, "Done").click();
    await expect(hero(page)).toHaveAttribute("data-cms-state", "saved");
    expect((await storedGallery(demo))["hero"]).toEqual({ id: "m1", alt: "", decorative: true });
    await expect(hero(page).locator("img")).toHaveAttribute("alt", "");
  });

  test("Replace keeps the alt text, selected, and asks whether it is still right", async ({ page, demo }) => {
    await openMedia(page);
    await hero(page).click();
    const popover = popoverOf(page);
    await choose(page, () => button(popover, "Replace").click(), "buns.png");
    const alt = popover.getByLabel("Alt text");
    await expect(alt).toHaveValue("A sourdough loaf on a floured board");
    await expect(
      popover.getByText("This alt text was written for the previous image. Is it still right?"),
    ).toBeVisible();
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", /^\/media\/m3$/);
    await button(popover, "Done").click();
    await expect(hero(page)).toHaveAttribute("data-cms-state", "saved");
    expect((await storedGallery(demo))["hero"]).toEqual({ id: "m3", alt: "A sourdough loaf on a floured board" });
  });

  test("a wrong type and a file over the limit are refused before a byte is sent", async ({ page }) => {
    const uploads = countUploads(page);
    await openMedia(page);
    await hero(page).click();
    const popover = popoverOf(page);
    await choose(page, () => button(popover, "Replace").click(), {
      name: "menu.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4"),
    });
    await expect(popover.locator(".cms-diff:visible")).toHaveText(
      /^PDF isn’t supported\. Use JPEG, PNG, WebP, AVIF,? or HEIC\.$/,
    );
    // Replace went with the filled view: focus moved to the picker's Choose file, not to the page.
    await expect(button(popover, "Choose file")).toBeFocused();
    await choose(page, () => button(popover, "Choose file").click(), png("harbour-raw.png", 8_000_001));
    await expect(popover.locator(".cms-diff:visible")).toHaveText("harbour-raw.png is 8 MB. The limit here is 8 MB.");
    expect(uploads()).toBe(0);
  });

  test("a 202 job is polled to ready", async ({ page, demo }) => {
    await setMedia(page, { process: "async", readyAfterPolls: 2 });
    await openMedia(page);
    await hero(page).click();
    const popover = popoverOf(page);
    await choose(page, () => button(popover, "Replace").click(), "buns.png");
    await expect(rowMeta(popover)).toHaveText(/ · Processing…$/);
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", /^\/media\/m3$/, {
      timeout: 15_000,
    });
    await button(popover, "Done").click();
    await expect(hero(page)).toHaveAttribute("data-cms-state", "saved");
    expect(((await storedGallery(demo))["hero"] as { id: string }).id).toBe("m3");
  });

  test("a failed job says why, moves focus to Retry, and Retry uploads again", async ({ page }) => {
    await setMedia(page, { process: "async", readyAfterPolls: 1, fail: "the image is too tall" });
    await openMedia(page);
    await hero(page).click();
    const popover = popoverOf(page);
    await choose(page, () => button(popover, "Replace").click(), "panorama.png");
    await expect(popover.locator(".cms-diff:visible")).toHaveText(
      "The server couldn’t process panorama.png: the image is too tall",
      {
        timeout: 15_000,
      },
    );
    // Focus was in Alt text, which the failed view hides: it moved to Retry, not to the page.
    await expect(button(popover, "Retry")).toBeFocused();
    await setMedia(page, { fail: null });
    await button(popover, "Retry").click();
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", /^\/media\/m\d+$/, {
      timeout: 15_000,
    });
  });

  test("a dropped connection moves focus to Retry", async ({ page, guard }) => {
    guard.allowFailedRequests();
    await page.route("**/api/content/media?*", (route) =>
      route.request().method() === "POST" ? route.abort("connectionreset") : route.fallback(),
    );
    await openMedia(page);
    await hero(page).click();
    const popover = popoverOf(page);
    await choose(page, () => button(popover, "Replace").click(), "buns.png");
    await expect(popover.locator(".cms-diff:visible")).toHaveText("The upload stopped: couldn’t reach the server.");
    await expect(button(popover, "Retry")).toBeFocused();
    await expect(button(popover, "Choose another file")).toBeVisible();
  });

  test("Cancel upload stops it mid-upload, says so, and saves nothing", async ({ page, demo }) => {
    await setMedia(page, { throttleMs: 200 });
    await openMedia(page);
    await hero(page).click();
    const popover = popoverOf(page);
    await choose(page, () => button(popover, "Replace").click(), png("big.png", 3_000_000));
    await expect(rowMeta(popover)).toHaveText(/^3 MB · /);
    await button(popover, "Cancel upload").click();
    await expect(popover).toBeHidden();
    await expect(page.locator(".cms-toast")).toContainText("Upload cancelled. Nothing was saved.");
    await expect(hero(page)).toBeFocused();
    await expect(hero(page)).not.toHaveAttribute("data-cms-state", "uploading");
    expect((await storedGallery(demo))["hero"]).toEqual({ id: "m1", alt: "A sourdough loaf on a floured board" });
    await expect(hero(page).locator("img")).toHaveAttribute("src", "/media/m1");
  });

  test("leaving mid-upload: it finishes in the background, then waits ready to save for the toast's Save", async ({
    page,
    demo,
  }) => {
    await setMedia(page, { process: "async", readyAfterPolls: 3 });
    await openMedia(page);
    await hero(page).click();
    const popover = popoverOf(page);
    await choose(page, () => button(popover, "Replace").click(), "buns.png");
    await popover.getByLabel("Alt text").fill("Buns");
    await expect(rowMeta(popover)).toHaveText(/ · Processing…$/);
    await page.locator("#gallery-title").evaluate((node) => node.scrollIntoView());
    await page.mouse.click(4, 4);
    await expect(popover).toBeHidden();
    await expect(hero(page)).toHaveAttribute("data-cms-state", "uploading");
    await expect(hero(page)).toHaveAttribute("data-cms-state", "ready", { timeout: 15_000 });
    const toast = page.locator(".cms-toast");
    await expect(toast).toContainText("Hero image is ready.");
    // The badge shows on focus: move focus off the field and back.
    await page.locator("#gallery-title").focus();
    await hero(page).focus();
    await expect(page.locator(".cms-badge")).toHaveText("Hero image · ready to save");
    // Nothing is written until the editor says so.
    expect(((await storedGallery(demo))["hero"] as { id: string }).id).toBe("m1");
    await button(toast, "Save").click();
    await expect(hero(page)).toHaveAttribute("data-cms-state", "saved");
    expect((await storedGallery(demo))["hero"]).toEqual({ id: "m3", alt: "Buns" });
  });

  test("Esc on a ready upload opened again keeps it ready, and writes nothing", async ({ page, demo }) => {
    await setMedia(page, { process: "async", readyAfterPolls: 2 });
    await openMedia(page);
    await hero(page).click();
    const popover = popoverOf(page);
    await choose(page, () => button(popover, "Replace").click(), "buns.png");
    await expect(rowMeta(popover)).toHaveText(/ · Processing…$/);
    await page.mouse.click(4, 4);
    await expect(hero(page)).toHaveAttribute("data-cms-state", "ready", { timeout: 15_000 });
    await button(page.locator(".cms-toast"), "Open").click();
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", "/media/m3");
    await expect(button(popover, "Discard upload")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();
    await expect(hero(page)).toHaveAttribute("data-cms-state", "ready");
    expect(((await storedGallery(demo))["hero"] as { id: string }).id).toBe("m1");
  });

  test("a locked media field opens nothing and says why", async ({ page }) => {
    const uploads = countUploads(page);
    await openMedia(page);
    await page.locator("#site-logo").click();
    await expect(page.locator(".cms-toast")).toContainText("Not editable");
    await expect(popoverOf(page)).toHaveCount(0);
    expect(uploads()).toBe(0);
  });

  test("an <img> field has no Remove image", async ({ page }) => {
    await openMedia(page);
    await page.locator("#gallery-card").click();
    const popover = popoverOf(page);
    await expect(button(popover, "Replace")).toBeVisible();
    await expect(button(popover, "Remove image")).toHaveCount(0);
  });

  test("at rest: Remove leaves an empty wrapper that says Add image, and Done gives the attribute back", async ({
    page,
    demo,
  }) => {
    await openMedia(page);
    await hero(page).click();
    await button(popoverOf(page), "Remove image").click();
    await expect(hero(page)).toHaveAttribute("data-cms-state", "saved");
    expect((await storedGallery(demo))["hero"]).toBeNull();
    await expect(hero(page)).toHaveAttribute("data-cms-empty", "Add image");
    expect(await hero(page).evaluate((node) => getComputedStyle(node, "::before").content)).toBe('"Add image"');
    const description = await hero(page).evaluate(
      (node) => document.getElementById(node.getAttribute("aria-describedby") ?? "")?.textContent ?? "",
    );
    expect(description).toContain("No image yet. Press Enter to add one.");
    await page.locator(".cms-bar").getByRole("button", { name: "Done", exact: true }).click();
    await expect(hero(page)).not.toHaveAttribute("data-cms-empty");
  });

  test("at rest: a loaded value with no alt text gets the No alt text chip after its badge", async ({ page, demo }) => {
    await demo.seed({ key: "pages/gallery", draft: { title: "Gallery", hero: { id: "m1", alt: "" } } });
    await openMedia(page);
    await hero(page).click();
    await expect(popoverOf(page).getByLabel("Alt text")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(popoverOf(page)).toHaveCount(0);
    // Focus again, without the scroll a focus can make. A scroll hides the badge, and the one Escape's refocus may have
    // caused can land late (WebKit), even after the chip showed: focus and measure again until both stay.
    const chip = page.locator(".cms-badge--warning");
    const main = page.locator(".cms-badge:not(.cms-badge--warning)");
    await expect(async () => {
      await hero(page).evaluate((node) => {
        node.blur();
        node.focus({ preventScroll: true });
      });
      await expect(chip).toBeVisible({ timeout: 500 });
      await expect(chip).toHaveText("No alt text");
      await expect(main).toHaveText("Hero image · media");
      const badge = await main.boundingBox();
      const chipBox = await chip.boundingBox();
      expect(badge).not.toBeNull();
      expect(chipBox).not.toBeNull();
      expect(chipBox?.x ?? 0).toBeGreaterThanOrEqual((badge?.x ?? 0) + (badge?.width ?? 0));
      expect(Math.round(chipBox?.y ?? 0)).toBe(Math.round(badge?.y ?? -1));
    }).toPass();
  });

  test("keyboard only: Tab, Space and Enter, with a visible focus ring on every stop", async ({
    page,
    demo,
    browserName,
  }) => {
    await openMedia(page);
    const field = hero(page);
    const ringed = async (locator: Locator) => {
      await expect(locator).toBeFocused();
      const ring = await locator.evaluate((node) => ({
        visible: node.matches(":focus-visible"),
        style: getComputedStyle(node).outlineStyle,
      }));
      expect(ring.visible).toBe(true);
      expect(ring.style).not.toBe("none");
    };
    await page.locator("#gallery-title").focus();
    await page.keyboard.press(tabKey(browserName));
    await ringed(field);
    await page.keyboard.press("Space");
    const popover = popoverOf(page);
    const alt = popover.getByLabel("Alt text");
    await ringed(alt);
    await page.keyboard.press(tabKey(browserName));
    await ringed(popover.getByLabel("Decorative: screen readers skip it"));
    await page.keyboard.press(tabKey(browserName));
    const replace = button(popover, "Replace");
    await ringed(replace);
    const chooser = page.waitForEvent("filechooser");
    await page.keyboard.press("Enter");
    // The dialog is up: focus stays on the button that opened it.
    const dialog = await chooser;
    await expect(replace).toBeFocused();
    await dialog.setFiles(png("buns.png"));
    // Replace went with the filled view; focus moved to Alt text, its old text selected.
    await ringed(alt);
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", "/media/m3");
    await expect(alt).toBeFocused();
    await page.keyboard.type("Buns on a rack");
    await page.keyboard.press("Enter");
    await expect(popover).toBeHidden();
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute("data-cms-state", "saved");
    expect((await storedGallery(demo))["hero"]).toEqual({ id: "m3", alt: "Buns on a rack" });
  });
});

// ---------- Drop, paste, the drop guard and the veil (§2.1, §3, §8.7, §8.8, §8.13) ----------
// Drops are DragEvents dispatched with a DataTransfer built in the page: they run the guard's and the chrome's real
// listeners on each engine, but a synthetic drop has no default action, so "doesn't navigate" is proven by the drop
// being cancelled, not by a navigation that would have happened. The page-image drags are real (mouse-driven) drags.

interface DropFile {
  name: string;
  type: string;
  bytes: number[];
}

const dropPng = (name = "buns.png"): DropFile => ({ name, type: "image/png", bytes: [...makePng(200, 120, buns)] });

/** A DataTransfer made in the page, holding `files` and any `data` (type → string). */
function transferIn(page: Page, files: DropFile[], data: Record<string, string> = {}) {
  return page.evaluateHandle(
    ({ files, data }) => {
      const transfer = new DataTransfer();
      for (const file of files)
        transfer.items.add(new File([new Uint8Array(file.bytes)], file.name, { type: file.type }));
      for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
      return transfer;
    },
    { files, data },
  );
}

/** Dispatches dragover then drop on `selector` and reads back what the page's listeners did with them. */
function dropIn(page: Page, selector: string, files: DropFile[], data: Record<string, string> = {}) {
  return page.evaluate(
    ({ selector, files, data }) => {
      const target = document.querySelector(selector) as HTMLElement;
      const transfer = new DataTransfer();
      for (const file of files)
        transfer.items.add(new File([new Uint8Array(file.bytes)], file.name, { type: file.type }));
      for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
      const fire = (type: string) => {
        const event = new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };
      const entered = fire("dragenter");
      const over = fire("dragover");
      const effect = transfer.dropEffect;
      const dropped = fire("drop");
      return { entered, over, effect, dropped };
    },
    { selector, files, data },
  );
}

/** Puts an image (and any text) on the system clipboard through the async clipboard API. */
async function clipboardImage(page: Page, browserName: string, text?: string): Promise<void> {
  if (browserName === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const bytes = [...makePng(200, 120, buns)];
  await page.evaluate(
    async ({ bytes, text }) => {
      const items: Record<string, Blob> = { "image/png": new Blob([new Uint8Array(bytes)], { type: "image/png" }) };
      if (text !== undefined) items["text/plain"] = new Blob([text], { type: "text/plain" });
      await navigator.clipboard.write([new ClipboardItem(items)]);
    },
    { bytes, text },
  );
}

test.describe("drop and paste on media fields", () => {
  test("a file dropped on the field: the badge reads Drop to upload to Hero image, then it uploads", async ({
    page,
    demo,
  }) => {
    await openMedia(page);
    const field = hero(page);
    const dataTransfer = await transferIn(page, [dropPng("cardamom-buns.png")]);
    await field.dispatchEvent("dragenter", { dataTransfer });
    await field.dispatchEvent("dragover", { dataTransfer });
    await expect(page.locator(".cms-badge:not(.cms-badge--warning)")).toHaveText("Drop to upload to Hero image");
    await expect(field).toHaveClass(/\bcms-field--drop\b/);
    await field.dispatchEvent("drop", { dataTransfer });
    await expect(field).not.toHaveClass(/\bcms-field--drop\b/);
    const popover = popoverOf(page);
    await expect(popover.locator(".cms-media__name")).toHaveText("cardamom-buns.png");
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", "/media/m3", { timeout: 15_000 });
    await button(popover, "Done").click();
    await expect(field).toHaveAttribute("data-cms-state", "saved");
    expect(((await storedGallery(demo))["hero"] as { id: string }).id).toBe("m3");
  });

  test("a file dropped off target is refused and swallowed: nothing uploads, the page stays", async ({ page }) => {
    const uploads = countUploads(page);
    await openMedia(page);
    const url = page.url();
    expect(await dropIn(page, "#about-body", [dropPng()])).toEqual({
      entered: true,
      over: true,
      effect: "none",
      dropped: true,
    });
    expect(await dropIn(page, ".gallery", [dropPng()])).toMatchObject({ dropped: true, effect: "none" });
    expect(page.url()).toBe(url);
    await expect(popoverOf(page)).toHaveCount(0);
    expect(uploads()).toBe(0);
  });

  test("a drop on the locked field says Not editable and uploads nothing", async ({ page }) => {
    const uploads = countUploads(page);
    await openMedia(page);
    await dropIn(page, "#site-logo", [dropPng()]);
    await expect(page.locator(".cms-toast")).toContainText("Not editable");
    await expect(popoverOf(page)).toHaveCount(0);
    expect(uploads()).toBe(0);
  });

  test("the host's drop zone and file input keep working beside the guard", async ({ page }) => {
    const uploads = countUploads(page);
    await openMedia(page);
    const result = page.locator("#host-result");
    // The zone took its drop first: the guard saw a handled event and left it.
    expect(await dropIn(page, "#host-drop", [dropPng("menu.png")])).toMatchObject({ dropped: true });
    await expect(result).toHaveText("zone: menu.png");
    // The guard leaves a file input's drag alone, so its native drop stays (a synthetic drop can't fill an input).
    expect(await dropIn(page, "#host-file", [dropPng()])).toMatchObject({ over: false, dropped: false });
    await page.locator("#host-file").setInputFiles(png("price-list.png"));
    await expect(result).toHaveText("input: price-list.png");
    await expect(popoverOf(page)).toHaveCount(0);
    expect(uploads()).toBe(0);
  });

  test("a host draggable with no drag data drags as at rest: the guard writes nothing into its empty store", async ({
    page,
  }) => {
    // What a drag of #host-draggable (draggable, no setData) carries and whether it moves, read in the page.
    const dragOf = async () => {
      await page.evaluate(() => {
        const seen = { started: [] as string[], over: 0, overTypes: [] as string[] };
        (window as unknown as { dragSeen: typeof seen }).dragSeen = seen;
        document.addEventListener("dragstart", (event) => {
          seen.started = [...(event.dataTransfer?.types ?? [])];
        });
        window.addEventListener(
          "dragover",
          (event) => {
            seen.over += 1;
            seen.overTypes = [...(event.dataTransfer?.types ?? [])];
          },
          true,
        );
      });
      await page.locator("#host-draggable").dragTo(page.locator("#about-body"));
      await page.waitForTimeout(200);
      const seen = await page.evaluate(
        () => (window as unknown as { dragSeen: { started: string[]; over: number; overTypes: string[] } }).dragSeen,
      );
      return { started: seen.started, moved: seen.over > 0, overTypes: seen.overTypes };
    };
    await page.goto("/?media=1");
    const atRest = await dragOf();
    await openMedia(page);
    const editing = await dragOf();
    expect(editing.started).toEqual([]);
    expect(editing.overTypes).not.toContain("application/x-yl-editor-drag");
    // Editing must not start a drag that rest would not (Playwright's Firefox drags this one at rest too).
    expect(editing.moved).toBe(atRest.moved);
  });

  test("a page image dragged onto a field does nothing, nor does a field's own image (Firefox gives it as Files)", async ({
    page,
  }) => {
    const uploads = countUploads(page);
    await openMedia(page);
    const url = page.url();
    await page.locator("#host-thumb").dragTo(hero(page));
    await page.locator("#gallery-card").dragTo(hero(page));
    // Give a late drop or navigation the time to show.
    await page.waitForTimeout(300);
    expect(page.url()).toBe(url);
    await expect(hero(page)).not.toHaveClass(/\bcms-field--drop\b/);
    await expect(popoverOf(page)).toHaveCount(0);
    expect(uploads()).toBe(0);
  });

  test("a URL-only drag over a media field is swallowed with a toast", async ({ page }) => {
    const uploads = countUploads(page);
    await openMedia(page);
    const url = page.url();
    const link = "https://example.com/loaf.jpg";
    expect(await dropIn(page, "#gallery-hero", [], { "text/uri-list": link, "text/plain": link })).toMatchObject({
      over: true,
      dropped: true,
    });
    await expect(page.locator(".cms-toast")).toContainText(
      "Drop a file from your computer. Links to images can’t be uploaded.",
    );
    expect(page.url()).toBe(url);
    expect(uploads()).toBe(0);
  });

  test("several files dropped: the first uploads, and it says only one was used", async ({ page }) => {
    const uploads = countUploads(page);
    await openMedia(page);
    await dropIn(page, "#gallery-hero", [dropPng("first.png"), dropPng("second.png")]);
    await expect(page.locator(".cms-toast")).toContainText("Only the first file was used: this field takes one.");
    await expect(popoverOf(page).locator(".cms-media__name")).toHaveText("first.png");
    await expect(popoverOf(page).locator(".cms-media__preview img")).toHaveAttribute("src", "/media/m3", {
      timeout: 15_000,
    });
    expect(uploads()).toBe(1);
  });

  // A folder drop can't be built in the page (no DataTransfer API makes a directory entry): media-drop.test.ts covers
  // it, and the popover's mediaUnreadable line is the same as a file that fails its read probe.

  test("an image pasted on the focused field opens it and uploads it (a real Ctrl/⌘ V)", async ({
    page,
    browserName,
  }) => {
    const uploads = countUploads(page);
    await openMedia(page);
    await clipboardImage(page, browserName);
    await hero(page).focus();
    await page.keyboard.press("ControlOrMeta+V");
    const popover = popoverOf(page);
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", "/media/m3", { timeout: 15_000 });
    expect(uploads()).toBe(1);
  });

  test("an image pasted with Choose file focused uploads (a real Ctrl/⌘ V; Firefox fires it on the body)", async ({
    page,
    demo,
    browserName,
  }) => {
    await demo.seed({ key: "pages/gallery", draft: { title: "Gallery", hero: null } });
    const uploads = countUploads(page);
    await openMedia(page);
    await hero(page).click();
    const popover = popoverOf(page);
    const chooseFile = button(popover, "Choose file");
    await expect(chooseFile).toBeFocused();
    await clipboardImage(page, browserName);
    await chooseFile.focus();
    await page.keyboard.press("ControlOrMeta+V");
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", "/media/m3", { timeout: 15_000 });
    expect(uploads()).toBe(1);
  });

  test("a clipboard with text and an image, pasted into Alt text, pastes the text and uploads nothing", async ({
    page,
    browserName,
  }) => {
    const uploads = countUploads(page);
    await openMedia(page);
    await hero(page).click();
    const alt = popoverOf(page).getByLabel("Alt text");
    await expect(alt).toBeFocused();
    await clipboardImage(page, browserName, "Buns on a rack");
    await alt.fill("");
    await page.keyboard.press("ControlOrMeta+V");
    await expect(alt).toHaveValue("Buns on a rack");
    await expect(popoverOf(page).locator(".cms-media__file")).toBeHidden();
    expect(uploads()).toBe(0);
  });

  test("leaving mid-upload: the veil shows the progress over the field and follows it on scroll", async ({ page }) => {
    await holdUpload(page);
    await openMedia(page, LARGE_HERO);
    await hero(page).click();
    const popover = popoverOf(page);
    await choose(page, () => button(popover, "Replace").click(), { path: largePng("big.png") });
    await expect(rowMeta(popover)).toHaveText(/^32 MB · \d+%$/);
    await page.mouse.click(4, 4);
    await expect(popover).toBeHidden();
    const veil = page.locator(".cms-media-veil");
    await expect(veil).toBeVisible();
    await expect(veil).toHaveAttribute("aria-hidden", "true");
    await expect(veil).toHaveText(/^big\.png · \d+%$/);
    await expect(veil.locator("progress")).toHaveAttribute("value", /^\d+$/);
    const image = hero(page).locator("img");
    const same = async () => {
      const [a, b] = await Promise.all([veil.boundingBox(), image.boundingBox()]);
      expect(Math.round(a?.y ?? -1)).toBe(Math.round(b?.y ?? -2));
      expect(Math.round(a?.x ?? -1)).toBe(Math.round(b?.x ?? -2));
      expect(Math.round(a?.width ?? -1)).toBe(Math.round(b?.width ?? -2));
    };
    await expect(same).toPass();
    const before = (await veil.boundingBox())?.y ?? 0;
    await page.evaluate(() => window.scrollBy(0, window.scrollY > 100 ? -100 : 100));
    await expect.poll(async () => Math.round((await veil.boundingBox())?.y ?? before)).not.toBe(Math.round(before));
    await expect(same).toPass();
    // Opening the field again shows the popover in the same state, and the veil goes while it is open.
    await hero(page).click();
    await expect(rowMeta(popover)).toHaveText(/^32 MB · \d+%$/);
    await expect(veil).toHaveCount(0);
    await releaseUpload(page);
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", "/media/m3", { timeout: 30_000 });
  });

  test("a busy store that cancels its body mid-upload: the editor sees the busy line, then the upload goes through", async ({
    page,
    guard,
  }) => {
    // The 503 shows in the console as a failed request.
    guard.allowFailedRequests();
    // The store refuses at once, cancelling a body the browser is still sending (the throttle keeps it sending). Small
    // enough that the drain, through the same throttle, ends well inside its 10 s deadline even in 16 KB chunks
    // (2 MB / 16 KB × 10 ms ≈ 1.3 s).
    await setMedia(page, { busy: 1, retryAfterMs: 1000, throttleMs: 10 });
    await openMedia(page);
    await hero(page).click();
    const popover = popoverOf(page);
    await choose(page, () => button(popover, "Replace").click(), png("big.png", 2_000_000));
    await expect(popover).toContainText("The server is busy. Trying again in", { timeout: 30_000 });
    await expect(popover).not.toContainText("couldn’t reach the server");
    await setMedia(page, { throttleMs: 0 });
    await expect(popover.locator(".cms-media__preview img")).toHaveAttribute("src", "/media/m3", { timeout: 30_000 });
  });

  test("an early 413 reaches the browser: the handler drains the body first", async ({ page, guard }) => {
    // The 413 shows in the console as a failed request.
    guard.allowFailedRequests();
    test.slow();
    await openMedia(page);
    await page.locator("#gallery-card").click();
    const popover = popoverOf(page);
    // Over the demo's 40 MB server limit; the card field gives no limit of its own, so the server is asked.
    await choose(page, () => button(popover, "Replace").click(), {
      name: "huge.png",
      mimeType: "image/png",
      buffer: makePng(20, 20, buns, 45_000_000),
    });
    await expect(popover.locator(".cms-diff:visible")).toHaveText("huge.png is 45 MB. The limit here is 40 MB.", {
      timeout: 60_000,
    });
  });
});

test.describe("the media widget at 375px", () => {
  test.use({ viewport: { width: 375, height: 740 } });

  test("is a bottom sheet, filled and while uploading", async ({ page }) => {
    await setMedia(page, { process: "async", readyAfterPolls: 50 });
    await openMedia(page);
    await hero(page).click();
    const popover = popoverOf(page);
    const atBottom = async () => {
      const box = await popover.boundingBox();
      expect(box).not.toBeNull();
      expect(box?.x).toBe(0);
      expect(Math.round(box?.width ?? 0)).toBe(375);
      expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBe(740);
    };
    await expect(popover.getByLabel("Alt text")).toBeVisible();
    await atBottom();
    await choose(page, () => button(popover, "Replace").click(), "buns.png");
    await expect(rowMeta(popover)).toHaveText(/ · Processing…$/);
    await atBottom();
    for (const control of [button(popover, "Cancel upload"), popover.getByLabel("Alt text")]) {
      const box = await control.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  });
});
