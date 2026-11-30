// Throwaway prototype tooling for #8 (example host theme): photographs every chrome surface of the real demo, with and
// without a proposed host theme, in light and dark, and runs axe on each themed state. Not product code.
//
//   npm run build
//   DEMO_TEST_HOOKS=1 PORT=4391 node examples/demo/server.ts
//   node scripts/capture-theme.ts <theme.css> <outDir> [surfaceId ...]
//
// The theme is appended to the real chrome.css response (the demo's CSP blocks <style> tags). Chromium only.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { buns, makePng } from "../examples/demo/media-images.ts";
import { LARGE_HERO, largePng } from "../e2e/large-upload.ts";

const BASE = "http://127.0.0.1:4391";
const [themePath, outDir, ...only] = process.argv.slice(2);
if (!themePath || !outDir) throw new Error("usage: capture-theme.ts <theme.css> <outDir> [surfaceId ...]");
const THEME = readFileSync(themePath, "utf8");
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SCHEMES = ["light", "dark"] as const;
type Scheme = (typeof SCHEMES)[number];
type Variant = "default" | "theme";

interface Tools {
  setMedia(mode: Record<string, unknown>): Promise<void>;
  api(route: string, data: unknown): Promise<void>;
}

interface Surface {
  id: string;
  title: string;
  viewport?: { width: number; height: number };
  /** Builds the state on a fresh page and returns what to clip to (the union of their boxes plus 24px). */
  setup(page: Page, tools: Tools): Promise<Locator[]>;
  note?: string;
}

const bar = (page: Page) => page.locator(".cms-bar");
const barButton = (page: Page, name: string) => bar(page).getByRole("button", { name, exact: true });
const sheetEl = (page: Page) => page.locator(".cms-sheet");
const toastEl = (page: Page) => page.locator(".cms-toast");
const popoverEl = (page: Page) => page.locator(".cms-popover");

async function open(page: Page, query = ""): Promise<void> {
  await page.goto(`/?edit=1${query}`);
  await page.waitForSelector("html[data-editor-ready=true]");
  await bar(page).waitFor({ state: "visible" });
}

async function editText(page: Page, selector: string, value: string): Promise<void> {
  const field = page.locator(selector);
  await field.click({ position: { x: 4, y: 4 } });
  await field.fill(value);
  await field.press("Enter");
  await page.waitForFunction(
    (sel) => /saved|failed/.test(document.querySelector(sel)?.getAttribute("data-cms-state") ?? ""),
    selector,
  );
}

const png = () => ({ name: "buns.png", mimeType: "image/png", buffer: makePng(200, 120, buns) });

async function openHero(
  page: Page,
  file?: Parameters<import("@playwright/test").FileChooser["setFiles"]>[0],
): Promise<Locator> {
  await page.locator("#gallery-hero").click();
  const popover = page.locator(".cms-popover.cms-media");
  await popover.waitFor({ state: "visible" });
  if (file) {
    const chooser = page.waitForEvent("filechooser");
    await popover.getByRole("button", { name: /^(Replace|Choose file)$/ }).click();
    await (await chooser).setFiles(file);
  }
  return popover;
}

const fieldPopover =
  (id: string) =>
  async (page: Page): Promise<Locator[]> => {
    await open(page);
    await page.locator(id).click();
    await popoverEl(page).waitFor({ state: "visible" });
    await page.waitForTimeout(250);
    return [page.locator(id), popoverEl(page)];
  };

const SURFACES: Surface[] = [
  {
    id: "bar-rest",
    title: "Bar at rest (Edit this page)",
    async setup(page) {
      await open(page);
      await barButton(page, "Done").click();
      await page.getByRole("button", { name: "Edit this page" }).waitFor();
      await page.waitForTimeout(250);
      return [page.locator(".cms-bar, .cms-edit").first(), page.getByRole("button", { name: "Edit this page" })];
    },
  },
  {
    id: "bar-editing",
    title: "Bar while editing",
    async setup(page) {
      await open(page);
      await page.waitForTimeout(250);
      return [bar(page)];
    },
  },
  {
    id: "fields",
    title: "Plain fields while editing: highlight, hover, editing field with badge",
    async setup(page) {
      await open(page);
      await page.locator("#home-price").hover();
      await page.locator("#home-title").click();
      await page.waitForTimeout(250);
      return [page.locator(".hero"), page.locator("#home-price"), page.locator(".cms-badge:visible")];
    },
    note: "Title being edited in place with its badge; price hovered.",
  },
  {
    id: "badge-locked",
    title: "A locked field's badge and reason toast",
    async setup(page) {
      await open(page);
      await page.locator("#site-footer").click();
      await toastEl(page).waitFor({ state: "visible" });
      await page.waitForTimeout(250);
      return [page.locator("#site-footer"), page.locator(".cms-badge:visible"), toastEl(page)];
    },
  },
  { id: "popover-select", title: "Select popover", setup: fieldPopover("#home-status") },
  { id: "popover-number", title: "Number popover", setup: fieldPopover("#home-price") },
  { id: "popover-date", title: "Date popover", setup: fieldPopover("#home-date") },
  { id: "popover-tags", title: "Tags popover", setup: fieldPopover("#home-tags") },
  {
    id: "richtext-toolbar",
    title: "Rich text toolbar (with a tooltip)",
    async setup(page) {
      await open(page);
      await page.locator(".lede p").click();
      await page.keyboard.press("Alt+F10");
      await page.locator(".cms-toolbar .cms-tooltip").waitFor({ state: "visible" });
      await page.waitForTimeout(250);
      return [page.locator(".lede"), page.locator(".cms-toolbar")];
    },
  },
  {
    id: "list",
    title: "Keyed list: frame, item tools, drag handle, Add",
    async setup(page) {
      await open(page, "&lists=1");
      await page.locator("#team-list .team__member").nth(1).hover();
      await page.locator("#team-list .cms-item__grip").nth(1).hover();
      await page.waitForTimeout(250);
      return [page.locator("#team-list")];
    },
  },
  {
    id: "list-grid",
    title: "Row/grid list",
    async setup(page) {
      await open(page, "&rowlist=1");
      await page.locator("#crew-list [data-edit-item]").first().hover();
      await page.waitForTimeout(250);
      return [page.locator("#crew-list")];
    },
  },
  {
    id: "group",
    title: "Group frame",
    async setup(page) {
      await open(page, "&groups=1");
      await page.locator(".hero").waitFor();
      await page.locator("#home-price").hover();
      await page.waitForTimeout(250);
      return [page.locator(".hero"), page.locator(".facts")];
    },
  },
  {
    id: "media-popover",
    title: "Media popover (filled, alt text)",
    async setup(page) {
      await open(page, "&media=1");
      const popover = await openHero(page);
      await page.waitForTimeout(250);
      return [page.locator("#gallery-hero"), popover];
    },
  },
  {
    id: "media-uploading",
    title: "Media upload in progress",
    async setup(page, tools) {
      await tools.setMedia({ holdAfterBytes: 1_000_000 });
      await open(page, `&media=1${LARGE_HERO}`);
      const popover = await openHero(page, largePng("buns.png"));
      await popover
        .locator(".cms-media__file .cms-media__meta")
        .filter({ hasText: /^32 MB · \d+%$/ })
        .waitFor();
      await page.waitForTimeout(250);
      return [popover];
    },
    note: "Held at 1 MB of 32 MB by holdAfterBytes.",
  },
  {
    id: "media-ready",
    title: "Media ready badge",
    async setup(page, tools) {
      await tools.setMedia({ process: "async", readyAfterPolls: 2 });
      await open(page, "&media=1");
      const popover = await openHero(page, png());
      await popover
        .locator(".cms-media__file .cms-media__meta")
        .filter({ hasText: /Processing…$/ })
        .waitFor();
      await page.mouse.click(4, 4);
      const hero = page.locator("#gallery-hero");
      await page.waitForFunction(
        () => document.querySelector("#gallery-hero")?.getAttribute("data-cms-state") === "ready",
        null,
        {
          timeout: 15_000,
        },
      );
      await page.locator("#gallery-title").focus();
      await hero.focus();
      await page.waitForFunction(
        () => document.querySelector(".cms-badge")?.textContent === "Hero image · ready to save",
      );
      await page.waitForTimeout(250);
      return [hero, page.locator(".cms-badge:visible"), toastEl(page)];
    },
  },
  {
    id: "media-no-alt",
    title: '"No alt text" chip',
    async setup(page, tools) {
      await tools.api("seed", {});
      await open(page, "&media=1");
      const card = page.locator("#gallery-card");
      await card.click();
      await page.locator(".cms-popover.cms-media").getByLabel("Alt text").waitFor();
      await page.keyboard.press("Escape");
      for (let attempt = 0; attempt < 10; attempt++) {
        await card.evaluate((node) => {
          node.blur();
          node.focus({ preventScroll: true });
        });
        if (await page.locator(".cms-badge--warning").isVisible()) break;
        await page.waitForTimeout(300);
      }
      await page.locator(".cms-badge--warning").waitFor({ state: "visible" });
      await page.waitForTimeout(250);
      return [card, page.locator(".cms-badge--warning")];
    },
    note: "Seeds the card with an empty alt text.",
  },
  {
    id: "revisions",
    title: "Revisions drawer",
    async setup(page) {
      await open(page);
      await barButton(page, "Revisions").click();
      await sheetEl(page).waitFor({ state: "visible" });
      await page.waitForTimeout(300);
      return [sheetEl(page)];
    },
  },
  {
    id: "publish-diff",
    title: "The diff before Publish",
    async setup(page) {
      await open(page);
      await editText(page, "#home-title", "A new title");
      await editText(page, "#about-body", "A new body");
      await barButton(page, "Publish").click();
      await page.getByRole("dialog", { name: "Publish these documents?" }).waitFor();
      await page.waitForTimeout(300);
      return [sheetEl(page)];
    },
  },
  {
    id: "schedule",
    title: "Schedule control (Publish at)",
    async setup(page) {
      await open(page, "&scheduling=1");
      await editText(page, "#home-title", "Later title");
      await barButton(page, "Publish").click();
      const sheet = page.getByRole("dialog", { name: "Publish these documents?" });
      await sheet.getByLabel("Publish at (optional)").fill("2020-01-01T09:00");
      await page.waitForTimeout(300);
      return [sheetEl(page)];
    },
    note: "Past time typed, so the reason line and disabled Schedule show.",
  },
  {
    id: "toast-saved",
    title: "Toast: saved (Published)",
    async setup(page) {
      await open(page);
      await editText(page, "#home-title", "Fresh title");
      await barButton(page, "Publish").click();
      await sheetEl(page).waitFor({ state: "visible" });
      await sheetEl(page).locator(".cms-sheet__actions button").last().click();
      await toastEl(page).waitFor({ state: "visible" });
      await page.waitForTimeout(150);
      return [toastEl(page), bar(page)];
    },
  },
  {
    id: "toast-info",
    title: "Toast: info (Removed Ana, Undo)",
    async setup(page) {
      await open(page, "&lists=1");
      await page.locator("#team-list .team__member").first().hover();
      await page.locator("#team-list .cms-item__remove").first().click();
      await toastEl(page).waitFor({ state: "visible" });
      await page.waitForTimeout(150);
      return [toastEl(page), bar(page)];
    },
    note: "data-kind is read into the manifest note when it differs from info.",
  },
  {
    id: "toast-error",
    title: "Toast: error with Retry",
    async setup(page) {
      await page.route("**/api/content/field", (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "internal", message: "The disk is full" } }),
        }),
      );
      await open(page);
      await editText(page, "#home-title", "Will not save");
      await page.waitForFunction(() => document.querySelector(".cms-toast")?.getAttribute("data-kind") === "error");
      await page.waitForTimeout(150);
      return [toastEl(page), bar(page)];
    },
  },
  {
    id: "conflict",
    title: "Conflict toast (Keep mine / Take theirs)",
    async setup(page, tools) {
      await open(page);
      await tools.api("field", { key: "pages/about", path: "title", value: "Changed elsewhere" });
      await editText(page, "#about-title", "Mine");
      await toastEl(page).getByRole("button", { name: "Keep mine (overwrite)" }).waitFor();
      await page.waitForTimeout(150);
      return [toastEl(page), page.locator("#about-title")];
    },
  },
  {
    id: "sheet-mobile",
    title: "Bottom sheet at 390x844 (Publish diff)",
    viewport: { width: 390, height: 844 },
    async setup(page) {
      await open(page);
      await editText(page, "#home-title", "A new title");
      await barButton(page, "Publish").click();
      await page.getByRole("dialog", { name: "Publish these documents?" }).waitFor();
      await page.waitForTimeout(400);
      return [sheetEl(page), bar(page)];
    },
  },
  {
    id: "popover-mobile",
    title: "Bottom popover at 390x844 (select)",
    viewport: { width: 390, height: 844 },
    async setup(page) {
      await open(page);
      await page.locator("#home-status").click();
      await popoverEl(page).waitFor({ state: "visible" });
      await page.waitForTimeout(400);
      return [popoverEl(page), bar(page)];
    },
  },
];

async function newSession(
  browser: import("@playwright/test").Browser,
  variant: Variant,
  scheme: Scheme,
  viewport: { width: number; height: number },
): Promise<{ context: BrowserContext; page: Page; tools: Tools; tenant: string }> {
  const context = await browser.newContext({ baseURL: BASE, viewport, colorScheme: scheme });
  const tenant = `t-theme-${Math.random().toString(36).slice(2, 10)}`;
  await context.addCookies([{ name: "demo-tenant", value: tenant, url: BASE }]);
  if (variant === "theme") {
    await context.route("**/pkg/chrome/chrome.css", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: `${await response.text()}\n${THEME}` });
    });
  }
  const post = async (path: string, data: unknown) => {
    const response = await context.request.post(path, { data, headers: { "x-requested-with": "yl-editor" } });
    if (!response.ok()) throw new Error(`${path}: ${response.status()} ${await response.text()}`);
  };
  await post("/__test/reset", { empty: false });
  await post("/__test/role", { role: "editor" });
  const page = await context.newPage();
  const tools: Tools = {
    setMedia: (mode) => post("/__test/media", mode),
    async api(route, data) {
      if (route === "seed") {
        await post("/__test/seed", {
          documents: [
            {
              key: "pages/gallery",
              draftPayload: JSON.stringify({ title: "Gallery", hero: null, card: { id: "m2", alt: "" } }),
            },
          ],
        });
        return;
      }
      await post(`/api/content/${route}`, data);
    },
  };
  return { context, page, tools, tenant };
}

async function clipOf(page: Page, targets: Locator[], viewport: { width: number; height: number }) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const target of targets) {
    const count = await target.count();
    for (let index = 0; index < count; index++) {
      const box = await target.nth(index).boundingBox();
      if (!box || box.width === 0 || box.height === 0) continue;
      x0 = Math.min(x0, box.x);
      y0 = Math.min(y0, box.y);
      x1 = Math.max(x1, box.x + box.width);
      y1 = Math.max(y1, box.y + box.height);
    }
  }
  if (!Number.isFinite(x0)) throw new Error("nothing to clip to");
  const pad = 24;
  const x = Math.max(0, Math.floor(x0 - pad));
  const y = Math.max(0, Math.floor(y0 - pad));
  const width = Math.min(viewport.width, Math.ceil(x1 + pad)) - x;
  const height = Math.min(viewport.height, Math.ceil(y1 + pad)) - y;
  void page;
  return { x, y, width, height };
}

interface AxeRecord {
  id: string;
  detail: string[];
}

async function runAxe(page: Page): Promise<AxeRecord[]> {
  let builder = new AxeBuilder({ page }).setLegacyMode().withTags(WCAG_TAGS).include(".cms-root");
  if ((await page.locator(".cms-field").count()) > 0) builder = builder.include(".cms-field");
  const { violations } = await builder.analyze();
  return violations.map((violation) => ({
    id: violation.id,
    detail: violation.nodes.map((node) => {
      const data = node.any.find((check) => check.id === "color-contrast")?.data as
        { fgColor?: string; bgColor?: string; contrastRatio?: number; expectedContrastRatio?: string } | undefined;
      const colours = data
        ? ` fg ${data.fgColor} on bg ${data.bgColor}, ${data.contrastRatio}:1 (needs ${data.expectedContrastRatio})`
        : "";
      return `${node.target.join(" ")}${colours}`;
    }),
  }));
}

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch();
const manifest: unknown[] = [];
const chosen = SURFACES.filter((surface) => only.length === 0 || only.includes(surface.id));
for (const surface of chosen) {
  const viewport = surface.viewport ?? { width: 1280, height: 800 };
  const files: Record<Variant, Record<Scheme, string>> = {
    default: { light: "", dark: "" },
    theme: { light: "", dark: "" },
  };
  const axe: Record<Scheme, string[]> = { light: [], dark: [] };
  const axeDetail: Record<Scheme, string[]> = { light: [], dark: [] };
  const notes: string[] = surface.note ? [surface.note] : [];
  let failed = false;
  for (const variant of ["default", "theme"] as const) {
    for (const scheme of SCHEMES) {
      const session = await newSession(browser, variant, scheme, viewport);
      try {
        const targets = await surface.setup(session.page, session.tools);
        const name = `${surface.id}--${variant}--${scheme}.jpg`;
        const clip = await clipOf(session.page, targets, viewport);
        await session.page.screenshot({ path: join(outDir, name), type: "jpeg", quality: 82, clip });
        files[variant][scheme] = name;
        if (variant === "theme") {
          for (const record of await runAxe(session.page)) {
            axe[scheme].push(record.id);
            axeDetail[scheme].push(`${record.id}: ${record.detail.join(" | ")}`);
          }
        }
        if (surface.id === "toast-info" && variant === "default" && scheme === "light") {
          notes.push(`toast data-kind=${await toastEl(session.page).getAttribute("data-kind")}`);
        }
        console.log(`ok   ${name}`);
      } catch (error) {
        failed = true;
        const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
        notes.push(`FAILED ${variant}/${scheme}: ${message}`);
        console.log(`FAIL ${surface.id}--${variant}--${scheme}: ${message}`);
      } finally {
        await session.context.request
          .post("/__test/drop", { headers: { "x-requested-with": "yl-editor" } })
          .catch(() => undefined);
        await session.context.close();
      }
    }
  }
  manifest.push({ id: surface.id, title: surface.title, files, axe, axeDetail, note: notes.join(" "), failed });
}
writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
await browser.close();
