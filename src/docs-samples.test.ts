import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";

// The docs must keep telling the truth about what a host can import and what the repo holds. A sample that imports a
// renamed export, or a doc that points at a demo file or function that moved, fails here instead of misleading a host.
//
// Invariants of the doc checks:
// - Every fenced sample in README.md and docs/*.md whose language is ts, js, tsx, jsx or astro is checked. A fence in
//   another language is skipped on purpose. An Astro sample is checked through its `---` frontmatter and `<script>`
//   bodies, never its markup.
// - A symbol a doc cites after a repo path counts as present only when that file declares or exports it (function,
//   const, let, var, class, interface, type, enum, or inside an `export { }`), at any scope: the guide cites a
//   request-local `const editing` in the demo server. A name in a comment or string is not.
// - A cited path that is not a readable file is a failed citation, never a crash.
// - Paths of a host's own tree are listed in `hostExamples`; every other cited path must exist.
// - Reading is bounded: each doc is read once and each cited file once per cited symbol; no network, no timers, no
//   writes.

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string): string => readFileSync(join(root, path), "utf8");

const docFiles = [
  "README.md",
  ...readdirSync(join(root, "docs"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `docs/${name}`),
];
const docs = docFiles.map((file) => ({ file, text: read(file) }));

// ---------- Imports in ts/js samples ----------

interface Import {
  file: string;
  specifier: string;
  names: string[];
}

type SampleLanguage = "ts" | "js" | "tsx" | "jsx" | "astro";

interface Sample {
  file: string;
  language: SampleLanguage;
  code: string;
}

/** The code of an Astro file the TypeScript parser can read: the `---` frontmatter and every `<script>` body. */
function astroCode(source: string): string {
  const frontmatter = /^\s*---\n([\s\S]*?)\n---/.exec(source)?.[1] ?? "";
  const scripts = [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1] ?? "");
  return [frontmatter, ...scripts].join("\n");
}

/** Every checked fence in one doc; an Astro sample keeps only its frontmatter and script bodies. */
function samplesOf(file: string, text: string): Sample[] {
  return [...text.matchAll(/```(ts|js|tsx|jsx|astro)\n([\s\S]*?)```/g)].map((match) => {
    const language = match[1] as SampleLanguage;
    const body = match[2] ?? "";
    return { file, language, code: language === "astro" ? astroCode(body) : body };
  });
}

const scriptKinds: Record<SampleLanguage, ts.ScriptKind> = {
  ts: ts.ScriptKind.TS,
  js: ts.ScriptKind.JS,
  tsx: ts.ScriptKind.TSX,
  jsx: ts.ScriptKind.JSX,
  astro: ts.ScriptKind.TS,
};

const samples = docs.flatMap(({ file, text }) => samplesOf(file, text));

const imports: Import[] = samples.flatMap(({ file, language, code }) => {
  const found: Import[] = [];
  const source = ts.createSourceFile("sample.ts", code, ts.ScriptTarget.Latest, true, scriptKinds[language]);
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      const bindings = node.importClause?.namedBindings;
      const names =
        bindings && ts.isNamedImports(bindings) ? bindings.elements.map((e) => (e.propertyName ?? e.name).text) : [];
      if (specifier === "@yl/editor" || specifier.startsWith("@yl/editor/")) found.push({ file, specifier, names });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
});

const packageJson = JSON.parse(read("package.json")) as { exports: Record<string, string | { types?: string }> };

/** `./dist/access/index.d.ts` is built from `src/access/index.ts`. */
function sourceOf(specifier: string): string | undefined {
  const entry = packageJson.exports[specifier === "@yl/editor" ? "." : `.${specifier.slice("@yl/editor".length)}`];
  const types = typeof entry === "object" ? entry.types : undefined;
  return types?.replace(/^\.\/dist\//, "src/").replace(/\.d\.ts$/, ".ts");
}

const entries = [...new Set(imports.flatMap((found) => sourceOf(found.specifier) ?? []))];
const program = ts.createProgram(
  entries.map((entry) => join(root, entry)),
  {
    noEmit: true,
    allowImportingTsExtensions: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ESNext,
    skipLibCheck: true,
    types: [],
  },
);
const checker = program.getTypeChecker();

function exportsOf(entry: string): Set<string> {
  const file = program.getSourceFile(join(root, entry));
  const symbol = file && checker.getSymbolAtLocation(file);
  return new Set(symbol ? checker.getExportsOfModule(symbol).map((exported) => exported.name) : []);
}

describe("the @yl/editor imports in doc samples", () => {
  test("find samples to check", () => {
    expect(imports.length).toBeGreaterThan(10);
  });

  test("name only entries the package exports", () => {
    const unknown = imports.filter(
      (found) => !(found.specifier in { "@yl/editor": 1 }) && sourceOf(found.specifier) === undefined,
    );
    // A stylesheet entry has no types; it must still be listed in package.json exports.
    const missing = unknown.filter(
      (found) => packageJson.exports[`.${found.specifier.slice("@yl/editor".length)}`] === undefined,
    );
    expect(missing.map((found) => `${found.file}: ${found.specifier}`)).toEqual([]);
  });

  test("import only names the entry exports", () => {
    const exported = new Map(entries.map((entry) => [entry, exportsOf(entry)]));
    const missing = imports.flatMap((found) => {
      const entry = sourceOf(found.specifier);
      if (entry === undefined) return [];
      return found.names
        .filter((name) => !exported.get(entry)?.has(name))
        .map((name) => `${found.file}: ${name} from ${found.specifier}`);
    });
    expect(missing).toEqual([]);
  });
});

// ---------- Cited repo paths and symbols ----------

// Paths in a host site's own tree, used as examples in docs/http.md and docs/store.md. They aren't in this repo.
const hostExamples = new Set([
  "src/pages/api/content",
  "src/hooks.server.ts",
  "src/lib/content/postgres-store.test.ts",
]);
const pathPattern = /(?:examples\/(?:demo|themes)|e2e|src)\/[\w./-]*\w/g;
const symbolPattern = /`((?:examples\/demo|e2e|src)\/[\w./-]*\w)`((?:,?\s(?:and\s)?`[A-Za-z_$][\w$]*`)+)/g;

const declarationScriptKinds: Record<string, ts.ScriptKind> = {
  ".ts": ts.ScriptKind.TS,
  ".tsx": ts.ScriptKind.TSX,
  ".js": ts.ScriptKind.JS,
  ".mjs": ts.ScriptKind.JS,
  ".jsx": ts.ScriptKind.JSX,
};

/** Whether `source` declares or exports `name`; a mention in a comment, string or expression does not count. */
function declares(source: string, name: string, kind: ts.ScriptKind = ts.ScriptKind.TS): boolean {
  const file = ts.createSourceFile("cited", source, ts.ScriptTarget.Latest, true, kind);
  const bindsName = (binding: ts.BindingName): boolean =>
    ts.isIdentifier(binding)
      ? binding.text === name
      : binding.elements.some((element) => !ts.isOmittedExpression(element) && bindsName(element.name));
  const visit = (node: ts.Node): boolean => {
    if (ts.isVariableDeclaration(node) && bindsName(node.name)) return true;
    if (ts.isExportSpecifier(node) && node.name.text === name) return true;
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isEnumDeclaration(node)) &&
      node.name?.text === name
    )
      return true;
    return ts.forEachChild(node, (child) => visit(child) || undefined) ?? false;
  };
  return visit(file);
}

/** Why a cited `symbol` is not in `path` (a path relative to the repo root), or undefined when it is. */
function citationProblem(path: string, symbol: string): string | undefined {
  const full = join(root, path);
  const failure = `${symbol} in ${path}`;
  if (!existsSync(full) || !statSync(full).isFile()) return failure;
  const kind = declarationScriptKinds[extname(path)];
  if (kind === undefined) return failure;
  return declares(readFileSync(full, "utf8"), symbol, kind) ? undefined : failure;
}

describe("the repo paths the docs cite", () => {
  test("exist", () => {
    const missing = docs.flatMap(({ file, text }) =>
      [...new Set(text.match(pathPattern) ?? [])]
        .filter((path) => !hostExamples.has(path) && !existsSync(join(root, path)))
        .map((path) => `${file}: ${path}`),
    );
    expect(missing).toEqual([]);
  });

  test("contain every function or constant the doc names after them", () => {
    const cited = docs.flatMap(({ file, text }) =>
      [...text.matchAll(symbolPattern)].flatMap((match) =>
        [...(match[2] ?? "").matchAll(/`([^`]+)`/g)].map((symbol) => ({
          file,
          path: match[1] ?? "",
          symbol: symbol[1] ?? "",
        })),
      ),
    );
    expect(cited.length).toBeGreaterThan(5);
    const missing = cited.flatMap(({ file, path, symbol }) => {
      const problem = citationProblem(path, symbol);
      return problem === undefined ? [] : [`${file}: ${problem}`];
    });
    expect(missing).toEqual([]);
  });
});

describe("the doc checkers themselves", () => {
  const fence = (language: string, body: string) => "```" + language + "\n" + body + "\n```\n";

  test("check tsx, jsx and astro fences as well as ts and js", () => {
    const text = [
      fence("ts", "a"),
      fence("js", "b"),
      fence("tsx", "c"),
      fence("jsx", "d"),
      fence("astro", "---\nimport { x } from '@yl/editor';\n---\n<p />"),
      fence("sh", "e"),
    ].join("\n");
    expect(samplesOf("x.md", text).map((sample) => sample.language)).toEqual(["ts", "js", "tsx", "jsx", "astro"]);
  });

  test("read an Astro sample through its frontmatter and script bodies only", () => {
    const [sample] = samplesOf(
      "x.md",
      fence(
        "astro",
        "---\nimport { editable } from '@yl/editor';\n---\n<p>markup</p>\n<script>\nmountEditor();\n</script>",
      ),
    );
    expect(sample?.code).toContain("import { editable }");
    expect(sample?.code).toContain("mountEditor();");
    expect(sample?.code).not.toContain("markup");
  });

  test("see the Astro sample in docs/chrome.md → Mounting it", () => {
    const chrome = samples.filter((sample) => sample.file === "docs/chrome.md" && sample.language === "astro");
    expect(chrome.some((sample) => sample.code.includes("editable"))).toBe(true);
  });

  test("count a name as present only when the file declares or exports it", () => {
    const declared = [
      "export function a() {}",
      "export const a = 1;",
      "let a = 1;",
      "var a = 1;",
      "class a {}",
      "export interface a {}",
      "type a = string;",
      "enum a { X }",
      "const b = 1; export { b as a };",
    ];
    for (const source of declared) expect(declares(source, "a"), source).toBe(true);
    const absent = ["// a is gone", 'const s = "a";', "b(a);", "/** a */ const b = 1;"];
    for (const source of absent) expect(declares(source, "a"), source).toBe(false);
  });

  test("report a cited directory as a failed citation, not a crash", () => {
    expect(citationProblem("src", "anything")).toBe("anything in src");
  });
});

// ---------- Section pointers ----------
//
// A pointer is `docs/<file>.md → Heading`, optionally chained (`→ Lists → Value lists`), in README.md, docs/*.md or a
// `@see` in src. Each segment needs to start with the full text of a heading in that file (backticks and line breaks
// ignored), so a renamed heading fails here instead of sending a reader, or an agent's hover text, nowhere.

const plain = (text: string): string => text.replace(/`/g, "").replace(/\s+/g, " ").trim();

function headingsOf(file: string): string[] {
  return [...read(file).matchAll(/^#{1,6}\s+(.+)$/gm)].map((match) => plain(match[1] ?? ""));
}

/** The problem with the pointer that follows `→ ` in `rest`, or undefined when every segment is a heading. */
function pointerProblem(file: string, rest: string, headings: readonly string[]): string | undefined {
  let remaining = plain(rest);
  for (;;) {
    const heading = headings
      // The heading has to end where a word ends, so `Media` never stands in for `Media fields`.
      .filter(
        (candidate) => remaining.startsWith(candidate) && /^(?:$|[\s→;,.)|:])/.test(remaining.slice(candidate.length)),
      )
      .sort((a, b) => b.length - a.length)[0];
    if (heading === undefined) return `${file} → ${remaining.slice(0, 60)}`;
    remaining = remaining.slice(heading.length);
    if (!remaining.startsWith(" → ")) return undefined;
    remaining = remaining.slice(3);
  }
}

function sourceFiles(directory: string): string[] {
  return readdirSync(join(root, directory)).flatMap((name) => {
    const path = `${directory}/${name}`;
    if (statSync(join(root, path)).isDirectory()) return sourceFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}

const pointerPattern = /`?docs\/([\w-]+\.md)`?\s+→\s+([\s\S]{0,200})/g;

function pointerProblems(source: string, text: string): string[] {
  return [...text.matchAll(pointerPattern)].flatMap((match) => {
    const file = `docs/${match[1] ?? ""}`;
    if (!existsSync(join(root, file))) return [`${source}: ${file} does not exist`];
    const problem = pointerProblem(file, (match[2] ?? "").replace(/\n\s*\*\s?/g, " "), headingsOf(file));
    return problem === undefined ? [] : [`${source}: ${problem}`];
  });
}

describe("the doc sections the docs and doc comments point to", () => {
  test("exist as headings", () => {
    const fromDocs = docs.flatMap(({ file, text }) => pointerProblems(file, text));
    const fromSource = sourceFiles("src").flatMap((file) => pointerProblems(file, read(file)));
    expect([...fromDocs, ...fromSource]).toEqual([]);
  });

  test("a pointer whose heading was renamed fails, a chained one is followed", () => {
    const headings = ["Lists", "Value lists", "Mounting it"];
    expect(pointerProblem("docs/x.md", "Lists → Value lists, for slugs", headings)).toBeUndefined();
    expect(pointerProblem("docs/x.md", "Mounting\n it.", headings)).toBeUndefined();
    expect(pointerProblem("docs/x.md", "Lists → Keyed lists", headings)).toBe("docs/x.md → Keyed lists");
    expect(pointerProblem("docs/x.md", "Listsmith", headings)).toBe("docs/x.md → Listsmith");
  });
});
