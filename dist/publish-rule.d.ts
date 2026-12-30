import type { z } from "zod";
import type { RegistryEntry } from "./types.ts";
/**
 * The issues `entry.publishSchema` finds in `payload`, empty when the entry has no rule or the payload passes.
 * Custom stores call it in `publish`, `publish` with `at`, `publishPaths` and `publishDue` with the payload that would
 * go live, and throw `PublishRuleError` when it returns any. Pure: it reads nothing and writes nothing.
 */
export declare function publishIssues(entry: RegistryEntry, payload: unknown): z.core.$ZodIssue[];
//# sourceMappingURL=publish-rule.d.ts.map