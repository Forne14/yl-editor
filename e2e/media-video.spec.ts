// The content render into a host's <video> in a real browser (#90, docs/specs/2026-12-90-video-media-policy.md R2, R3,
// M1, M3), on the demo's `?video=1` page: a cover whose loop is `<video autoplay muted loop playsinline>` with an MP4
// and a WebM `<source>` over a still `<img>`. happy-dom can't load or play media, so the claims that need a browser are
// here: the page's video switches source after the chrome's one load(), a playing loop plays on through autoplay, a
// paused one stays paused across two renders, and Discard gives the markup back. The video store always answers a job
// (media-video.ts); its polls are sped up so a render lands in a second or two.
import type { Locator, Page } from "@playwright/test";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, waitForEditor } from "./fixtures.ts";

const fixture = (name: string) => fileURLToPath(new URL(`../examples/demo/public/video/${name}`, import.meta.url));

async function openCover(page: Page): Promise<void> {
  const response = await page.request.post("/__test/media", { data: { retryAfterMs: 100, readyAfterPolls: 1 } });
  expect(response.ok()).toBe(true);
  await page.goto("/?edit=1&video=1");
  await waitForEditor(page);
}

const loop = (page: Page) => page.locator("#cover-loop");
const popoverOf = (page: Page) => page.locator(".cms-popover.cms-media");
const button = (scope: Locator, name: string) => scope.getByRole("button", { name, exact: true });
// On macOS's default keyboard setting, WebKit's plain Tab skips buttons; Option+Tab reaches them, as a Safari keyboard
// user presses it (keyboard.spec.ts pins this down). The control is a button, so WebKit needs the Option variant.
const tabKey = (browserName: string): string => (browserName === "webkit" ? "Alt+Tab" : "Tab");
const shiftTab = (browserName: string): string => (browserName === "webkit" ? "Alt+Shift+Tab" : "Shift+Tab");

/** Whether the video is playing: not paused, and its clock moves. */
async function isPlaying(video: Locator): Promise<boolean> {
  const before = await video.evaluate((node: HTMLVideoElement) => node.currentTime);
  await video.page().waitForTimeout(250);
  return video.evaluate((node: HTMLVideoElement, then) => !node.paused && node.currentTime !== then, before);
}

const currentSrc = (video: Locator) => video.evaluate((node: HTMLVideoElement) => node.currentSrc);

/** The parts of the loop's markup the chrome may write: poster, src and the sources. */
const markup = (video: Locator) =>
  video.evaluate((node: HTMLVideoElement) => ({
    poster: node.getAttribute("poster"),
    src: node.getAttribute("src"),
    sources: node.innerHTML,
  }));

/** Opens the loop's popover, replaces its video with `name`, waits for the job and presses Done. */
async function replaceLoop(page: Page, name: string): Promise<void> {
  // The pointer on the loop is a hover over the page's video only; the preview's playback is the widget's (Brief B).
  await loop(page).click();
  const popover = popoverOf(page);
  const chooser = page.waitForEvent("filechooser");
  await button(popover, "Replace").click();
  await (await chooser).setFiles(fixture(name));
  const done = button(popover, "Done");
  await expect(done).not.toHaveAttribute("aria-disabled", "true", { timeout: 20_000 });
  await done.click();
  await expect(popover).toBeHidden();
  // Park the pointer off the cover, so nothing hovers it while the spec reads its playback.
  await page.mouse.move(0, 0);
}

test.describe("the content render into a <video>", () => {
  test("R2: after replace and Done the page's video switches source and keeps playing", async ({ page }) => {
    await openCover(page);
    const video = loop(page);
    await expect.poll(() => isPlaying(video)).toBe(true);
    expect(await currentSrc(video)).toMatch(/\/video\/loop\.(mp4|webm)$/);
    await replaceLoop(page, "other.mp4");
    await expect.poll(() => currentSrc(video)).toMatch(/\/media\/v\d+$/);
    await expect(video).toHaveAttribute("poster", "/video/poster.webp");
    await expect.poll(() => isPlaying(video)).toBe(true);
  });

  test("M1: a paused loop stays paused across two renders back to back", async ({ page }) => {
    await openCover(page);
    const video = loop(page);
    await expect.poll(() => isPlaying(video)).toBe(true);
    await video.evaluate((node: HTMLVideoElement) => node.pause());
    await replaceLoop(page, "other.mp4");
    await expect.poll(() => currentSrc(video)).toMatch(/\/media\/v1$/);
    await replaceLoop(page, "loop.webm");
    await expect.poll(() => currentSrc(video)).toMatch(/\/media\/v2$/);
    // Long enough for the host's autoplay to have started it, had the chrome not paused it after load().
    await page.waitForTimeout(500);
    expect(await video.evaluate((node: HTMLVideoElement) => node.paused)).toBe(true);
  });

  test("R3: Discard gives the loop's markup back, and the page plays the host's video again", async ({ page }) => {
    await openCover(page);
    const video = loop(page);
    await expect.poll(() => isPlaying(video)).toBe(true);
    const before = await markup(video);
    await replaceLoop(page, "other.mp4");
    await expect.poll(() => currentSrc(video)).toMatch(/\/media\/v\d+$/);
    expect(await markup(video)).not.toEqual(before);

    await page.locator(".cms-bar").getByRole("button", { name: "Discard", exact: true }).click();
    const sheet = page.locator(".cms-sheet");
    await expect(sheet).toContainText("Discard drafts for these documents?");
    await sheet.locator(".cms-sheet__actions").getByRole("button", { name: "Discard", exact: true }).click();
    await expect(sheet).toBeHidden();
    await expect.poll(() => markup(video)).toEqual(before);
    await expect.poll(() => currentSrc(video)).toMatch(/\/video\/loop\.(mp4|webm)$/);
    await expect.poll(() => isPlaying(video)).toBe(true);
  });
});

// ---------- The widget's preview (Brief B: option A as ruled, R6, M16-M24, M21, M35) ----------
// The popover's preview of the loop: a muted `<video>` the chrome plays under the pointer or keyboard focus, with one
// play/pause control in its corner. Its rules are proven in media-video-core.test.ts; these are the browser facts.

const previewOf = (page: Page) => popoverOf(page).locator(".cms-media__preview");
const previewVideo = (page: Page) => previewOf(page).locator("video");

/** Opens the loop's popover on its current video, then parks the pointer off the preview. */
async function openLoop(page: Page): Promise<void> {
  await loop(page).click();
  await expect(previewVideo(page)).toBeAttached();
  await page.mouse.move(0, 0);
}

/** Paused at the start: what a stop leaves (M23). */
const stoppedAtStart = (video: Locator) =>
  video.evaluate((node: HTMLVideoElement) => node.paused && node.currentTime === 0);

/** A playable video of exactly `bytes`, built at run time from a fixture this engine plays (never committed). */
async function largeVideo(page: Page, bytes: number): Promise<string> {
  const webm = await page.evaluate(() => document.createElement("video").canPlayType("video/webm") !== "");
  const name = webm ? "loop.webm" : "loop.mp4";
  const directory = join(tmpdir(), "yl-editor-e2e-large");
  const path = join(directory, `large-${bytes}-${name}`);
  try {
    if (statSync(path).size === bytes) return path;
  } catch {
    // Not written yet.
  }
  const clip = readFileSync(fixture(name));
  const pad = bytes - clip.length;
  // MP4: a trailing `free` box. WebM: a trailing EBML Void element with an 8-byte size. Players skip both.
  const header = Buffer.alloc(webm ? 9 : 8);
  if (webm) {
    header[0] = 0xec;
    header[1] = 0x01;
    header.writeUIntBE(pad - 9, 3, 6);
  } else {
    header.writeUInt32BE(pad, 0);
    header.write("free", 4, "ascii");
  }
  mkdirSync(directory, { recursive: true });
  const partial = `${path}.${process.pid}.part`;
  writeFileSync(partial, Buffer.concat([clip, header, Buffer.alloc(pad - header.length)]));
  renameSync(partial, path);
  return path;
}

/** Starts replacing the loop with `path` and returns the row thumbnail of the local file. */
async function pickLocal(page: Page, path: string): Promise<Locator> {
  // Kept processing, so the running view (and its thumbnail) stays up.
  const response = await page.request.post("/__test/media", { data: { retryAfterMs: 1000, readyAfterPolls: 1000 } });
  expect(response.ok()).toBe(true);
  const popover = popoverOf(page);
  const chooser = page.waitForEvent("filechooser");
  await button(popover, "Replace").click();
  await (await chooser).setFiles(path);
  return popover.locator(".cms-media__thumb[data-video]");
}

test.describe("the widget's video preview", () => {
  test("hover mode: the pointer over the preview plays it; leaving stops it at the start", async ({ page }) => {
    await openCover(page);
    await openLoop(page);
    const video = previewVideo(page);
    expect(await stoppedAtStart(video)).toBe(true);
    await previewOf(page).hover();
    await expect.poll(() => isPlaying(video)).toBe(true);
    await page.mouse.move(0, 0);
    await expect.poll(() => stoppedAtStart(video)).toBe(true);
  });

  test("keyboard focus on the control plays; Space pauses and plays again; blur stops", async ({
    page,
    browserName,
  }) => {
    await openCover(page);
    await openLoop(page);
    const popover = popoverOf(page);
    const video = previewVideo(page);
    await expect(button(popover, "Replace")).toBeFocused();
    // The control comes before Replace in the tab order.
    await page.keyboard.press(shiftTab(browserName));
    await expect(button(popover, "Pause loop")).toBeFocused();
    await expect.poll(() => isPlaying(video)).toBe(true);
    await page.keyboard.press("Space");
    await expect(button(popover, "Play loop")).toBeFocused();
    await expect.poll(() => isPlaying(video)).toBe(false);
    await page.keyboard.press("Space");
    await expect.poll(() => isPlaying(video)).toBe(true);
    await page.keyboard.press(tabKey(browserName));
    await expect.poll(() => stoppedAtStart(video)).toBe(true);
  });

  test("Q-A: while it plays the pause control is visible and the chip is gone", async ({ page }) => {
    await openCover(page);
    await openLoop(page);
    const preview = previewOf(page);
    await expect(preview.getByText("Hover to play", { exact: true })).toBeVisible();
    await preview.hover();
    await expect(button(preview, "Pause loop")).toBeVisible();
    await expect(preview.getByText("Hover to play", { exact: true })).toBeHidden();
  });

  test("reduced motion: the control only, nothing plays on hover or focus, a press plays", async ({
    page,
    browserName,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openCover(page);
    await openLoop(page);
    const preview = previewOf(page);
    const video = previewVideo(page);
    await expect(button(preview, "Play loop")).toBeVisible();
    await expect(preview.getByText("Hover to play", { exact: true })).toBeHidden();
    await expect(preview.getByText("Tap to play", { exact: true })).toBeHidden();
    await preview.hover();
    await page.keyboard.press(shiftTab(browserName));
    await expect(button(preview, "Play loop")).toBeFocused();
    await page.mouse.move(0, 0);
    expect(await isPlaying(video)).toBe(false);
    await page.keyboard.press("Space");
    await expect.poll(() => isPlaying(video)).toBe(true);
  });

  test("M16: the preview is muted, so its play() resolves", async ({ page }) => {
    await openCover(page);
    await openLoop(page);
    const video = previewVideo(page);
    expect(await video.evaluate((node: HTMLVideoElement) => node.muted)).toBe(true);
    expect(
      await video.evaluate((node: HTMLVideoElement) =>
        node.play().then(
          () => "resolved",
          (error: Error) => error.name,
        ),
      ),
    ).toBe("resolved");
  });

  test("R8: a preview with no poster shows its first frame at rest, never played", async ({ page }) => {
    await openCover(page);
    // The chrome reads the poster when the popover opens: without one, the preview's first frame is all it shows.
    await loop(page).evaluate((node: HTMLVideoElement) => node.removeAttribute("poster"));
    await openLoop(page);
    const video = previewVideo(page);
    await expect(previewOf(page).locator("[data-cms-poster]")).toHaveCount(0);
    // HAVE_CURRENT_DATA: a frame is decoded. WebKit stops at HAVE_METADATA under preload="metadata" unless asked.
    await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThanOrEqual(2);
    expect(await stoppedAtStart(video)).toBe(true);
  });

  test("R6: a 40 MB local video gets its row preview", async ({ page }) => {
    await openCover(page);
    await openLoop(page);
    const thumb = await pickLocal(page, await largeVideo(page, 40_000_000));
    await expect(thumb.locator("video")).toBeAttached();
    await expect(thumb).toHaveAttribute("data-loaded", "", { timeout: 20_000 });
  });

  test("M21: under the demo's CSP (media-src blob:) the local preview loads, with no violation", async ({ page }) => {
    await openCover(page);
    await openLoop(page);
    const webm = await page.evaluate(() => document.createElement("video").canPlayType("video/webm") !== "");
    const thumb = await pickLocal(page, fixture(webm ? "loop.webm" : "loop.mp4"));
    await expect(thumb).toHaveAttribute("data-loaded", "", { timeout: 10_000 });
    expect(await thumb.locator("video").getAttribute("src")).toMatch(/^blob:/);
  });
});
