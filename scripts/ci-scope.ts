// Decides whether the e2e job must run, from the list of files a change touches (one per line on stdin).
// Fail-safe: e2e is skipped only when EVERY file matches a pattern the demo site, the Playwright specs and their
// config never import or read. Any other file, an empty list or the "full" marker means e2e runs.
// Do not add `migrations/` (the demo applies it), `src/` code, `package*.json` or `.github/`.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SAFE: RegExp[] = [
  // Markdown anywhere but where the demo and the specs live.
  /^(?!examples\/|e2e\/).*\.md$/,
  /^docs\//,
  /^LICENSE$/,
  /^\.gitignore$/,
  /^\.prettierrc$/,
  /^\.prettierignore$/,
  /^eslint\.config\.js$/,
  /^vitest\.config\.ts$/,
  /^src\/.*\.test\.ts$/,
  /^src\/test-support\.ts$/,
  /^scripts\/release\.mjs$/,
  /^scripts\/release-notes\.mjs$/,
  /^scripts\/capture-theme\.ts$/,
  /^scripts\/ci-scope\.ts$/,
  /^scripts\/[^/]*\.test\.ts$/,
  /^\.claude\//,
];

export function scopeE2e(files: string[]): { e2e: boolean; reason: string } {
  const changed = files.map((file) => file.trim()).filter((file) => file !== "");
  if (changed.length === 0) return { e2e: true, reason: "no file list, so assuming a full run" };
  if (changed.includes("full")) return { e2e: true, reason: "full run requested (no usable base to diff against)" };
  const unsafe = changed.filter((file) => !SAFE.some((pattern) => pattern.test(file)));
  if (unsafe.length > 0) {
    const shown = unsafe.slice(0, 5).join(", ");
    const more = unsafe.length > 5 ? ` and ${unsafe.length - 5} more` : "";
    return { e2e: true, reason: `${unsafe.length} of ${changed.length} changed files can affect e2e: ${shown}${more}` };
  }
  return { e2e: false, reason: `all ${changed.length} changed files are docs, tests or tooling the demo never reads` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { e2e, reason } = scopeE2e(readFileSync(0, "utf8").split("\n"));
  console.log(`e2e=${e2e}`);
  console.log(`reason=${reason}`);
}
