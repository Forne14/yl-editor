import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// docs/chrome.md → Theming must keep telling the truth: its token table is chrome.css's first token block, the theme it
// shows is examples/themes/editorial.css byte for byte, and its class lists name every class the chrome uses.

const strip = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "");
const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const chromeCss = strip(read("./chrome.css"));
const theme = read("../../examples/themes/editorial.css");
const doc = read("../../docs/chrome.md");

const theming = ((): string => {
  const start = doc.indexOf("\n## Theming\n");
  expect(start).toBeGreaterThanOrEqual(0);
  const end = doc.indexOf("\n## ", start + 1);
  return doc.slice(start, end < 0 ? undefined : end);
})();

const tokenBlocks = chromeCss.match(/:where\(\.cms-root, \.cms-field\)\s*\{[^}]*\}/g) ?? [];

function tokens(block: string | undefined): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of (block ?? "").matchAll(/(--cms-[\w-]+):\s*([^;]+);/g))
    found.set(match[1] ?? "", (match[2] ?? "").trim());
  return found;
}

describe("the Theming token table", () => {
  const light = tokens(tokenBlocks[0]);
  const dark = tokens(tokenBlocks[1]);
  const rows = new Map<string, { light: string; dark: string }>();
  for (const line of theming.split("\n")) {
    const cells = line.split(/(?<!\\)\|/).map((cell) => cell.trim());
    const name = /^`(--cms-[\w-]+)`$/.exec(cells[1] ?? "")?.[1];
    if (!name) continue;
    const value = (cell: string | undefined): string => /^`([^`]*)`/.exec(cell ?? "")?.[1] ?? cell ?? "";
    rows.set(name, { light: value(cells[2]), dark: value(cells[3]) });
  }

  test("has a row for every token in chrome.css's first token block, and no other", () => {
    expect([...rows.keys()].sort()).toEqual([...light.keys()].sort());
  });

  test("gives each token's light default as the stylesheet declares it", () => {
    for (const [name, value] of light) expect(rows.get(name)?.light, name).toBe(value);
  });

  test("gives each token's dark default, or says `same` when the dark block leaves it alone", () => {
    for (const name of light.keys()) expect(rows.get(name)?.dark, name).toBe(dark.get(name) ?? "same");
  });
});

describe("the theme shown in Theming", () => {
  test("is examples/themes/editorial.css, byte for byte", () => {
    const fences = [...theming.matchAll(/```css\n([\s\S]*?)```/g)].map((match) => match[1]);
    expect(fences).toContain(theme);
  });

  test("shows the [data-theme] alternative, which goes on <html>", () => {
    expect(theme).toContain(':root[data-theme="dark"]');
    expect(theme).toContain('data-theme="light"');
    expect(theme).toMatch(/<html>/);
    expect(theming).toMatch(/\[data-theme\]/);
  });
});

// ---------- Class lists ----------

const walk = (directory: string): string[] =>
  readdirSync(directory).flatMap((name) => {
    const path = `${directory}/${name}`;
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

/**
 * Every class the chrome uses: each `.cms-x` in chrome.css, and in the sources each `.cms-x` selector and each string
 * literal made only of cms- words (a class list), minus the ids `uniqueId("cms-…")` and the keys `Symbol("cms-…")` build
 * and the prefixes of a name built from a template.
 */
function usedClasses(): Set<string> {
  const found = new Set<string>();
  for (const match of chromeCss.matchAll(/\.(cms-[a-z][\w-]*)/g)) found.add(match[1] ?? "");
  const root = fileURLToPath(new URL("../", import.meta.url));
  for (const file of walk(root).filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))) {
    const text = readFileSync(file, "utf8").replace(/(?:uniqueId|Symbol)\("[^"]*"\)/g, "");
    for (const match of text.matchAll(/\.(cms-[a-z][\w-]*)/g)) found.add(match[1] ?? "");
    for (const literal of text.matchAll(/(["`])([^"`\n]*)\1/g)) {
      const words = (literal[2] ?? "")
        .replace(/\$\{[^}]*\}/g, "")
        .split(/\s+/)
        .filter(Boolean);
      if (words.length > 0 && words.every((word) => /^cms-[a-z][\w-]*$/.test(word)))
        for (const word of words) found.add(word);
    }
  }
  // `cms-btn--${variant}` and the like leave a name that ends in a dash: a prefix, not a class.
  return new Set([...found].filter((name) => !name.endsWith("-") && !name.endsWith("__")));
}

function listed(heading: string): string[] {
  const start = theming.indexOf(`\n### ${heading}\n`);
  if (start < 0) return [];
  const end = theming.indexOf("\n#", start + 1);
  const section = theming.slice(start, end < 0 ? undefined : end);
  return [...section.matchAll(/`(cms-[\w*-]+)`/g)].map((match) => match[1] ?? "");
}

const matches = (entry: string, name: string): boolean =>
  entry.endsWith("*") ? name.startsWith(entry.slice(0, -1)) : entry === name;

describe("the Theming class lists", () => {
  const classes = usedClasses();
  const stable = listed("Stable classes");
  const internal = listed("Internal classes, may change");

  test("has both lists", () => {
    expect(stable.length).toBeGreaterThan(0);
    expect(internal.length).toBeGreaterThan(0);
  });

  test("the scan finds the classes the chrome is known to use", () => {
    for (const name of ["cms-bar", "cms-field--saving", "cms-toolbar__italic", "cms-list--grid", "cms-bar__actor"]) {
      expect(classes.has(name), name).toBe(true);
    }
  });

  test("the internal list covers the layout helpers, as patterns", () => {
    for (const name of [
      "cms-item__band",
      "cms-item__band--left",
      "cms-item__sep--v",
      "cms-group__sep--h",
      "cms-visually-hidden",
      "cms-live",
    ]) {
      expect(
        internal.some((entry) => matches(entry, name)),
        name,
      ).toBe(true);
    }
  });

  test("every class the chrome uses is in exactly one of the two lists", () => {
    const missing: string[] = [];
    const both: string[] = [];
    for (const name of classes) {
      const inStable = stable.includes(name);
      const inInternal = internal.some((entry) => matches(entry, name));
      if (!inStable && !inInternal) missing.push(name);
      if (inStable && inInternal) both.push(name);
    }
    expect(missing).toEqual([]);
    expect(both).toEqual([]);
  });

  test("names no class the chrome doesn't use, and the stable list has no patterns", () => {
    expect(stable.filter((name) => name.includes("*") || !classes.has(name))).toEqual([]);
    expect(internal.filter((entry) => ![...classes].some((name) => matches(entry, name)))).toEqual([]);
  });
});
