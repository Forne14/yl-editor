import { z } from "zod";
import { ArrayOpSchema, } from "../types.js";
import { MAX_PUBLISH_PATHS, MAX_WRITE_PATHS } from "./limits.js";
/** Every wire type and constant, so server code can import the whole contract from one module. */
export * from "./wire-types.js";
const key = z.string().min(1);
const expectedVersion = z.number().int().nonnegative().optional();
/** Body of `field`: one value written at `path` of the draft. */
export const FieldRequestSchema = z.object({ key, path: z.string(), value: z.unknown(), expectedVersion });
/** Body of `fields`: one to `MAX_WRITE_PATHS` entries written at once, validated once. */
export const FieldsRequestSchema = z.object({
    key,
    entries: z
        .array(z.object({
        path: z.string(),
        // `z.unknown()` accepts a missing key in some zod versions, so `undefined` is refused explicitly; `null` is legal.
        value: z.unknown().refine((value) => value !== undefined, "value is required"),
    }))
        .min(1)
        .max(MAX_WRITE_PATHS),
    expectedVersion,
});
/** Body of `array`: one `ArrayOp` on the array at `path` of the draft. */
export const ArrayRequestSchema = z.object({ key, path: z.string(), op: ArrayOpSchema, expectedVersion });
/** An ISO 8601 datetime with a `Z` or a numeric offset, as `publish.at` takes it. */
const isoDateTime = z.iso.datetime({ offset: true });
/** Body of `retire` and `restore`. */
export const KeyRequestSchema = z.object({ key, expectedVersion });
/** Body of `publish-check`: the document whose draft is checked against the publish rule. */
export const PublishCheckRequestSchema = z.object({ key });
/** Body of `publish`. With `at`, the draft is scheduled instead of published now. */
export const PublishRequestSchema = z.object({ key, at: isoDateTime.optional(), expectedVersion });
/**
 * Body of `publish-paths`: one to `MAX_PUBLISH_PATHS` entries, each a path with an optional value. The path is checked
 * as the `field` route checks it (a string, parsed by the store); an entry without `value` takes the draft's.
 */
export const PublishPathsRequestSchema = z.object({
    key,
    entries: z
        .array(z.object({ path: z.string(), value: z.unknown().optional() }))
        .min(1)
        .max(MAX_PUBLISH_PATHS),
    expectedVersion,
});
/** Body of `unpublish`. */
export const UnpublishRequestSchema = z.object({ key, expectedVersion });
/** Body of `discard`. */
export const DiscardRequestSchema = z.object({ key, expectedVersion });
/** Body of `restore-revision`: copies that revision's payload into the draft. */
export const RestoreRevisionRequestSchema = z.object({
    key,
    revisionId: z.number().int().nonnegative(),
    expectedVersion,
});
/**
 * Body of `publish-due`: an empty object. The store's clock decides what is due; a caller can't move it. Unknown fields,
 * a `now` included, are dropped like on every other body.
 */
export const PublishDueRequestSchema = z.object({});
/** Body of `rename`: the document's key and its new slug. */
export const RenameRequestSchema = z.object({ key, slug: z.string(), expectedVersion });
/** Body of `create`: the document type, its slug and its first payload. */
export const CreateRequestSchema = z.object({ type: z.string().min(1), slug: z.string(), payload: z.unknown() });
/** Query of `GET documents`: `keys` is a comma-separated list. */
export const DocumentsQuerySchema = z.object({ keys: z.string() });
/** Query of `GET revisions`. */
export const RevisionsQuerySchema = z.object({ key });
/** Query of `GET document`. */
export const DocumentQuerySchema = z.object({ key });
/** Query of `POST media`: the field the upload is for. */
export const MediaFieldQuerySchema = z.object({ key, path: z.string().min(1) });
/** Query of `GET media-job` and `DELETE media-job`. */
export const MediaJobQuerySchema = z.object({ key, path: z.string().min(1), job: z.string().min(1) });
/** Query of `GET media`: the document whose `canEdit` gates it. The ids are repeated `id` params, read apart. */
export const MediaQuerySchema = z.object({ key });
const wireMatchesCore = [true, true, true, true, true, true];
void wireMatchesCore;
//# sourceMappingURL=wire.js.map