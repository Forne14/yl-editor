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

test("a ready field and its badge use the success colour, scoped, and keep it while focused", () => {
  for (const [focusSelector, selector] of [
    [".cms-field:focus-visible", '.cms-field[data-cms-state="ready"]:focus-visible'],
    [
      ".cms-item:not(.cms-item--stacked) .cms-field:focus-visible",
      '.cms-item:not(.cms-item--stacked) .cms-field[data-cms-state="ready"]:focus-visible',
    ],
    [".cms-field[data-cms-member]:focus-visible", '.cms-field[data-cms-state="ready"][data-cms-member]:focus-visible'],
  ] as const) {
    const focusAt = rules.findIndex((rule) => rule.selector.includes(focusSelector) && /\boutline:/.test(rule.body));
    const at = rules.findIndex((rule) => rule.selector.includes(selector));
    expect(at, `${selector} rule`).toBeGreaterThan(focusAt);
    expect(rules[at]?.body).toMatch(/outline(-color)?: [^;]*var\(--cms-success\)/);
  }
  const badge = rules.find((rule) => rule.selector.includes(".cms-badge--ready"));
  expect(badge?.selector).toContain(".cms-root .cms-badge--ready");
  expect(badge?.body).toContain("background: var(--cms-success)");
});

test("a field missing something is outlined in the warning colour in every context, also while focused (#102)", () => {
  const item = ".cms-item:not(.cms-item--stacked) ";
  for (const [plain, name] of [
    [".cms-field", '.cms-field[data-cms-state="unready"]'],
    [`${item}.cms-field`, `${item}.cms-field[data-cms-state="unready"]`],
    [".cms-field[data-cms-member]", '.cms-field[data-cms-state="unready"][data-cms-member]'],
  ] as const) {
    const focusAt = rules.findIndex(
      (rule) => rule.selector.includes(`${plain}:focus-visible`) && /\boutline:/.test(rule.body),
    );
    const at = rules.findLastIndex((rule) => rule.selector.includes(`${name}:focus-visible`));
    expect(at, `${name} rule`).toBeGreaterThan(focusAt);
    expect(rules[at]?.body).toMatch(/solid/);
    expect(rules[at]?.body).toMatch(/outline(-color)?: [^;]*var\(--cms-warning\)/);
  }
});

// Review round 1 of #115: the pointer can rest on another field, so the ring alone says where the focus is.
test.each([
  ["a list item's field", '.cms-item:not(.cms-item--stacked) .cms-field[data-cms-state="unready"]'],
  ["a group member", '.cms-field[data-cms-state="unready"][data-cms-member]'],
])("%s missing something is thin at rest and medium while focused, inside its box", (_name, selector) => {
  const rest = rules.findIndex((rule) => rule.selector === `:where(${selector})`);
  // Its popover takes the focus while it is open: the field being edited keeps the wide outline (round 2 of #115).
  const editing = selector.replace(".cms-field[", ".cms-field--editing[");
  const focus = rules.findIndex(
    (rule) => rule.selector.includes(`${selector}:focus-visible`) && rule.selector.includes(editing),
  );
  expect(focus).toBeGreaterThan(rest);
  expect(rules[rest]?.body).toContain("outline: thin solid var(--cms-warning)");
  expect(rules[rest]?.body).toContain("outline-offset: calc(-1 * var(--cms-space-1) / 4)");
  expect(rules[focus]?.body).toContain("outline: medium solid var(--cms-warning)");
  expect(rules[focus]?.body).toContain("outline-offset: calc(-3 * var(--cms-space-1) / 4)");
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
  ["a plain field", ".cms-field:focus-visible", ".cms-field--%:focus-visible"],
  [
    "a list item's field",
    ".cms-item:not(.cms-item--stacked) .cms-field:focus-visible",
    ".cms-item:not(.cms-item--stacked) .cms-field--%:focus-visible",
  ],
  ["a group member", ".cms-field[data-cms-member]:focus-visible", ".cms-field--%[data-cms-member]:focus-visible"],
])("%s keeps the saving and failed colours while focused", (_name, focusSelector, stateSelector) => {
  const focusAt = rules.findIndex((rule) => rule.selector.includes(focusSelector) && /\boutline:/.test(rule.body));
  expect(focusAt).toBeGreaterThanOrEqual(0);
  for (const [state, token] of [
    ["saving", "warning"],
    ["failed", "danger"],
  ] as const) {
    const selector = stateSelector.replace("%", state);
    const at = rules.findIndex((rule) => rule.selector.includes(selector));
    expect(at, `${selector} rule`).toBeGreaterThan(focusAt);
    expect(rules[at]?.body).toContain(`outline-color: var(--cms-${token})`);
  }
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
