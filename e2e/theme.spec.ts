// The example host theme (examples/themes/editorial.css, `&theme=editorial`) on every chrome surface, light and dark.
// For each state it first asserts the theme is what is drawn, so a green axe run can't mean "the theme never loaded":
//
// - every `.cms-root, .cms-field` has the theme's `--cms-accent`;
// - every chrome element (a `cms-` class) has square corners and no colour of the default accent;
// - every element inside `.cms-root` that shows text draws in the theme's font stack (a checkbox or a file input shows
//   none, and the browser's own font stays on it), but a diff's `code`, which draws in the mono token
//   (its declared stack is asserted: a Linux CI box has no Georgia, so nothing here reads what was painted).
//
// Then axe runs as in a11y.spec.ts, on `.cms-root` and `.cms-field`: the states of that spec, plus the surfaces it lacks
// (the lists, groups, toasts and the revisions drawer, a list with nothing in it and one at its limit, a group nothing in
// is editable, the media drop zone with a file over it, and a locked group member hovered) and the 390px bottom sheets.
import {
  axeChrome,
  barButton,
  editText,
  FIREFOX_AXE_SEGFAULT,
  openHero,
  openMedia,
  SCHEMES,
  STATES,
  type ChromeState,
} from "./chrome-states.ts";
import { expect, test } from "./fixtures.ts";
import type { Page } from "@playwright/test";

const THEME = "editorial" as const;

const EXPECTED = {
  light: { accent: "#a3360f", defaultAccent: "rgb(37, 87, 214)" },
  dark: { accent: "#f08a5d", defaultAccent: "rgb(107, 155, 255)" },
} as const;
const FONT = 'Georgia, "Times New Roman", serif';
const FONT_MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

/** What the page draws against the theme, one line per thing that isn't it. Empty when the theme is applied. */
async function themeProblems(page: Page, scheme: "light" | "dark"): Promise<string[]> {
  const { accent, defaultAccent } = EXPECTED[scheme];
  return page.evaluate(
    ({ accent, defaultAccent, font, mono }) => {
      const problems: string[] = [];
      const name = (node: Element): string => `${node.tagName.toLowerCase()}.${[...node.classList].join(".")}`;
      const stack = (value: string): string => value.replace(/["'\s]/g, "").toLowerCase();

      const tokened = [...document.querySelectorAll(".cms-root, .cms-field")];
      if (tokened.length === 0) problems.push("no .cms-root or .cms-field on the page");
      for (const node of tokened) {
        const value = getComputedStyle(node).getPropertyValue("--cms-accent").trim().toLowerCase();
        if (value !== accent) problems.push(`${name(node)}: --cms-accent is "${value}", not ${accent}`);
      }

      const chrome = [...document.querySelectorAll("[class]")].filter((node) =>
        [...node.classList].some((token) => token.startsWith("cms-")),
      );
      const corners = [
        "borderTopLeftRadius",
        "borderTopRightRadius",
        "borderBottomRightRadius",
        "borderBottomLeftRadius",
      ] as const;
      const colours = [
        "color",
        "backgroundColor",
        "borderTopColor",
        "borderRightColor",
        "borderBottomColor",
        "borderLeftColor",
        "outlineColor",
        "accentColor",
      ] as const;
      for (const node of chrome) {
        const style = getComputedStyle(node);
        for (const corner of corners) {
          // WebKit's theme forces its own radius on a native select (appearance: menulist) over any author rule.
          // Native controls are a known limit of #8, so the select's corners are not the theme's to set.
          if (node.tagName === "SELECT") continue;
          if (style[corner] !== "0px") problems.push(`${name(node)}: ${corner} is ${style[corner]}, not 0px`);
        }
        for (const property of colours) {
          if (style[property] === defaultAccent) problems.push(`${name(node)}: ${property} is the default accent`);
        }
      }

      const skip = new Set(["PROGRESS", "SVG", "PATH", "IMG", "OPTION", "OPTGROUP", "PICTURE", "SOURCE"]);
      for (const node of document.querySelectorAll(".cms-root, .cms-root *")) {
        if (
          skip.has(node.tagName.toUpperCase()) ||
          node.matches("input[type=checkbox], input[type=radio], input[type=file]")
        )
          continue;
        const expected = node.matches(".cms-diff code") ? mono : font;
        const got = getComputedStyle(node).fontFamily;
        if (stack(got) !== stack(expected)) problems.push(`${name(node)}: font-family is ${got}, not ${expected}`);
      }
      return problems;
    },
    { accent, defaultAccent, font: FONT, mono: FONT_MONO },
  );
}

/** Light and dark: the theme is applied, then axe finds nothing on the chrome. */
async function expectThemedAndAccessible(page: Page, browserName: string, state: ChromeState): Promise<void> {
  const found: string[] = [];
  for (const colorScheme of SCHEMES) {
    await page.emulateMedia({ colorScheme });
    const problems = await themeProblems(page, colorScheme);
    expect(problems.slice(0, 20), `[${colorScheme}] the theme is applied`).toEqual([]);
    const run = state.axe?.(browserName) ?? ((target: Page) => axeChrome(target));
    found.push(...(await run(page)).map((line) => `[${colorScheme}] ${line}`));
  }
  await page.emulateMedia({ colorScheme: null });
  expect(found).toEqual([]);
}

const member = (name: string, role: string) => ({ _key: name.toLowerCase(), name, role });

const MORE_STATES: ChromeState[] = [
  {
    name: "keyed list with an item hovered, its tools and drag handle",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ lists: true, theme });
      await page.locator("#team-list .team__member").nth(1).hover();
      await page.locator("#team-list .cms-item__grip").nth(1).hover();
      await expect(page.locator("#team-list .cms-list__frame")).toBeVisible();
    },
  },
  {
    name: "row list that wraps into a grid",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ rowlist: true, theme });
      await page.locator("#crew-list [data-edit-item]").first().hover();
      await expect(page.locator("#crew-list .cms-list__frame")).toBeVisible();
    },
  },
  {
    name: "empty keyed list",
    async setup({ page, demo, theme }) {
      await demo.seed({ key: "pages/team", draft: { title: "Team", team: [] } });
      await demo.openEditor({ lists: true, theme });
      await expect(page.locator("#team-list .team__member")).toHaveCount(0);
      await expect(page.locator("#team-list .cms-list__empty")).toBeVisible();
    },
  },
  {
    name: "keyed list at its maximum, Add refused with its reason",
    async setup({ page, demo, theme }) {
      await demo.seed({
        key: "pages/team",
        draft: {
          title: "Team",
          team: [member("Ana", "Baker"), member("Ben", "Front"), member("Cleo", "Pastry"), member("Dee", "Vans")],
        },
      });
      await demo.openEditor({ lists: true, theme });
      await expect(page.locator("#team-list .team__member")).toHaveCount(4);
      await expect(page.locator("#team-list .cms-list__add-button")).toHaveAttribute("aria-disabled", "true");
      await expect(page.locator("#team-list .cms-list__reason")).toBeVisible();
    },
  },
  {
    name: "field groups, one frame each",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ groups: true, theme });
      await page.locator("#home-price").hover();
      await expect(page.locator(".hero > .cms-group__frame")).toHaveCount(1);
    },
  },
  {
    name: "a group nothing in is editable, and a locked member hovered",
    async setup({ page, demo, theme }) {
      // The server says pages/home can't be edited, so every member of both groups is locked, the page's text still drawn.
      await page.route(
        (url) => url.pathname === "/api/content/documents",
        async (route) => {
          const response = await route.fetch();
          const body = (await response.json()) as { documents: Record<string, { access: unknown }> };
          const home = body.documents["pages/home"];
          if (home) home.access = { edit: false, publish: false };
          await route.fulfill({ response, json: body });
        },
      );
      await demo.openEditor({ groups: true, theme });
      await expect(page.locator(".hero")).toHaveClass(/\bcms-group--locked\b/);
      const locked = page.locator("#home-title");
      await expect(locked).toHaveClass(/\bcms-field--locked\b/);
      await locked.hover();
      // The dashed outline is the one the chrome keeps for a hovered locked member (it has no token of its own).
      await expect(locked).toHaveCSS("outline-style", "dashed");
    },
  },
  {
    name: "media drop zone with a file dragged over it",
    async setup({ page, demo, theme }) {
      await demo.seed({ key: "pages/gallery", draft: { title: "Gallery", hero: null } });
      await openMedia(page, "", theme);
      const popover = await openHero(page);
      const zone = popover.locator(".cms-media__drop");
      await expect(zone).toBeVisible();
      const dataTransfer = await page.evaluateHandle(() => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([new Uint8Array([1, 2, 3])], "buns.png", { type: "image/png" }));
        return transfer;
      });
      await zone.dispatchEvent("dragenter", { dataTransfer });
      await zone.dispatchEvent("dragover", { dataTransfer });
      await expect(zone).toHaveAttribute("data-over", "");
      // The drop zone's dash is the border token's colour, not a token of its own.
      await expect(zone).toHaveCSS("border-top-style", "dashed");
    },
  },
  {
    name: "toast after Publish",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ theme });
      await editText(page, page.locator("#home-title"), "Fresh title");
      await barButton(page, "Publish").click();
      const sheet = page.getByRole("dialog", { name: "Publish these documents?" });
      await sheet.locator(".cms-sheet__actions button").last().click();
      await expect(page.locator(".cms-toast")).toBeVisible();
    },
  },
  {
    name: "toast after removing a list item, with Undo",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ lists: true, theme });
      await page.locator("#team-list .team__member").first().hover();
      await page.locator("#team-list .cms-item__remove").first().click();
      await expect(page.locator(".cms-toast")).toBeVisible();
    },
  },
  {
    name: "Revisions drawer",
    async setup({ page, demo, theme }) {
      await demo.openEditor({ theme });
      await barButton(page, "Revisions").click();
      await expect(page.getByRole("dialog", { name: "Revisions" })).toBeVisible();
    },
  },
];

function sweep(states: readonly ChromeState[], suffix = ""): void {
  for (const state of states) {
    test(`themed, light and dark, no violations${suffix}: ${state.name}`, async ({
      page,
      demo,
      guard,
      browserName,
    }) => {
      // Yassine, 2026-11-30 (#61): the whole themed sweep is fixme on Firefox. Its extra axe runs kept landing the
      // Firefox axe "Page crashed" segfault on random states in CI. Chromium and WebKit carry the theme check; #59
      // lifts this with the other Firefox fixmes.
      test.fixme(browserName === "firefox", FIREFOX_AXE_SEGFAULT);
      await state.setup({ page, demo, guard, theme: THEME });
      await expectThemedAndAccessible(page, browserName, state);
    });
  }
}

test.describe("the example theme, desktop", () => {
  sweep([...STATES, ...MORE_STATES]);
});

test.describe("the example theme, 390px wide", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  sweep(
    [
      {
        name: "bottom sheet with the Publish diff",
        async setup({ page, demo, theme }) {
          await demo.openEditor({ theme });
          await editText(page, page.locator("#home-title"), "A new title");
          await barButton(page, "Publish").click();
          await expect(page.getByRole("dialog", { name: "Publish these documents?" })).toBeVisible();
        },
      },
      {
        name: "bottom popover (select)",
        async setup({ page, demo, theme }) {
          await demo.openEditor({ theme });
          await page.locator("#home-status").click();
          await expect(page.locator(".cms-popover")).toBeVisible();
        },
      },
    ],
    " at 390px",
  );
});
