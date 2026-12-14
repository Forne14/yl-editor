// The publish rule: `RegistryEntry.publishSchema`, enforced by every store on every way a payload goes live.
//
// Failure policy (#84; rulings R1 to R5):
// - Refuses: `publish`, `publish({ at })` (at schedule time, so a doomed schedule is never stored), `publishPaths`
//   and `publishDue`, when the resulting live payload (the whole, migrated, schema-valid payload) fails
//   `publishSchema`. The refusal is a `PublishRuleError`, and it writes nothing.
// - Strict: a live document that already fails the rule is refused on every later publish until it passes.
// - Never checks: reads (`get`, `list`, unvalidated or not) and draft writes (`create`, `writeField`, `arrayOp`,
//   `restoreRevision`, `rename`, `unpublish`, `discardDraft`). A live document that fails the rule still serves and can
//   be edited.
// - `publishDue`: a rule failure clears that document's schedule (one version bump, no revision) and is reported once
//   through `onFailure`; it is never retried, because no retry can pass before a draft write, and a draft write clears
//   the schedule anyway. Any other failure keeps the old policy: stays scheduled, reported, retried next run.
// - Bound: the rule is parsed once per publish attempt (once per due document per run), synchronously.
import type { z } from "zod";
import type { RegistryEntry } from "./types.ts";

/**
 * The issues `entry.publishSchema` finds in `payload`, empty when the entry has no rule or the payload passes.
 * Custom stores call it in `publish`, `publish` with `at`, `publishPaths` and `publishDue` with the payload that would
 * go live, and throw `PublishRuleError` when it returns any. Pure: it reads nothing and writes nothing.
 */
export function publishIssues(entry: RegistryEntry, payload: unknown): z.core.$ZodIssue[] {
  const result = entry.publishSchema?.safeParse(payload);
  return result === undefined || result.success ? [] : result.error.issues;
}
