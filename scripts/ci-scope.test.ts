import { describe, expect, it } from "vitest";
import { scopeE2e } from "./ci-scope.ts";

describe("scopeE2e", () => {
  it("skips e2e for a docs-only change", () => {
    const result = scopeE2e(["README.md", "docs/chrome.md", "CHANGELOG.md", "docs/specs/artefacts/x.html"]);
    expect(result.e2e).toBe(false);
    expect(result.reason).not.toBe("");
  });

  it("skips e2e for a change to unit tests only", () => {
    expect(scopeE2e(["src/chrome/chrome.test.ts", "src/test-support.ts", "scripts/ci-scope.test.ts"]).e2e).toBe(false);
  });

  it("skips e2e for tooling files the demo never reads", () => {
    const files = ["eslint.config.js", "vitest.config.ts", ".prettierrc", ".gitignore", ".claude/settings.json"];
    expect(scopeE2e(files).e2e).toBe(false);
  });

  it("skips e2e for the release scripts, which only tag and write the tag message", () => {
    expect(scopeE2e(["scripts/release.mjs", "scripts/release-notes.mjs"]).e2e).toBe(false);
  });

  it.each([
    "src/chrome/x.ts",
    "migrations/0005.sql",
    ".github/workflows/verify.yml",
    "package-lock.json",
    "e2e/a.spec.ts",
    "examples/demo/server.ts",
    "mystery.config.ts",
    "src/chrome/x.test.ts.bak",
    "examples/demo/content.md",
    "e2e/notes.md",
  ])("runs e2e for %s", (file) => {
    const result = scopeE2e([file]);
    expect(result.e2e).toBe(true);
    expect(result.reason).toContain(file);
  });

  it("runs e2e for an empty list", () => {
    expect(scopeE2e([]).e2e).toBe(true);
  });

  it("runs e2e for the full marker", () => {
    expect(scopeE2e(["full"]).e2e).toBe(true);
  });

  it("runs e2e when one file in a docs change is not safe", () => {
    const result = scopeE2e(["docs/chrome.md", "src/chrome/fields.ts", "README.md"]);
    expect(result.e2e).toBe(true);
    expect(result.reason).toContain("src/chrome/fields.ts");
  });
});
