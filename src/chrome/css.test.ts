import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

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

/**
 * A list item's field rules: the block scoped to the field's nearest plain item (F2, review round 8 finding 1), in
 * their order inside it. Its selectors read as a plain field's; the scope is what makes them a list item's.
 */
const itemRules = (() => {
  const start = css.indexOf("@scope (.cms-item:not(.cms-item--stacked)) to (.cms-item--stacked) {");
  const open = css.indexOf("{", start);
  let depth = 0;
  let end = open;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    else if (css[index] === "}" && (depth -= 1) === 0) {
      end = index;
      break;
    }
  }
  return [...css.slice(open + 1, end).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: (match[1] ?? "").replace(/\s+/g, " ").trim(),
    body: match[2] ?? "",
  }));
})();

test("a ready field and its badge use the success colour, scoped, and keep it while focused", () => {
  for (const [from, focusSelector, selector] of [
    [rules, ".cms-field:focus-visible", '.cms-field[data-cms-state="ready"]:focus-visible'],
    [itemRules, ".cms-field:focus-visible", '.cms-field[data-cms-state="ready"]:focus-visible'],
    [
      rules,
      ".cms-field[data-cms-member]:focus-visible",
      '.cms-field[data-cms-state="ready"][data-cms-member]:focus-visible',
    ],
  ] as const) {
    const focusAt = from.findIndex((rule) => rule.selector.includes(focusSelector) && /\boutline:/.test(rule.body));
    const at = from.findIndex((rule) => rule.selector.includes(selector));
    expect(at, `${selector} rule`).toBeGreaterThan(focusAt);
    expect(from[at]?.body).toMatch(/outline(-color)?: [^;]*var\(--cms-success\)/);
  }
  const badge = rules.find((rule) => rule.selector.includes(".cms-badge--ready"));
  expect(badge?.selector).toContain(".cms-root .cms-badge--ready");
  expect(badge?.body).toContain("background: var(--cms-success)");
});

test.each([
  ["a plain field", rules, ".cms-field:focus-visible", ".cms-field--%:focus-visible"],
  ["a list item's field", itemRules, ".cms-field:focus-visible", ".cms-field--%:focus-visible"],
  [
    "a group member",
    rules,
    ".cms-field[data-cms-member]:focus-visible",
    ".cms-field--%[data-cms-member]:focus-visible",
  ],
])("%s keeps the saving and failed colours while focused", (_name, from, focusSelector, stateSelector) => {
  const focusAt = from.findIndex((rule) => rule.selector.includes(focusSelector) && /\boutline:/.test(rule.body));
  expect(focusAt).toBeGreaterThanOrEqual(0);
  for (const [state, token] of [
    ["saving", "warning"],
    ["failed", "danger"],
  ] as const) {
    const selector = stateSelector.replace("%", state);
    const at = from.findIndex((rule) => rule.selector.includes(selector));
    expect(at, `${selector} rule`).toBeGreaterThan(focusAt);
    expect(from[at]?.body).toContain(`outline-color: var(--cms-${token})`);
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
