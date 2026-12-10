import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

/** The paths `npm pack` would publish, without building or writing a tarball. */
function packedPaths(): string[] {
  const output = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const [pack] = JSON.parse(output) as [{ files: { path: string }[] }];
  return pack.files.map((file) => file.path);
}

test("the published package carries no demo site, browser specs or Playwright config", () => {
  const paths = packedPaths();
  expect(paths).toContain("package.json");
  expect(paths.filter((path) => /^(examples|e2e|playwright-report|test-results)\//.test(path))).toEqual([]);
  expect(paths.filter((path) => /^(playwright\.config|tsconfig\.e2e)/.test(path))).toEqual([]);
}, 60_000);

type ExportTarget = string | Record<string, string>;

/**
 * Where a `dist/` path is built from: `dist/x.js` and `dist/x.d.ts` from `src/x.ts`; anything else (a stylesheet) is
 * copied as is from `src/`.
 */
const sourceOf = (target: string): string => {
  const path = target.replace(/^\.\/dist\//, "src/");
  if (path.endsWith(".d.ts")) return path.replace(/\.d\.ts$/, ".ts");
  if (path.endsWith(".js")) return path.replace(/\.js$/, ".ts");
  return path;
};

/** Every `exports` target whose source is missing, outside `dist/`, or left out of the build by tsconfig.build.json. */
function unbuiltExports(): string[] {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    exports: Record<string, ExportTarget>;
  };
  const config = ts.readConfigFile(join(root, "tsconfig.build.json"), ts.sys.readFile);
  const built = new Set(
    ts.parseJsonConfigFileContent(config.config, ts.sys, root).fileNames.map((file) => resolve(file)),
  );
  const problems: string[] = [];
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    const conditions: [string, string][] = typeof target === "string" ? [["default", target]] : Object.entries(target);
    if (typeof target !== "string" && Object.keys(target)[0] !== "types")
      problems.push(`${subpath}: "types" must come first`);
    for (const [condition, path] of conditions) {
      if (!path.startsWith("./dist/")) {
        problems.push(`${subpath} ${condition}: ${path} is not in dist/`);
        continue;
      }
      const source = resolve(root, sourceOf(path));
      if (!source.endsWith(".ts") && !source.endsWith(".css"))
        problems.push(
          `${subpath} ${condition}: ${path} is neither compiled nor copied (scripts/copy-assets.mjs copies .css)`,
        );
      else if (!existsSync(source)) problems.push(`${subpath} ${condition}: ${path} has no source ${sourceOf(path)}`);
      else if (source.endsWith(".ts") && !built.has(source))
        problems.push(`${subpath} ${condition}: ${sourceOf(path)} is excluded from the build`);
    }
  }
  return problems;
}

test("every exports entry maps to a source file the build compiles or copies, types first", () => {
  expect(unbuiltExports()).toEqual([]);
});

test("the published package ships every docs page and the changelog, but no specs or images", () => {
  const paths = packedPaths();
  const docs = readdirSync(join(root, "docs")).filter((name) => name.endsWith(".md"));
  expect(docs).toContain("adopting.md");
  expect(docs).toContain("chrome.md");
  for (const name of docs) expect(paths).toContain(`docs/${name}`);
  expect(paths).toContain("CHANGELOG.md");
  expect(paths.filter((path) => /^docs\/(specs|images)\//.test(path))).toEqual([]);
}, 60_000);
