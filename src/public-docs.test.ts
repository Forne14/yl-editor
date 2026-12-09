import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type ExportTarget = string | { import?: string; types?: string };

/** Maps each `exports` entry that ships JavaScript (`./dist/x.js`) to its source file (`src/x.ts`). */
function entryPoints(): Array<{ subpath: string; file: string }> {
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
    exports: Record<string, ExportTarget>;
  };
  const out: Array<{ subpath: string; file: string }> = [];
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    const js = typeof target === "string" ? target : target.import;
    // Only a stylesheet may ship without JavaScript; any other entry must be checked, so an unmapped one fails.
    if (typeof target === "string" && target.endsWith(".css")) continue;
    if (!js || !js.endsWith(".js")) {
      out.push({ subpath, file: "" });
      continue;
    }
    out.push({ subpath, file: resolve(root, js.replace(/^\.\/dist\//, "src/").replace(/\.js$/, ".ts")) });
  }
  return out;
}

function undocumentedExports(): string[] {
  const entries = entryPoints();
  const config = ts.readConfigFile(resolve(root, "tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const program = ts.createProgram(
    entries.flatMap((e) => (e.file ? [e.file] : [])),
    parsed.options,
  );
  const checker = program.getTypeChecker();
  const missing: string[] = [];
  for (const { subpath, file } of entries) {
    const source = file ? program.getSourceFile(file) : undefined;
    if (!source) {
      missing.push(file ? `${subpath}: entry file ${file} not found` : `${subpath}: no "import" target ending in .js`);
      continue;
    }
    const moduleSymbol = checker.getSymbolAtLocation(source);
    if (!moduleSymbol) {
      missing.push(`${subpath}: entry ${file} has no module symbol, so its exports went unchecked`);
      continue;
    }
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      const target = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      const doc = ts.displayPartsToString(target.getDocumentationComment(checker)).trim();
      const own = ts.displayPartsToString(exported.getDocumentationComment(checker)).trim();
      if (!doc && !own) missing.push(`${subpath}: ${exported.getName()}`);
    }
  }
  return missing;
}

describe("public API documentation", () => {
  it("every export of every package entry point carries a doc comment", () => {
    expect(undocumentedExports()).toEqual([]);
  }, 30_000);
});
