// The content render into a host's <video> in a real browser (#90, docs/specs/2026-12-90-video-media-policy.md R2, R3,
// M1, M3), on the demo's `?video=1` page: a cover whose loop is `<video autoplay muted loop playsinline>` with an MP4
// and a WebM `<source>` over a still `<img>`. happy-dom can't load or play media, so the claims that need a browser are
// here: the page's video switches source after the chrome's one load(), a playing loop plays on through autoplay, a
// paused one stays paused across two renders, and Discard gives the markup back. The video store always answers a job
// (media-video.ts); its polls are sped up so a render lands in a second or two.
import type { Locator, Page } from "@playwright/test";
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
