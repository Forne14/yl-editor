import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

// examples/themes/editorial.css is the example host theme shown in docs/chrome.md → Theming. This checks its shape
// (tokens only, two selectors) and that every text pair the chrome draws is readable in it, in both schemes.

const strip = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "");
const chromeCss = strip(readFileSync(new URL("./chrome.css", import.meta.url), "utf8"));
const themeCss = strip(readFileSync(new URL("../../examples/themes/editorial.css", import.meta.url), "utf8"));

type Tokens = Map<string, string>;

function declarations(body: string): Tokens {
  const tokens: Tokens = new Map();
  for (const match of body.matchAll(/([\w-]+)\s*:\s*([^;]+);?/g)) tokens.set(match[1] ?? "", (match[2] ?? "").trim());
  return tokens;
}

interface Block {
  selector: string;
  /** The at-rule prelude the block sits in, or "" at the top level. */
  media: string;
  body: string;
}

/** Top-level rules and the rules inside an at-rule, which is as deep as these two files go. */
function blocks(source: string): Block[] {
  const found: Block[] = [];
  const walk = (text: string, media: string): void => {
    let rest = text;
    for (;;) {
      const open = rest.indexOf("{");
      if (open < 0) return;
      const prelude = rest.slice(0, open).replace(/\s+/g, " ").trim();
      let depth = 1;
      let at = open + 1;
      while (depth > 0 && at < rest.length) {
        if (rest[at] === "{") depth++;
        if (rest[at] === "}") depth--;
        at++;
      }
      const inner = rest.slice(open + 1, at - 1);
      if (prelude.startsWith("@media")) walk(inner, prelude);
      else if (!prelude.startsWith("@")) found.push({ selector: prelude, media, body: inner });
      rest = rest.slice(at);
    }
  };
  walk(source, "");
  return found;
}

const DARK = "@media (prefers-color-scheme: dark)";
const chromeBlocks = blocks(chromeCss);
const themeBlocks = blocks(themeCss);
const chromeTokenSelector = ":where(.cms-root, .cms-field)";
const tokenRules = chromeBlocks.filter((block) => block.selector === chromeTokenSelector);
const chromeLight = declarations(tokenRules.find((block) => block.media === "")?.body ?? "");
const chromeDark = declarations(tokenRules.find((block) => block.media === DARK)?.body ?? "");
const themeLight = declarations(themeBlocks.find((block) => block.media === "")?.body ?? "");
const themeDark = declarations(themeBlocks.find((block) => block.media === DARK)?.body ?? "");

describe("examples/themes/editorial.css", () => {
  test("its only selector is .cms-root, .cms-field, once plain and once under the dark media query", () => {
    expect(themeBlocks.map((block) => [block.media, block.selector])).toEqual([
      ["", ".cms-root, .cms-field"],
      [DARK, ".cms-root, .cms-field"],
    ]);
  });

  test("it sets only --cms-* custom properties", () => {
    for (const block of themeBlocks) {
      const names = [...declarations(block.body).keys()];
      expect(names.length).toBeGreaterThan(0);
      expect(names.filter((name) => !name.startsWith("--cms-"))).toEqual([]);
    }
  });

  test("it sets every colour token in the light scheme, and each of them again in the dark one", () => {
    const colours = [
      "bg",
      "fg",
      "muted",
      "border",
      "input-border",
      "accent",
      "accent-fg",
      "danger",
      "success",
      "warning",
    ];
    for (const name of colours) {
      expect(themeLight.has(`--cms-${name}`), `light --cms-${name}`).toBe(true);
      expect(themeDark.has(`--cms-${name}`), `dark --cms-${name}`).toBe(true);
    }
  });
});

// ---------- WCAG 2.2 contrast ----------

type Rgb = [number, number, number];

function parseHex(value: string): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(value.trim())?.[1];
  if (!hex) throw new Error(`not a #rrggbb colour: ${value}`);
  return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;
}

const channel = (value: number): number => {
  const unit = value / 255;
  return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
};

const luminance = ([r, g, b]: Rgb): number => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

/** WCAG's contrast ratio of two opaque colours: (lighter + 0.05) / (darker + 0.05). */
function contrast(a: Rgb, b: Rgb): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/** `top` at `alpha` over `bottom`. */
const blend = (top: Rgb, alpha: number, bottom: Rgb): Rgb =>
  top.map((value, index) => value * alpha + (bottom[index] ?? 0) * (1 - alpha)) as Rgb;

test("the contrast helper agrees with WCAG's own examples", () => {
  expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
  expect(contrast([255, 255, 255], [255, 255, 255])).toBeCloseTo(1, 5);
  expect(contrast(parseHex("#767676"), [255, 255, 255])).toBeCloseTo(4.54, 2);
});

/** Replaces each `var(--cms-x)` in a value with the token's own value. */
function resolve(value: string, tokens: Tokens): string {
  return value.replace(/var\((--cms-[\w-]+)\)/g, (_match, name: string) => resolve(tokens.get(name) ?? "", tokens));
}

/** The colours the chrome ends up with: its defaults, then its dark defaults, then the theme, which has more specificity. */
function effective(scheme: "light" | "dark"): Tokens {
  return new Map([
    ...chromeLight,
    ...(scheme === "dark" ? chromeDark : []),
    ...themeLight,
    ...(scheme === "dark" ? themeDark : []),
  ]);
}

interface Pair {
  text: string;
  on: string;
  /** The text's own opacity, for the tooltip's key hint. */
  opacity?: number;
}

const label = (pair: Pair): string =>
  `${pair.text} on ${pair.on}${pair.opacity === undefined ? "" : ` at ${pair.opacity}`}`;

/**
 * The text pairs chrome.css draws, read from its rules: a rule's `color` on its `background` (--cms-bg when it has none),
 * a rule with only a background carries the inherited --cms-fg. Not text: the progress bar's `color`, which only paints
 * the bar in Firefox.
 */
function derivePairs(): Pair[] {
  const pairs = new Map<string, Pair>();
  const add = (pair: Pair) => pairs.set(label(pair), pair);
  for (const block of chromeBlocks) {
    if (block.selector === chromeTokenSelector || block.selector.includes("progress")) continue;
    // A tag's remove badge: its button's box is transparent and its ::before paints the fill, so no one rule holds the
    // pair. Added below.
    if (block.selector.includes("cms-chip__remove")) continue;
    const text = /(?<![-\w])color:\s*var\(--cms-([\w-]+)\)/.exec(block.body)?.[1];
    const background = /(?<![-\w])background(?:-color)?:\s*var\(--cms-([\w-]+)\)/.exec(block.body)?.[1];
    const opacity = /(?<![-\w])opacity:\s*([\d.]+)/.exec(block.body)?.[1];
    if (block.selector.includes("kbd") && opacity) add({ text: "bg", on: "fg", opacity: Number(opacity) });
    else if (text || background) add({ text: text ?? "fg", on: background ?? "bg" });
  }
  // Text the rules above can't see: it sits on the list tint the chrome paints behind a hovered item, an empty media
  // field and a media thumbnail, in the accent (the empty text), the muted colour (a file's meta) and the foreground.
  for (const text of ["fg", "accent", "muted"]) add({ text, on: "list-tint" });
  // The success colour only paints borders and badges in chrome.css, but a host-styled status line can use it on --cms-bg.
  add({ text: "success", on: "bg" });
  // The remove badge's × (--cms-bg) on its fill: --cms-fg at rest, --cms-danger under the pointer or pressed.
  add({ text: "bg", on: "fg" });
  add({ text: "bg", on: "danger" });
  return [...pairs.values()];
}

/** A colour token's value as an opaque colour: the list tint is `color-mix(accent N%, transparent)` over --cms-bg. */
function colour(name: string, tokens: Tokens): Rgb {
  const bg = parseHex(resolve("var(--cms-bg)", tokens));
  const value = resolve(`var(--cms-${name})`, tokens);
  const mix = /^color-mix\(in srgb,\s*(#[0-9a-f]{6})\s+([\d.]+)%,\s*transparent\)$/i.exec(value);
  return mix ? blend(parseHex(mix[1] ?? ""), Number(mix[2]) / 100, bg) : parseHex(value);
}

/** The colour behind a pair's text: a tint is painted over the page's --cms-bg. */
const backdrop = (name: string, tokens: Tokens): Rgb => colour(name, tokens);

describe("every text pair the chrome draws passes 4.5:1 in the theme", () => {
  const pairs = derivePairs();

  test("the pairs read from chrome.css include the ones the chrome is known to draw", () => {
    const names = pairs.map(label);
    expect(names).toEqual(
      expect.arrayContaining([
        "fg on bg",
        "muted on bg",
        "accent on bg",
        "danger on bg",
        "warning on bg",
        "accent-fg on accent",
        "bg on muted",
        "bg on success",
        "bg on warning",
        "bg on fg",
        "accent on list-tint",
        "muted on list-tint",
        "bg on fg at 0.75",
      ]),
    );
  });

  for (const scheme of ["light", "dark"] as const) {
    test.each(pairs.map((pair) => [label(pair), pair] as const))(`${scheme}: %s`, (_name, pair) => {
      const tokens = effective(scheme);
      const back = backdrop(pair.on, tokens);
      const front = colour(pair.text, tokens);
      const drawn = pair.opacity === undefined ? front : blend(front, pair.opacity, back);
      expect(contrast(drawn, back)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

// The pairs above run under the theme only. The signs (#102) are small bold text, so they need the full 4.5:1 there and
// with the chrome's own colours.
describe("a sign's ! on its ground passes 4.5:1 with the chrome's own colours", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(scheme, () => {
      const tokens: Tokens = new Map([...chromeLight, ...(scheme === "dark" ? chromeDark : [])]);
      expect(contrast(colour("bg", tokens), colour("warning", tokens))).toBeGreaterThanOrEqual(4.5);
    });
  }
});

describe("--cms-input-border draws the input edge at 3:1 non-text contrast on --cms-bg (WCAG 1.4.11)", () => {
  const cases = [
    [
      "chrome defaults",
      (scheme: "light" | "dark") => new Map([...chromeLight, ...(scheme === "dark" ? chromeDark : [])]),
    ],
    ["Editorial theme", effective],
  ] as const;
  for (const [name, tokens] of cases) {
    for (const scheme of ["light", "dark"] as const) {
      test(`${name}, ${scheme}`, () => {
        const set = tokens(scheme);
        expect(set.has("--cms-input-border")).toBe(true);
        expect(contrast(colour("input-border", set), colour("bg", set))).toBeGreaterThanOrEqual(3);
      });
    }
  }

  test("the input rule draws its border with it", () => {
    const input = chromeBlocks.find((block) => block.selector === ":where(.cms-input)");
    expect(input?.body).toMatch(/border:\s*thin solid var\(--cms-input-border\)/);
  });
});
