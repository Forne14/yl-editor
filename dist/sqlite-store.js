import { z } from "zod";
import { SLUG } from "./keys.js";
import { isDeepStrictEqual } from "node:util";
import { applyArrayOp, applyWrites, assignResolved, getAt, parsePath, pathsOverlap, resolveSegments, setAt, } from "./path.js";
import { publishIssues } from "./publish-rule.js";
import { ArrayOpSchema, ConflictError, ContentValidationError, DocumentNotFoundError, DocumentStateError, PathError, PublishRuleError, RevisionSchema, SlugError, } from "./types.js";
const SLUG_LIST = z.array(z.string());
/** Parses a JSON text column; a malformed value throws an error naming the document and column. */
function parseColumn(key, column, raw, schema) {
    let json;
    try {
        json = JSON.parse(raw);
    }
    catch {
        throw new ContentValidationError(key, [
            { code: "custom", path: [column], message: `column ${column} is not valid JSON` },
        ]);
    }
    const result = schema.safeParse(json);
    if (!result.success)
        throw new ContentValidationError(key, result.error.issues.map((issue) => ({ ...issue, path: [column, ...issue.path] })));
    return result.data;
}
/** Keys already reported by the default `onReadIssue`, so a bad row warns once per process rather than per request. */
const warnedKeys = new Set();
function warnOnce(key, issues) {
    if (warnedKeys.has(key))
        return;
    warnedKeys.add(key);
    console.warn(`[yl-editor] ${key} no longer matches its schema and is served as stored: ${issues.map((issue) => issue.message).join("; ")}`);
}
/** The filter for a document `publishDue` should promote; takes the cutoff as its one parameter. */
const DUE = "scheduled_at IS NOT NULL AND scheduled_at <= ? AND retired_at IS NULL AND draft_payload IS NOT NULL";
/** Result codes, primary or extended, about the database as a whole rather than the statement that hit them. */
const DATABASE_FAILURE_CODE = /^SQLITE_(?:BUSY|LOCKED|IOERR|CORRUPT|FULL|NOTADB|READONLY|CANTOPEN)(?:_|$)/;
/** By name: the store only imports better-sqlite3's types, the host owns the module. */
const isDatabaseFailure = (error) => error instanceof Error &&
    error.name === "SqliteError" &&
    "code" in error &&
    typeof error.code === "string" &&
    DATABASE_FAILURE_CODE.test(error.code);
const warnPublishFailure = (key, error) => {
    const outcome = error instanceof PublishRuleError ? "failed its publish rule and is no longer scheduled" : "stays scheduled";
    console.warn(`[yl-editor] ${key} could not be published and ${outcome}: ${error instanceof Error ? error.message : String(error)}`);
};
/**
 * The shipped ContentStore on better-sqlite3. The interface is async; the SQLite calls stay synchronous underneath
 * and each method simply resolves. Every mutation reads, checks and writes inside one transaction, begun `IMMEDIATE`.
 *
 * You need to apply the SQL files in `migrations/` yourself and set `foreign_keys = ON` first. The package never runs
 * migrations.
 *
 * @example
 * ```ts
 * import Database from "better-sqlite3";
 * import { createSqliteContentStore } from "@yl/editor/sqlite";
 *
 * const db = new Database("content.db");
 * db.pragma("foreign_keys = ON");
 * // ...apply each file in migrations/ with db.exec(), in name order
 * export const store = createSqliteContentStore(db, registry);
 * ```
 * @see docs/adopting.md → The shipped SQLite store
 */
export function createSqliteContentStore(db, registry, options = {}, ...extra) {
    // The pre-1.0 shape took options fourth: read now, that argument would be dropped without a word.
    if (extra.length > 0)
        throw new TypeError("createSqliteContentStore: takes (db, registry, { clock, onReadIssue }); a fourth argument is the pre-1.0 shape");
    // The pre-1.0 third argument was the clock: read as options it would be ignored, so it is refused.
    if (typeof options === "function")
        throw new TypeError("createSqliteContentStore: pass the clock as { clock } in the options object, not as a function");
    const clock = options.clock ?? (() => new Date());
    const onReadIssue = options.onReadIssue ?? warnOnce;
    const now = () => clock().toISOString();
    const entryFor = (type, key = type) => {
        const entry = registry.entry(type);
        if (!entry)
            throw new ContentValidationError(key, [{ code: "custom", path: [], message: `Unknown document type ${type}` }]);
        return entry;
    };
    const validate = (key, type, payload) => {
        const result = entryFor(type, key).schema.safeParse(payload);
        if (!result.success)
            throw new ContentValidationError(key, result.error.issues);
        return result.data;
    };
    /** The publish rule on the payload that would go live: refuses with `PublishRuleError`, never writes. See publish-rule.ts. */
    const requirePublishable = (key, type, payload) => {
        const issues = publishIssues(entryFor(type, key), payload);
        if (issues.length > 0)
            throw new PublishRuleError(key, issues);
    };
    const currentVersion = (type, key) => entryFor(type, key).version ?? 1;
    /** Brings a stored payload up to the entry's version; a no-op when current or when the entry has no `migrate`. */
    const migrated = (row, payload) => {
        const entry = entryFor(row.type, row.key);
        if (row.payload_version >= (entry.version ?? 1) || !entry.migrate)
            return payload;
        return entry.migrate(row.payload_version, payload);
    };
    const rowByKey = (key) => db.prepare("SELECT * FROM documents WHERE key = ?").get(key);
    const requireRow = (key) => {
        const row = rowByKey(key);
        if (!row)
            throw new DocumentNotFoundError(key);
        return row;
    };
    /** A payload column as an unvalidated read returns it: migrated where that works, as stored where it does not. */
    const asStored = (row, raw) => {
        let stored;
        try {
            stored = JSON.parse(raw);
        }
        catch {
            return raw;
        }
        try {
            return migrated(row, stored);
        }
        catch {
            return stored;
        }
    };
    const toDoc = (row, draft, unvalidated = false) => {
        const raw = draft ? (row.draft_payload ?? row.published_payload) : row.published_payload;
        if (raw === null)
            return null;
        const isDraftPayload = draft && row.draft_payload !== null;
        const column = isDraftPayload ? "draft_payload" : "published_payload";
        const stored = unvalidated ? asStored(row, raw) : migrated(row, parseColumn(row.key, column, raw, z.unknown()));
        let payload;
        if (unvalidated)
            payload = stored;
        else if (draft)
            payload = validate(row.key, row.type, stored);
        else {
            const result = entryFor(row.type, row.key).schema.safeParse(stored);
            if (result.success)
                payload = result.data;
            else {
                onReadIssue(row.key, result.error.issues);
                payload = stored;
            }
        }
        return {
            id: row.id,
            key: row.key,
            type: row.type,
            slug: row.slug,
            payload,
            isDraft: draft && row.draft_payload !== null,
            publishedAt: row.published_at,
            draftUpdatedAt: row.draft_updated_at,
            previousSlugs: parseColumn(row.key, "previous_slugs", row.previous_slugs, SLUG_LIST),
            retiredAt: row.retired_at,
            version: row.version,
            scheduledAt: row.scheduled_at,
        };
    };
    const mustDoc = (key, draft = true, unvalidated = false) => {
        const doc = toDoc(requireRow(key), draft, unvalidated);
        if (!doc)
            throw new DocumentNotFoundError(key);
        return doc;
    };
    /**
     * The draft view after a write that moved stored payloads without validating them (`unpublish`, `discardDraft`,
     * `retire`, `restore`, `rename`). These must work on a document whose payload fails its schema, so a payload that
     * cannot be validated is returned as stored rather than rolling the write back.
     */
    const settledDoc = (key) => {
        try {
            return mustDoc(key);
        }
        catch {
            return mustDoc(key, true, true);
        }
    };
    /** The payload text a lifecycle revision records: published if present, else the draft. */
    const livePayload = (row) => {
        const raw = row.published_payload ?? row.draft_payload;
        if (raw === null)
            throw new DocumentStateError(`Document ${row.key} has no payload`);
        return raw;
    };
    const currentPayload = (row) => {
        const hasDraft = row.draft_payload !== null;
        return migrated(row, parseColumn(row.key, hasDraft ? "draft_payload" : "published_payload", (row.draft_payload ?? row.published_payload), z.unknown()));
    };
    /**
     * The one revision insert. `payloadVersion` is the registry version the payload was written under: see the revision
     * version invariants above `restoreRevision`.
     */
    const addRevision = (row, action, payload, payloadVersion, context) => db
        .prepare("INSERT INTO revisions (document_id, action, slug, payload, created_at, actor, payload_version) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(row.id, action, row.slug, payload, now(), context.actor ?? null, payloadVersion);
    /** Validates the draft and moves it to published, clearing any schedule; writes the `publish` revision. */
    const promote = (row, context) => {
        if (row.draft_payload === null)
            throw new DocumentStateError(`Document ${row.key} has no draft to publish`);
        const checked = validate(row.key, row.type, migrated(row, parseColumn(row.key, "draft_payload", row.draft_payload, z.unknown())));
        requirePublishable(row.key, row.type, checked);
        const valid = JSON.stringify(checked);
        db.prepare("UPDATE documents SET published_payload = ?, draft_payload = NULL, draft_updated_at = NULL, payload_version = ?, published_at = ?, scheduled_at = NULL, version = version + 1 WHERE id = ?").run(valid, currentVersion(row.type, row.key), now(), row.id);
        addRevision(row, "publish", valid, currentVersion(row.type, row.key), context);
        return mustDoc(row.key, false);
    };
    const normalizeAt = (at) => {
        const time = Date.parse(at);
        if (Number.isNaN(time))
            throw new DocumentStateError(`Invalid schedule time ${JSON.stringify(at)}: use an ISO string`);
        return new Date(time).toISOString();
    };
    const requireSlug = (slug) => {
        if (!SLUG.test(slug))
            throw new SlugError(slug);
    };
    /**
     * Every transaction of this store starts here, as `IMMEDIATE`: it takes the write lock before its first read, so
     * `busy_timeout` applies. A deferred one that reads first is refused at once (`SQLITE_BUSY_SNAPSHOT`) when another
     * connection has committed in between (#109).
     */
    const writeTransaction = (work) => db.transaction(work).immediate();
    /**
     * Runs one mutation inside a transaction: loads the row, refuses a stale `expectedVersion` before anything is
     * written, then hands the row to the work. Every UPDATE the work issues bumps `version` itself.
     */
    const mutate = (key, context, work) => writeTransaction(() => {
        const row = requireRow(key);
        if (context.expectedVersion !== undefined && context.expectedVersion !== row.version)
            throw new ConflictError(key, context.expectedVersion, row.version);
        return work(row);
    });
    /** The published column at the entry's current version; undefined when there is none or it cannot be brought there. */
    const migratedPublished = (row) => {
        if (row.published_payload === null)
            return undefined;
        try {
            return JSON.stringify(migrated(row, JSON.parse(row.published_payload)));
        }
        catch {
            return undefined;
        }
    };
    /*
     * Schedule and discard invariants (#31, H1 and F1):
     * - `scheduled_at` is set only by `publish` with `at`, on a validated draft. Every draft write (`writeField`,
     *   `writeFields`, `arrayOp`, `restoreRevision`, all through `writeDraft`) clears it in the same statement: a schedule approves the
     *   draft as it was, so an edit after it never goes live at fire time without a new publish decision.
     * - A `PublishRuleError` in `publishDue` clears it too (version bump, no revision) and is reported once; the full
     *   publish-rule policy is at the top of publish-rule.ts.
     * - `promote`, `unpublish` and `discardDraft` clear it too, so a document is scheduled only while the scheduled draft
     *   is still the one stored.
     * - `discardDraft` with no published payload deletes the row, and its revisions go with it (ON DELETE CASCADE),
     *   whether or not it has any. Whether the caller may delete history is not the store's question: the `discard`
     *   handler asks `canPublish` before a discard that would. With a published payload it drops the draft and keeps the
     *   row and its revisions.
     */
    /*
     * `writeFields` invariants (#87, policy S1 to S8 in docs/specs/2026-12-87-write-fields-policy.md):
     * - Claim: one `mutate` transaction. The row read, the `expectedVersion` check, `applyWrites` over the base payload,
     *   the single validation and the write (`writeDraft`) are atomic. Any refusal throws before the first write.
     * - Base: the draft when there is one, else the published payload, migrated (`currentPayload`). A retired document
     *   can be written, as with `writeField`. An unknown key is `DocumentNotFoundError`.
     * - Validated once: `applyWrites` first (list shape, then each path against the base as it was before the call),
     *   then `writeDraft` validates the whole result. A draft that already failed its schema is validated like any other
     *   result, so one call can repair several places and a call that leaves one broken is refused.
     * - Counters: `writeDraft` stamps `payload_version`, migrates the published column in the same statement (or leaves it
     *   as stored when it cannot be migrated), clears `scheduled_at`, bumps `version` by one and sets `draft_updated_at`,
     *   even when every value equals the current one. No revision is written; `publishSchema` is never checked.
     * - Refusal order: `DocumentNotFoundError`, `ConflictError`, `PathError`, `ContentValidationError`. A base that can't be
     *   read behaves as in `writeField`: invalid JSON is `ContentValidationError`, a throwing `migrate` passes its error on.
     * - `writeField` keeps its own `setAt` call, so its messages stay as documented and it still takes `undefined` (Q1:
     *   it removes an optional key); both go through `writeDraft`. Only `writeFields` and `applyWrites` refuse `undefined`.
     * - Bounds: no retry, cache or timer. Work is linear in entries times path length (overlap check: entries squared; the
     *   route caps entries at `MAX_WRITE_PATHS`).
     */
    /*
     * `publishPaths` invariants (#82, review rounds 1 and 2 of PR #88):
     * - Claim: one `mutate` transaction. The row read, every check and every write are atomic. A refusal (empty list, a
     *   bad, duplicate or nested path, a path the published payload or an existing draft cannot take, an index step that
     *   does not land on same-`_key` items in the two payloads, a never-published document, a no-value entry with no
     *   draft or whose draft value is undefined, a stored payload that can't be read or migrated, a published result
     *   failing the schema, a valid draft made invalid, a stale version) throws before the first write, so it writes
     *   nothing.
     * - Resolve first (#87 A4): each entry's path is resolved against the published payload, and against the draft for a
     *   value entry, as they were before any write. Every `_key` step is an index there, so one entry rewriting a `_key`
     *   cannot redirect another entry's path, and every path refusal comes before the first write.
     * - What goes live: the published payload, migrated, with each entry's value set at its path, validated as a whole.
     *   A value is the entry's own, or else the draft's value at the path. Nothing else of the draft goes live.
     * - Same item (ruling 1 of round 2): with a draft, every entry's path, with or without a value, is walked in the
     *   published payload and the draft. Every index step lands, on both sides, on an object carrying `_key`, and the two
     *   keys are equal; an unkeyed element, a key on one side only, a missing element or differing keys throw `PathError`.
     *   With no draft, index steps resolve against the published payload alone. `_key` steps match by key on each side.
     * - The draft holds what went live: with a draft, a value entry is also set in it, and a path the draft cannot take
     *   is a `PathError`. Rulings 3 and 5 keep the schedule because the draft already matches the published paths; a
     *   draft that did not would undo them when the schedule fires.
     * - Draft validation: the draft written is validated only when it passed its schema before the call (a valid draft
     *   made invalid is `ContentValidationError`). A draft that already failed is stored with the values set, unvalidated:
     *   the kill switch must work around it.
     * - Counters: one version bump, `publishedAt` set, `payload_version` current, one `publish` revision holding what went
     *   live, with `context.actor`. `draft_updated_at` moves only if the draft changed.
     * - Reset: the draft is dropped, with `scheduled_at`, when it deep-equals the new published payload (structurally,
     *   not as text). Otherwise it stays and `scheduled_at` is KEPT. This is the one draft-touching write that does not
     *   clear the schedule.
     * - Return: the published view (`isDraft: false`), as `publish` returns. It never carries draft content, so the
     *   handler's `{ document }` and its `publish` change carry only what went live.
     * - Bounds: no retry, cache or background step. Work is linear in entries times path length; the route caps entries
     *   at `MAX_PUBLISH_PATHS`.
     */
    const hasOwnKey = (node) => typeof node === "object" && node !== null && !Array.isArray(node) && Object.hasOwn(node, "_key");
    /**
     * Throws `PathError` unless every index step of `segments` lands on items carrying the same `_key` in the published
     * payload and the draft. An index alone can't tell an item moved, removed or inserted, so without keys on both sides
     * it could name one item live and another in the draft. A missing non-index step is left to `setAt`/`getAt`.
     */
    const requireSameItems = (published, draft, segments) => {
        let live = published;
        let pending = draft;
        for (const segment of segments) {
            live = getAt(live, [segment]);
            pending = getAt(pending, [segment]);
            if (typeof segment === "number") {
                if (!hasOwnKey(live) || !hasOwnKey(pending) || live._key !== pending._key)
                    throw new PathError(`publishPaths: index ${segment} must land on items with the same _key in the published payload and the draft; publish the whole array or use a [_key=…] path`);
            }
            else if (live === undefined || pending === undefined)
                return;
        }
    };
    /**
     * Persists a draft under the entry's current version and clears any schedule. One `payload_version` covers both columns, so a stale
     * published payload is migrated in the same statement; otherwise it would be misread as current. A published payload
     * that cannot be migrated must not refuse a valid draft, so the statement leaves that column out: naming it would run
     * its CHECK on what is already stored.
     */
    const writeDraft = (row, payload) => {
        const valid = validate(row.key, row.type, payload);
        const published = migratedPublished(row);
        db.prepare(`UPDATE documents SET draft_payload = ?, ${published === undefined ? "" : "published_payload = ?, "}payload_version = ?, draft_updated_at = ?, scheduled_at = NULL, version = version + 1 WHERE id = ?`).run(JSON.stringify(valid), ...(published === undefined ? [] : [published]), currentVersion(row.type, row.key), now(), row.id);
        return valid;
    };
    return {
        async create(type, slug, payload) {
            const { collection } = entryFor(type);
            requireSlug(slug);
            const key = `${collection}/${slug}`;
            return writeTransaction(() => {
                if (rowByKey(key))
                    throw new DocumentStateError(`Document ${key} already exists`);
                const valid = validate(key, type, payload);
                const createdAt = now();
                db.prepare("INSERT INTO documents (key, type, slug, draft_payload, draft_updated_at, created_at, version, payload_version) VALUES (?, ?, ?, ?, ?, ?, 1, ?)").run(key, type, slug, JSON.stringify(valid), createdAt, createdAt, entryFor(type).version ?? 1);
                return mustDoc(key);
            });
        },
        async get(key, opts = {}) {
            const row = rowByKey(key);
            if (!row)
                return null;
            if (row.retired_at && !opts.includeRetired)
                return null;
            return toDoc(row, opts.draft ?? false, opts.unvalidated ?? false);
        },
        async list(type, opts = {}) {
            const rows = db.prepare("SELECT * FROM documents WHERE type = ? ORDER BY key").all(type);
            return rows
                .filter((row) => opts.includeRetired || !row.retired_at)
                .map((row) => toDoc(row, opts.draft ?? false, opts.unvalidated ?? false))
                .filter((doc) => doc !== null);
        },
        async writeField(key, path, value, context = {}) {
            return mutate(key, context, (row) => {
                writeDraft(row, setAt(currentPayload(row), parsePath(path), value));
                return mustDoc(key);
            });
        },
        async writeFields(key, entries, context = {}) {
            return mutate(key, context, (row) => {
                writeDraft(row, applyWrites(currentPayload(row), entries));
                return mustDoc(key);
            });
        },
        async arrayOp(key, path, rawOp, context = {}) {
            const parsed = ArrayOpSchema.safeParse(rawOp);
            if (!parsed.success)
                throw new PathError(`Invalid array operation: ${parsed.error.message}`);
            const op = parsed.data;
            return mutate(key, context, (row) => {
                writeDraft(row, applyArrayOp(currentPayload(row), parsePath(path), op));
                return mustDoc(key);
            });
        },
        async publish(key, context = {}) {
            const at = context.at === undefined ? undefined : normalizeAt(context.at);
            return mutate(key, context, (row) => {
                if (row.draft_payload === null)
                    throw new DocumentStateError(`Document ${key} has no draft to publish`);
                if (at !== undefined) {
                    requirePublishable(key, row.type, validate(key, row.type, migrated(row, parseColumn(key, "draft_payload", row.draft_payload, z.unknown()))));
                    db.prepare("UPDATE documents SET scheduled_at = ?, version = version + 1 WHERE id = ?").run(at, row.id);
                    return mustDoc(key);
                }
                return promote(row, context);
            });
        },
        async publishPaths(key, entries, context = {}) {
            if (entries.length === 0)
                throw new PathError("publishPaths needs at least one entry");
            // A value key holding undefined is a caller bug, not "take the draft's": refuse it rather than publish the draft.
            if (entries.some((entry) => Object.hasOwn(entry, "value") && entry.value === undefined))
                throw new PathError("publishPaths: an entry's value is undefined; leave the key out to take the draft's value");
            const parsed = entries.map((entry) => ({
                segments: parsePath(entry.path),
                value: entry.value,
                hasValue: entry.value !== undefined,
            }));
            parsed.forEach((entry, index) => parsed.slice(index + 1).forEach((other) => {
                if (pathsOverlap(entry.segments, other.segments))
                    throw new PathError("publishPaths paths must not repeat or contain one another");
            }));
            return mutate(key, context, (row) => {
                if (row.published_payload === null)
                    throw new DocumentStateError(`Document ${key} is not published: use publish`);
                const draftColumn = row.draft_payload;
                if (draftColumn === null && parsed.some((entry) => !entry.hasValue))
                    throw new DocumentStateError(`Document ${key} has no draft to take a value from`);
                const published = migrated(row, parseColumn(key, "published_payload", row.published_payload, z.unknown()));
                const draft = draftColumn === null ? undefined : migrated(row, parseColumn(key, "draft_payload", draftColumn, z.unknown()));
                if (draftColumn !== null)
                    for (const { segments } of parsed)
                        requireSameItems(published, draft, segments);
                // Resolve first (#87 A4): every path against the payload as it was, so one entry rewriting a `_key` cannot
                // redirect another's path, and every path refusal comes before the first write.
                const liveAt = parsed.map(({ segments }) => resolveSegments(published, segments));
                const draftAt = parsed.map(({ segments, hasValue }) => hasValue && draftColumn !== null ? resolveSegments(draft, segments) : undefined);
                const nextPublished = structuredClone(published);
                const nextDraft = structuredClone(draft);
                parsed.forEach(({ segments, value, hasValue }, index) => {
                    const live = hasValue ? value : getAt(draft, segments);
                    if (live === undefined)
                        throw new PathError("publishPaths: no value in the draft at the path");
                    assignResolved(nextPublished, liveAt[index] ?? [], live);
                    const at = draftAt[index];
                    if (at !== undefined)
                        assignResolved(nextDraft, at, live);
                });
                const validPublished = validate(key, row.type, nextPublished);
                requirePublishable(key, row.type, validPublished);
                let settledDraft;
                if (draftColumn !== null) {
                    const { schema } = entryFor(row.type, key);
                    const checked = schema.safeParse(nextDraft);
                    if (checked.success)
                        settledDraft = checked.data;
                    // A draft that already failed its schema is stored as it is, values set: the kill switch must work around it.
                    else if (schema.safeParse(draft).success)
                        throw new ContentValidationError(key, checked.error.issues);
                    else
                        settledDraft = nextDraft;
                }
                const dropped = draftColumn !== null && isDeepStrictEqual(settledDraft, validPublished);
                const sets = ["published_payload = ?", "payload_version = ?", "published_at = ?", "version = version + 1"];
                const args = [JSON.stringify(validPublished), currentVersion(row.type, key), now()];
                if (dropped)
                    sets.push("draft_payload = NULL", "draft_updated_at = NULL", "scheduled_at = NULL");
                else if (draftColumn !== null) {
                    sets.push("draft_payload = ?", "draft_updated_at = ?");
                    args.push(JSON.stringify(settledDraft), isDeepStrictEqual(nextDraft, draft) ? row.draft_updated_at : now());
                }
                db.prepare(`UPDATE documents SET ${sets.join(", ")} WHERE id = ?`).run(...args, row.id);
                addRevision(row, "publish", JSON.stringify(validPublished), currentVersion(row.type, key), context);
                return mustDoc(key, false);
            });
        },
        async publishDue(at, context = {}) {
            const cutoff = at === undefined ? now() : normalizeAt(at);
            const report = (key, error) => {
                try {
                    (context.onFailure ?? warnPublishFailure)(key, error);
                }
                catch (hookError) {
                    // A broken hook must not lose the documents already published in this run.
                    warnPublishFailure(key, hookError);
                }
            };
            const due = db
                .prepare(`SELECT id, key FROM documents WHERE ${DUE} ORDER BY scheduled_at, id`)
                .all(cutoff);
            const published = [];
            for (const [index, { id, key }] of due.entries()) {
                try {
                    const document = writeTransaction(() => {
                        // Re-checked: anything could have changed the row since the query above, or since an earlier promotion.
                        const row = db
                            .prepare(`SELECT * FROM documents WHERE id = ? AND ${DUE}`)
                            .get(id, cutoff);
                        if (!row)
                            return null;
                        try {
                            return promote(row, { actor: context.actor });
                        }
                        catch (error) {
                            if (!(error instanceof PublishRuleError))
                                throw error;
                            // promote checks before it writes, so nothing is half done. No retry can pass before a draft write, and
                            // a draft write clears the schedule anyway: clear it now, so the failure is reported once.
                            db.prepare("UPDATE documents SET scheduled_at = NULL, version = version + 1 WHERE id = ?").run(id);
                            return error;
                        }
                    });
                    if (document instanceof PublishRuleError)
                        report(key, document);
                    else if (document)
                        published.push(document);
                }
                catch (error) {
                    report(key, error);
                    if (isDatabaseFailure(error)) {
                        // The database itself is failing, not this document, so trying the rest would only repeat it. They stay
                        // scheduled for the next run and are reported now, so the failures of a stopped run are complete.
                        for (const rest of due.slice(index + 1))
                            report(rest.key, error);
                        break;
                    }
                }
            }
            return published;
        },
        async unpublish(key, context = {}) {
            return mutate(key, context, (row) => {
                if (row.published_payload === null)
                    throw new DocumentStateError(`Document ${key} is not published`);
                const draft = row.draft_payload ?? row.published_payload;
                db.prepare("UPDATE documents SET draft_payload = ?, draft_updated_at = ?, published_payload = NULL, published_at = NULL, scheduled_at = NULL, version = version + 1 WHERE id = ?").run(draft, row.draft_payload === null ? now() : row.draft_updated_at, row.id);
                addRevision(row, "unpublish", row.published_payload, row.payload_version, context);
                return settledDoc(key);
            });
        },
        /*
         * Revision version invariants (#86, restore migrates old revisions):
         * - Every revision row goes through `addRevision`, which stamps `payload_version`, the registry version its payload
         *   was written under. `publish` (and `publishDue` through `promote`), `publishPaths` and `restore_revision` write a
         *   payload they just validated, so they stamp the entry's current version. `retire`, `restore`, `rename` and
         *   `unpublish` copy a stored column, so they stamp the document's `payload_version`.
         * - `NULL` means unknown: only migration 0005 leaves it, on revisions it cannot prove were written at version 1.
         * - `revisions()` returns every payload as stored, with its version; it never migrates.
         * - `restoreRevision` writes only after the payload is at the current version and valid. A known version behind the
         *   entry's runs `migrate(version, payload)` first; a `migrate` that throws passes its error on. An unknown version
         *   is validated as stored, never migrated (no guessing), and a failure is `DocumentStateError`. Every refusal
         *   throws inside the `mutate` transaction before the draft write, so it writes nothing.
         * - The contract's "restoreRevision and the revision's payload version (#86)" block proves each rule above for any
         *   store; only the 0005 backfill is tested in `sqlite-store.test.ts`.
         */
        async restoreRevision(key, revisionId, context = {}) {
            return mutate(key, context, (row) => {
                const revision = db
                    .prepare("SELECT payload, payload_version FROM revisions WHERE id = ? AND document_id = ?")
                    .get(revisionId, row.id);
                if (!revision)
                    throw new DocumentNotFoundError(key);
                const stored = parseColumn(key, "revisions.payload", revision.payload, z.unknown());
                const entry = entryFor(row.type, key);
                const version = currentVersion(row.type, key);
                let payload = stored;
                if (revision.payload_version === null) {
                    if (!entry.schema.safeParse(stored).success)
                        throw new DocumentStateError(`Document ${key}: revision predates version tracking and fails the current schema (revision ${revisionId})`);
                }
                else if (revision.payload_version < version && entry.migrate)
                    payload = entry.migrate(revision.payload_version, stored);
                const valid = writeDraft(row, payload);
                addRevision(row, "restore_revision", JSON.stringify(valid), version, context);
                return mustDoc(key);
            });
        },
        async discardDraft(key, context = {}) {
            return mutate(key, context, (row) => {
                if (row.published_payload === null) {
                    db.prepare("DELETE FROM documents WHERE id = ?").run(row.id);
                    return null;
                }
                db.prepare("UPDATE documents SET draft_payload = NULL, draft_updated_at = NULL, scheduled_at = NULL, version = version + 1 WHERE id = ?").run(row.id);
                return settledDoc(key);
            });
        },
        async retire(key, context = {}) {
            return mutate(key, context, (row) => {
                if (row.retired_at)
                    throw new DocumentStateError(`Document ${key} is already retired`);
                db.prepare("UPDATE documents SET retired_at = ?, version = version + 1 WHERE id = ?").run(now(), row.id);
                addRevision(row, "retire", livePayload(row), row.payload_version, context);
                return settledDoc(key);
            });
        },
        async restore(key, context = {}) {
            return mutate(key, context, (row) => {
                if (!row.retired_at)
                    throw new DocumentStateError(`Document ${key} is not retired`);
                db.prepare("UPDATE documents SET retired_at = NULL, version = version + 1 WHERE id = ?").run(row.id);
                addRevision(row, "restore", livePayload(row), row.payload_version, context);
                return settledDoc(key);
            });
        },
        async rename(key, newSlug, context = {}) {
            requireSlug(newSlug);
            return mutate(key, context, (row) => {
                const { collection } = entryFor(row.type, key);
                const newKey = `${collection}/${newSlug}`;
                if (rowByKey(newKey))
                    throw new DocumentStateError(`Document ${newKey} already exists`);
                const earlier = parseColumn(key, "previous_slugs", row.previous_slugs, SLUG_LIST);
                const previous = [...earlier.filter((slug) => slug !== newSlug && slug !== row.slug), row.slug];
                db.prepare("UPDATE documents SET key = ?, slug = ?, previous_slugs = ?, version = version + 1 WHERE id = ?").run(newKey, newSlug, JSON.stringify(previous), row.id);
                addRevision({ ...row, slug: newSlug }, "rename", livePayload(row), row.payload_version, context);
                return settledDoc(newKey);
            });
        },
        async revisions(key) {
            const row = requireRow(key);
            return db
                .prepare("SELECT id, action, slug, payload, created_at, actor, payload_version FROM revisions WHERE document_id = ? ORDER BY id")
                .all(row.id)
                .map((revision) => {
                const parsed = RevisionSchema.safeParse({
                    id: revision.id,
                    action: revision.action,
                    slug: revision.slug,
                    payload: parseColumn(key, "revisions.payload", revision.payload, z.unknown()),
                    createdAt: revision.created_at,
                    actor: revision.actor,
                    payloadVersion: revision.payload_version,
                });
                if (!parsed.success)
                    throw new Error(`Document ${key}: revision ${revision.id} is malformed: ${parsed.error.message}`);
                return parsed.data;
            });
        },
        async findByPreviousSlug(collection, slug) {
            const hit = db
                .prepare("SELECT d.key FROM documents d, json_each(d.previous_slugs) p WHERE substr(d.key, 1, length(?) + 1) = ? || '/' AND p.value = ? AND d.retired_at IS NULL ORDER BY d.id LIMIT 1")
                .get(collection, collection, slug);
            return hit?.key ?? null;
        },
    };
}
//# sourceMappingURL=sqlite-store.js.map