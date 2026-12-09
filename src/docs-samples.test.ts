import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";

// The docs must keep telling the truth about what a host can import and what the repo holds. A sample that imports a
// renamed export, or a doc that points at a demo file or function that moved, fails here instead of misleading a host.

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

function samplesOf(file: string, text: string): Sample[] {
  return [...text.matchAll(/```(ts|js)\n([\s\S]*?)```/g)].map((match) => ({
    file,
    language: match[1] as SampleLanguage,
    code: match[2] ?? "",
  }));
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

function declares(source: string, name: string): boolean {
  return new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(source);
}

/** Why a cited `symbol` is not in `path` (a path relative to the repo root), or undefined when it is. */
function citationProblem(path: string, symbol: string): string | undefined {
  const full = join(root, path);
  if (!existsSync(full)) return `${symbol} in ${path}`;
  return declares(readFileSync(full, "utf8"), symbol) ? undefined : `${symbol} in ${path}`;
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
