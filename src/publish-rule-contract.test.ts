import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

interface JsonReport {
  testResults: { assertionResults: { fullName: string; status: string }[] }[];
}

test("the contract's publish-rule cases fail a store that skips the check, and only those", () => {
  const directory = mkdtempSync(join(tmpdir(), "yl-publish-rule-"));
  const outputFile = join(directory, "report.json");
  try {
    spawnSync(
      "npx",
      ["vitest", "run", "src/publish-rule-skipped.test.ts", "--reporter=json", `--outputFile=${outputFile}`],
      { cwd: root, encoding: "utf8", env: { ...process.env, YL_SKIP_RULE_CHECK: "1" }, stdio: "ignore" },
    );
    const report = JSON.parse(readFileSync(outputFile, "utf8")) as JsonReport;
    const results = report.testResults.flatMap((file) => file.assertionResults);
    const failed = results.filter((result) => result.status === "failed").map((result) => result.fullName);
    expect(results.length).toBeGreaterThan(100);
    expect(failed.filter((name) => !name.includes("publish rule (#84)"))).toEqual([]);
    for (const name of ["publish refuses", "publish with at refuses", "publishPaths refuses", "publishDue rule fails"])
      expect(failed.some((failure) => failure.includes(name))).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 120_000);
