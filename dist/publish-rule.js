/**
 * The issues `entry.publishSchema` finds in `payload`, empty when the entry has no rule or the payload passes.
 * Custom stores call it in `publish`, `publish` with `at`, `publishPaths` and `publishDue` with the payload that would
 * go live, and throw `PublishRuleError` when it returns any. Pure: it reads nothing and writes nothing.
 */
export function publishIssues(entry, payload) {
    const result = entry.publishSchema?.safeParse(payload);
    return result === undefined || result.success ? [] : result.error.issues;
}
//# sourceMappingURL=publish-rule.js.map