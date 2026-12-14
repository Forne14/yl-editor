import { describe, expect, test } from "vitest";
import { z } from "zod";
import { publishIssues, type RegistryEntry } from "./index.ts";

const base: RegistryEntry = { type: "note", collection: "notes", schema: z.object({ title: z.string() }) };
const withRule: RegistryEntry = {
  ...base,
  publishSchema: z.object({ title: z.string().min(3, "Title is too short"), cover: z.string("Add a cover") }),
};

describe("publishIssues", () => {
  test("an entry without publishSchema has no issues, whatever the payload", () => {
    expect(publishIssues(base, { title: "" })).toEqual([]);
  });
  test("a payload that passes the rule has no issues", () => {
    expect(publishIssues(withRule, { title: "Long enough", cover: "c.png" })).toEqual([]);
  });
  test("a payload that fails lists each issue with its path from the payload root and the host's message", () => {
    const issues = publishIssues(withRule, { title: "ab" });
    expect(issues.map((issue) => [issue.path, issue.message])).toEqual([
      [["title"], "Title is too short"],
      [["cover"], "Add a cover"],
    ]);
  });
  test("a refine-only rule is a z.any().superRefine", () => {
    const entry: RegistryEntry = {
      ...base,
      publishSchema: z.any().superRefine((_payload, context) => {
        context.addIssue({ code: "custom", path: ["a", 0], message: "no" });
      }),
    };
    expect(publishIssues(entry, {}).map((issue) => issue.path)).toEqual([["a", 0]]);
  });
});
