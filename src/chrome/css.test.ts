import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const css = readFileSync(new URL("./chrome.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Token blocks are the `:where(.cms-root, .cms-field) { … }` declarations; they hold the only raw values. */
const tokenBlock = /:where\(\.cms-root, \.cms-field\)\s*\{[^}]*\}/g;

test("chrome.css has no hex colour or px outside the token blocks", () => {
  const blocks = css.match(tokenBlock) ?? [];
  expect(blocks).toHaveLength(2);
  const rest = css.replace(tokenBlock, "");
  expect(rest.match(/#[0-9a-f]{3,8}\b/gi)).toBeNull();
  expect(rest.match(/\d+(\.\d+)?px\b/g)).toBeNull();
  expect(rest.match(/\brgba?\(/g)).toBeNull();
});

test("every documented token has a default", () => {
  const tokens = [
    "font",
    "size-sm",
    "size-md",
    "line",
    "bg",
    "fg",
    "muted",
    "border",
    "accent",
    "accent-fg",
    "danger",
    "success",
    "warning",
    "outline",
    "radius",
    "space-1",
    "space-2",
    "space-3",
    "space-4",
    "space-5",
    "shadow",
    "z",
    "control-h",
    "sheet-max-h",
    "font-mono",
    "list-pad",
    "list-line",
    "list-tint",
  ];
  const defaults = (css.match(tokenBlock) ?? [])[0] ?? "";
  for (const token of tokens) expect(defaults).toContain(`--cms-${token}:`);
  expect(defaults).toContain("--cms-control-h: 44px");
});

test("no font or font-family outside the token blocks is anything but a --cms-font token or inherit", () => {
  const rest = css.replace(tokenBlock, "");
  const declared = [...rest.matchAll(/(?<![-\w])font(?:-family)?:\s*([^;}]+)/g)].map((match) =>
    (match[1] ?? "").trim(),
  );
  expect(declared.length).toBeGreaterThan(0);
  expect(declared.filter((value) => value !== "inherit" && !/^var\(--cms-font(-mono)?\)$/.test(value))).toEqual([]);
});

test("diff paths use the mono token, and an input's placeholder follows --cms-muted at full opacity", () => {
  const code = rules.find((rule) => rule.selector === ":where(.cms-root .cms-diff code)");
  expect(code?.body).toContain("font-family: var(--cms-font-mono)");
  const placeholder = rules.find((rule) => rule.selector === ":where(.cms-root .cms-input)::placeholder");
  expect(placeholder?.body).toMatch(/color: var\(--cms-muted\)/);
  expect(placeholder?.body).toMatch(/opacity: 1/);
});

test("every class the stylesheet styles is prefixed cms-", () => {
  const classes = [...css.matchAll(/\.([a-z][\w-]*)/gi)].map((match) => match[1]);
  expect(classes.filter((name) => !name?.startsWith("cms-"))).toEqual([]);
});

// happy-dom matches :focus-visible but doesn't resolve it inside :where() lists, so a focused failed field can't be
// measured there: this checks the cascade by rule order instead. All these rules have specificity 0, so a later
// `outline` shorthand beats an earlier `outline-color`; a focused saving or failed field must have a later colour rule.
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
  selector: (match[1] ?? "").replace(/\s+/g, " ").trim(),
  body: match[2] ?? "",
}));

test.each([
  ["ready", "success"],
  ["unready", "warning"],
])("a plain %s field keeps its state's colour while focused, solid", (state, colour) => {
  const focusAt = rules.findIndex(
    (rule) => rule.selector.includes(".cms-field:focus-visible") && /\boutline:/.test(rule.body),
  );
  const at = rules.findIndex((rule) =>
    rule.selector.startsWith(
      `:where(.cms-field[data-cms-state="${state}"], .cms-field[data-cms-state="${state}"]:focus`,
    ),
  );
  expect(at).toBeGreaterThan(focusAt);
  expect(rules[at]?.body).toContain("outline-style: solid");
  expect(rules[at]?.body).toContain(`outline-color: var(--cms-${colour})`);
});

test("a ready field's badge uses the success colour, scoped", () => {
  const badge = rules.find((rule) => rule.selector.includes(".cms-badge--ready"));
  expect(badge?.selector).toContain(".cms-root .cms-badge--ready");
  expect(badge?.body).toContain("background: var(--cms-success)");
});

// The state keeps its colour, so the width alone says where the focus is (#102, #116).
const contexts = [
  ["a list item's field", ".cms-item:not(.cms-item--stacked) .cms-field", ""],
  ["a group member", ".cms-field", "[data-cms-member]"],
] as const;
const states = [
  ["saving", "warning"],
  ["failed", "danger"],
  ["ready", "success"],
  ["unready", "warning"],
] as const;

describe.each(contexts)("%s with a state", (_name, field, member) => {
  /** The last rule with a selector ending in exactly `selector`, and a body matching `body`. */
  const lastRule = (selector: string, body: RegExp) =>
    rules.findLastIndex(
      (rule) =>
        rule.selector
          .replace(/^:where\(\s*|\s*\)$/g, "")
          .split(/,\s*/)
          .includes(selector) && body.test(rule.body),
    );

  test.each(states)("%s: thin at rest, medium while focused or edited, always in its colour", (state, colour) => {
    const stated = `[data-cms-state="${state}"]${member}`;
    const rest = lastRule(`${field}${stated}`, /outline: thin solid/);
    expect(rest).toBeGreaterThan(lastRule(`${field}--editing${member}`, /outline:/));
    expect(rest).toBeGreaterThan(lastRule(`${field}${member}:focus-visible`, /outline:/));
    expect(rules[rest]?.body).toContain("outline-offset: calc(-1 * var(--cms-space-1) / 4)");
    // Its popover takes the focus while it is open: the field being edited keeps the wide outline (round 2 of #115).
    for (const selector of [`${field}${stated}:focus-visible`, `${field}--editing${stated}`]) {
      const wide = lastRule(selector, /outline-width: medium/);
      expect(wide, selector).toBeGreaterThan(rest);
      expect(rules[wide]?.body).toContain("outline-offset: calc(-3 * var(--cms-space-1) / 4)");
    }
    const painted = lastRule(`${field}${stated}`, /outline-color:/);
    expect(painted).toBeGreaterThan(rest);
    expect(rules[painted]?.body).toContain(`outline-color: var(--cms-${colour})`);
  });

  test("a file dragged over it draws the wide outline, whatever its state", () => {
    const drop = lastRule(`${field}--drop${member}`, /outline-width: medium/);
    expect(drop).toBeGreaterThan(lastRule(`${field}[data-cms-state="ready"]${member}`, /outline/));
  });
});

test("a locked group member hovers muted and dashed whatever its state, and keeps the focus outline", () => {
  const hover = rules.findLastIndex((rule) => rule.selector.includes(".cms-field--locked[data-cms-member]:hover"));
  const state = rules.findLastIndex((rule) => /^:where\(\s*\.cms-field\[data-cms-state=.*member\]/.test(rule.selector));
  expect(state).toBeGreaterThan(0);
  expect(hover).toBeGreaterThan(state);
  expect(rules[hover]?.selector).toContain(":hover:not(:focus-visible)");
  expect(rules[hover]?.body).toContain("outline: thin dashed var(--cms-muted)");
});

test("the message badge is on the warning ground, wraps, breaks long words and is held inside the window (#102)", () => {
  const badge = rules.find((rule) => rule.selector === ":where(.cms-root .cms-badge--unready)");
  expect(badge?.body).toContain("background: var(--cms-warning)");
  expect(badge?.body).toContain("color: var(--cms-bg)");
  expect(badge?.body).toContain("white-space: normal");
  expect(badge?.body).toContain("overflow-wrap: anywhere");
  expect(badge?.body).toMatch(/max-width: [^;]*100vw/);
  expect(badge?.body).toMatch(/transform: translate\(/);
  // It is held by its transform: a transition on that would slide it as its field scrolls.
  const moving = rules.filter((rule) => /transition:[^;]*transform/.test(rule.body));
  expect(moving.filter((rule) => rule.selector.includes(".cms-badge"))).toEqual([]);
});

test.each([
  ["saving", "warning"],
  ["failed", "danger"],
])("a plain %s field keeps its state's colour while focused", (state, colour) => {
  const focusAt = rules.findIndex(
    (rule) => rule.selector.includes(".cms-field:focus-visible") && /\boutline:/.test(rule.body),
  );
  expect(focusAt).toBeGreaterThanOrEqual(0);
  const at = rules.findIndex((rule) => rule.selector === `:where(.cms-field--${state}:focus-visible)`);
  expect(at).toBeGreaterThan(focusAt);
  expect(rules[at]?.body).toContain(`outline-color: var(--cms-${colour})`);
});

// Review round 9 finding 1: a scoped rule beats a later unscoped one of equal specificity (scope proximity), so @scope
// would reorder the cascade for every field rule after it (a locked group member's hover in a list item lost to it).
test("no @scope: every field rule wins by its order alone, at zero specificity", () => {
  expect(css).not.toContain("@scope");
});

test("a list item's field rules are main's plus `:not(.cms-item--stacked)` only: a stacked item keeps its fields' own outlines (F2)", () => {
  const itemRules = rules.filter((rule) => rule.selector.includes(".cms-item") && rule.selector.includes(".cms-field"));
  expect(itemRules.length).toBeGreaterThan(0);
  for (const rule of itemRules) {
    expect(rule.selector).toMatch(/^:where\(/);
    expect(rule.selector).not.toMatch(/\.cms-item(?!:not\(\.cms-item--stacked\)|--stacked)[ ]/);
  }
});

test("the media widget's rules are scoped to .cms-root, and its pseudo-elements follow :where()", () => {
  for (const name of [
    "cms-media__drop",
    "cms-media__file",
    "cms-media__thumb",
    "cms-media__name",
    "cms-media__meta",
    "cms-media__preview",
    "cms-media__status",
    "cms-progress",
  ]) {
    const styled = rules.filter((rule) => rule.selector.includes(`.${name}`));
    expect(styled.length, name).toBeGreaterThan(0);
    for (const rule of styled) expect(rule.selector, name).toMatch(new RegExp(`:where\\(\\.cms-root \\.${name}`));
  }
  const pseudo = rules.filter((rule) => rule.selector.includes("::") && rule.selector.includes("cms-progress"));
  expect(pseudo.map((rule) => rule.selector)).toEqual(
    expect.arrayContaining([
      ":where(.cms-root .cms-progress)::-webkit-progress-bar",
      ":where(.cms-root .cms-progress)::-webkit-progress-value",
      ":where(.cms-root .cms-progress)::-moz-progress-bar",
    ]),
  );
  for (const rule of pseudo) expect(rule.selector).toMatch(/^:where\([^()]*(\([^()]*\))?[^()]*\)::[a-z-]+$/);
  const media = rules.find((rule) => rule.selector === ":where(.cms-root.cms-media)");
  expect(media?.body).toContain("width:");
});

test("the indeterminate progress stripe moves, and stands still under reduced motion", () => {
  expect(css).toMatch(/:where\(\.cms-root \.cms-progress:indeterminate\)\s*\{[^}]*animation: cms-progress-slide/);
  const reduced = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g)];
  expect(reduced.some((block) => /\.cms-progress:indeterminate\)\s*\{[^}]*animation: none/.test(block[1] ?? ""))).toBe(
    true,
  );
});

test("an empty media wrapper shows its data-cms-empty text, and the No alt text chip is the warning colour", () => {
  const before = rules.find((rule) => rule.selector === ":where(.cms-field[data-cms-empty])::before");
  expect(before?.body).toContain("content: attr(data-cms-empty)");
  const box = rules.find((rule) => rule.selector === ":where(.cms-field[data-cms-empty])");
  expect(box?.body).toContain("min-block-size:");
  const chip = rules.find((rule) => rule.selector.includes(".cms-badge--warning"));
  expect(chip?.selector).toContain(".cms-root .cms-badge--warning");
  expect(chip?.body).toContain("background: var(--cms-warning)");
});

// #105 (an item's toolbar can be reached by pointer, and only one shows at a time), T1 and T9.
describe("which item shows its toolbar is the attribute's to say (#105)", () => {
  test("no rule for an item, its band or its toolbar reads the item's hover or focus", () => {
    const read = rules.filter((rule) =>
      /\.cms-item(\[[^\]]*\]|:not\([^)]*\))*:(hover|focus-within)/.test(rule.selector),
    );
    expect(read.map((rule) => rule.selector)).toEqual([]);
  });

  test("data-cms-active alone gives the tier, the tint and the toolbar", () => {
    const body = (selector: string) => rules.find((rule) => rule.selector === selector)?.body ?? "";
    expect(body(":where(.cms-item[data-cms-active])")).toContain("z-index: 2");
    expect(body(":where(.cms-item[data-cms-active]) > :where(.cms-root).cms-item__band")).toContain(
      "background: var(--cms-list-tint)",
    );
    expect(body(":where(.cms-item[data-cms-active]) > :where(.cms-root).cms-item__tools")).toMatch(
      /opacity: 1;\s+pointer-events: auto/,
    );
  });

  test("a dragged item's highlight comes after every other band background: an open item keeps it by touch", () => {
    const bands = rules.filter((rule) => rule.selector.includes(".cms-item__band") && /\bbackground:/.test(rule.body));
    expect(bands.length).toBeGreaterThan(2);
    // All at zero specificity: the last one wins.
    expect(bands.at(-1)?.selector).toBe(":where(.cms-item--dragging) > :where(.cms-root).cms-item__band");
    expect(bands.at(-1)?.body).toContain("var(--cms-accent) 16%");
  });

  test("an open item's tint, tier and buttons apply only without hover", () => {
    const outside = css.replace(/@media \(hover: none\)\s*\{[\s\S]*?\n\}/g, "");
    const open = [...outside.matchAll(/([^{}]*\[data-cms-open\][^{}]*)\{/g)].map((match) => (match[1] ?? "").trim());
    // The chip's two texts: the chip itself shows only without hover.
    expect(open.filter((selector) => !selector.includes(".cms-item__chip-"))).toEqual([]);
    expect(css).toMatch(/@media \(hover: none\)\s*\{[\s\S]*?:where\(\.cms-item\[data-cms-open\]\)\s*\{\s*z-index: 3;/);
  });
});

test("a sign is a round warning mark under the chrome's other surfaces, takes no press and never slides (#102)", () => {
  const sign = rules.find((rule) => rule.selector === ":where(.cms-root .cms-sign)");
  expect(sign?.body).toContain("position: fixed");
  expect(sign?.body).toContain("z-index: calc(var(--cms-z) - 1)");
  expect(sign?.body).toContain("background: var(--cms-warning)");
  expect(sign?.body).toContain("color: var(--cms-bg)");
  expect(sign?.body).toContain("pointer-events: none");
  expect(rules.filter((rule) => rule.selector.includes("cms-sign") && /transition|animation/.test(rule.body))).toEqual(
    [],
  );
  // What it must stay under is at --cms-z or above.
  for (const surface of [".cms-bar", ".cms-sheet", ".cms-popover", ".cms-badge", ".cms-root .cms-toast"]) {
    const rule = rules.find(({ selector, body }) => selector === `:where(${surface})` && body.includes("z-index"));
    expect(rule?.body, surface).toContain("z-index: var(--cms-z)");
  }
});
