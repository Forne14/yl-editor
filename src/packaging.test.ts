import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

test("the published package ships every docs page and the changelog, but no specs or images", () => {
  const paths = packedPaths();
  const docs = readdirSync(join(root, "docs")).filter((name) => name.endsWith(".md"));
  expect(docs).toContain("adopting.md");
  expect(docs).toContain("chrome.md");
  for (const name of docs) expect(paths).toContain(`docs/${name}`);
  expect(paths).toContain("CHANGELOG.md");
  expect(paths.filter((path) => /^docs\/(specs|images)\//.test(path))).toEqual([]);
}, 60_000);
