import { z } from "zod";
/** Every wire type and constant, so server code can import the whole contract from one module. */
export * from "./wire-types.ts";
/** Body of `field`: one value written at `path` of the draft. */
export declare const FieldRequestSchema: z.ZodObject<{
    key: z.ZodString;
    path: z.ZodString;
    value: z.ZodUnknown;
    expectedVersion: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
/** Body of `field`, as parsed. */
export type FieldRequest = z.infer<typeof FieldRequestSchema>;
/** Body of `fields`: one to `MAX_WRITE_PATHS` entries written at once, validated once. */
export declare const FieldsRequestSchema: z.ZodObject<{
    key: z.ZodString;
    entries: z.ZodArray<z.ZodObject<{
        path: z.ZodString;
        value: z.ZodUnknown & z.ZodType<{} | null, unknown, z.core.$ZodTypeInternals<{} | null, unknown>>;
    }, z.core.$strip>>;
    expectedVersion: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
/** Body of `fields`, as parsed. */
export type FieldsRequest = z.infer<typeof FieldsRequestSchema>;
/** Body of `array`: one `ArrayOp` on the array at `path` of the draft. */
export declare const ArrayRequestSchema: z.ZodObject<{
    key: z.ZodString;
    path: z.ZodString;
    op: z.ZodDiscriminatedUnion<[z.ZodObject<{
        kind: z.ZodLiteral<"insert">;
        index: z.ZodNumber;
        value: z.ZodUnknown;
    }, z.core.$strip>, z.ZodObject<{
        kind: z.ZodLiteral<"move">;
        from: z.ZodNumber;
        to: z.ZodNumber;
    }, z.core.$strip>, z.ZodObject<{
        kind: z.ZodLiteral<"remove">;
        index: z.ZodNumber;
    }, z.core.$strip>], "kind">;
    expectedVersion: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
/** Body of `array`, as parsed. */
export type ArrayRequest = z.infer<typeof ArrayRequestSchema>;
/** Body of `retire` and `restore`. */
export declare const KeyRequestSchema: z.ZodObject<{
    key: z.ZodString;
    expectedVersion: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
/** Body of `retire` and `restore`, as parsed. */
export type KeyRequest = z.infer<typeof KeyRequestSchema>;
/** Body of `publish-check`: the document whose draft is checked against the publish rule. */
export declare const PublishCheckRequestSchema: z.ZodObject<{
    key: z.ZodString;
}, z.core.$strip>;
/** Body of `publish-check`, as parsed. */
export type PublishCheckRequest = z.infer<typeof PublishCheckRequestSchema>;
/** Body of `publish`. With `at`, the draft is scheduled instead of published now. */
export declare const PublishRequestSchema: z.ZodObject<{
    key: z.ZodString;
    at: z.ZodOptional<z.ZodISODateTime>;
    expectedVersion: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
/** Body of `publish`, as parsed. */
export type PublishRequest = z.infer<typeof PublishRequestSchema>;
/**
 * Body of `publish-paths`: one to `MAX_PUBLISH_PATHS` entries, each a path with an optional value. The path is checked
 * as the `field` route checks it (a string, parsed by the store); an entry without `value` takes the draft's.
 */
export declare const PublishPathsRequestSchema: z.ZodObject<{
    key: z.ZodString;
    entries: z.ZodArray<z.ZodObject<{
        path: z.ZodString;
        value: z.ZodOptional<z.ZodUnknown>;
    }, z.core.$strip>>;
    expectedVersion: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
/** Body of `publish-paths`, as parsed. */
export type PublishPathsRequest = z.infer<typeof PublishPathsRequestSchema>;
/** Body of `unpublish`. */
export declare const UnpublishRequestSchema: z.ZodObject<{
    key: z.ZodString;
    expectedVersion: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
/** Body of `unpublish`, as parsed. */
export type UnpublishRequest = z.infer<typeof UnpublishRequestSchema>;
/** Body of `discard`. */
export declare const DiscardRequestSchema: z.ZodObject<{
    key: z.ZodString;
    expectedVersion: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
/** Body of `discard`, as parsed. */
export type DiscardRequest = z.infer<typeof DiscardRequestSchema>;
/** Body of `restore-revision`: copies that revision's payload into the draft. */
export declare const RestoreRevisionRequestSchema: z.ZodObject<{
    key: z.ZodString;
    revisionId: z.ZodNumber;
    expectedVersion: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
/** Body of `restore-revision`, as parsed. */
export type RestoreRevisionRequest = z.infer<typeof RestoreRevisionRequestSchema>;
/**
 * Body of `publish-due`: an empty object. The store's clock decides what is due; a caller can't move it. Unknown fields,
 * a `now` included, are dropped like on every other body.
 */
export declare const PublishDueRequestSchema: z.ZodObject<{}, z.core.$strip>;
/** Body of `publish-due`, as parsed. */
export type PublishDueRequest = z.infer<typeof PublishDueRequestSchema>;
/** Body of `rename`: the document's key and its new slug. */
export declare const RenameRequestSchema: z.ZodObject<{
    key: z.ZodString;
    slug: z.ZodString;
    expectedVersion: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
/** Body of `rename`, as parsed. */
export type RenameRequest = z.infer<typeof RenameRequestSchema>;
/** Body of `create`: the document type, its slug and its first payload. */
export declare const CreateRequestSchema: z.ZodObject<{
    type: z.ZodString;
    slug: z.ZodString;
    payload: z.ZodUnknown;
}, z.core.$strip>;
/** Body of `create`, as parsed. */
export type CreateRequest = z.infer<typeof CreateRequestSchema>;
/** Query of `GET documents`: `keys` is a comma-separated list. */
export declare const DocumentsQuerySchema: z.ZodObject<{
    keys: z.ZodString;
}, z.core.$strip>;
/** Query of `GET revisions`. */
export declare const RevisionsQuerySchema: z.ZodObject<{
    key: z.ZodString;
}, z.core.$strip>;
/** Query of `GET document`. */
export declare const DocumentQuerySchema: z.ZodObject<{
    key: z.ZodString;
}, z.core.$strip>;
/** Query of `POST media`: the field the upload is for. */
export declare const MediaFieldQuerySchema: z.ZodObject<{
    key: z.ZodString;
    path: z.ZodString;
}, z.core.$strip>;
/** Query of `GET media-job` and `DELETE media-job`. */
export declare const MediaJobQuerySchema: z.ZodObject<{
    key: z.ZodString;
    path: z.ZodString;
    job: z.ZodString;
}, z.core.$strip>;
/** Query of `GET media`: the document whose `canEdit` gates it. The ids are repeated `id` params, read apart. */
export declare const MediaQuerySchema: z.ZodObject<{
    key: z.ZodString;
}, z.core.$strip>;
//# sourceMappingURL=wire.d.ts.map