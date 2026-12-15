import { z } from "zod";
import {
  ArrayOpSchema,
  type ArrayOp,
  type MediaFieldRef,
  type MediaRender,
  type Revision,
  type StoredDocument,
  type WriteEntry,
} from "../types.ts";
import { MAX_PUBLISH_PATHS, MAX_WRITE_PATHS } from "./limits.ts";
import type {
  WireArrayOp,
  WireDocument,
  WireMediaField,
  WireMediaRender,
  WireRevision,
  WireWriteEntry,
} from "./wire-types.ts";

/** Every wire type and constant, so server code can import the whole contract from one module. */
export * from "./wire-types.ts";

const key = z.string().min(1);
const expectedVersion = z.number().int().nonnegative().optional();

/** Body of `field`: one value written at `path` of the draft. */
export const FieldRequestSchema = z.object({ key, path: z.string(), value: z.unknown(), expectedVersion });
/** Body of `field`, as parsed. */
export type FieldRequest = z.infer<typeof FieldRequestSchema>;

/** Body of `fields`: one to `MAX_WRITE_PATHS` entries written at once, validated once. */
export const FieldsRequestSchema = z.object({
  key,
  entries: z
    .array(
      z.object({
        path: z.string(),
        // `z.unknown()` accepts a missing key in some zod versions, so `undefined` is refused explicitly; `null` is legal.
        value: z.unknown().refine((value) => value !== undefined, "value is required"),
      }),
    )
    .min(1)
    .max(MAX_WRITE_PATHS),
  expectedVersion,
});
/** Body of `fields`, as parsed. */
export type FieldsRequest = z.infer<typeof FieldsRequestSchema>;

/** Body of `array`: one `ArrayOp` on the array at `path` of the draft. */
export const ArrayRequestSchema = z.object({ key, path: z.string(), op: ArrayOpSchema, expectedVersion });
/** Body of `array`, as parsed. */
export type ArrayRequest = z.infer<typeof ArrayRequestSchema>;

/** An ISO 8601 datetime with a `Z` or a numeric offset, as `publish.at` takes it. */
const isoDateTime = z.iso.datetime({ offset: true });

/** Body of `retire` and `restore`. */
export const KeyRequestSchema = z.object({ key, expectedVersion });
/** Body of `retire` and `restore`, as parsed. */
export type KeyRequest = z.infer<typeof KeyRequestSchema>;

/** Body of `publish-check`: the document whose draft is checked against the publish rule. */
export const PublishCheckRequestSchema = z.object({ key });
/** Body of `publish-check`, as parsed. */
export type PublishCheckRequest = z.infer<typeof PublishCheckRequestSchema>;

/** Body of `publish`. With `at`, the draft is scheduled instead of published now. */
export const PublishRequestSchema = z.object({ key, at: isoDateTime.optional(), expectedVersion });
/** Body of `publish`, as parsed. */
export type PublishRequest = z.infer<typeof PublishRequestSchema>;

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
/** Body of `publish-paths`, as parsed. */
export type PublishPathsRequest = z.infer<typeof PublishPathsRequestSchema>;

/** Body of `unpublish`. */
export const UnpublishRequestSchema = z.object({ key, expectedVersion });
/** Body of `unpublish`, as parsed. */
export type UnpublishRequest = z.infer<typeof UnpublishRequestSchema>;

/** Body of `discard`. */
export const DiscardRequestSchema = z.object({ key, expectedVersion });
/** Body of `discard`, as parsed. */
export type DiscardRequest = z.infer<typeof DiscardRequestSchema>;

/** Body of `restore-revision`: copies that revision's payload into the draft. */
export const RestoreRevisionRequestSchema = z.object({
  key,
  revisionId: z.number().int().nonnegative(),
  expectedVersion,
});
/** Body of `restore-revision`, as parsed. */
export type RestoreRevisionRequest = z.infer<typeof RestoreRevisionRequestSchema>;

/**
 * Body of `publish-due`: an empty object. The store's clock decides what is due; a caller can't move it. Unknown fields,
 * a `now` included, are dropped like on every other body.
 */
export const PublishDueRequestSchema = z.object({});
/** Body of `publish-due`, as parsed. */
export type PublishDueRequest = z.infer<typeof PublishDueRequestSchema>;

/** Body of `rename`: the document's key and its new slug. */
export const RenameRequestSchema = z.object({ key, slug: z.string(), expectedVersion });
/** Body of `rename`, as parsed. */
export type RenameRequest = z.infer<typeof RenameRequestSchema>;

/** Body of `create`: the document type, its slug and its first payload. */
export const CreateRequestSchema = z.object({ type: z.string().min(1), slug: z.string(), payload: z.unknown() });
/** Body of `create`, as parsed. */
export type CreateRequest = z.infer<typeof CreateRequestSchema>;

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

/** Compile-time guard: the dependency-free wire types must stay identical to the core types they mirror. */
type Same<Left, Right> = [Left] extends [Right] ? ([Right] extends [Left] ? true : false) : false;
const wireMatchesCore: [
  Same<WireDocument, StoredDocument>,
  Same<WireArrayOp, ArrayOp>,
  Same<WireMediaRender, MediaRender>,
  Same<WireMediaField, MediaFieldRef>,
  Same<WireRevision, Revision>,
  Same<WireWriteEntry, WriteEntry>,
] = [true, true, true, true, true, true];
void wireMatchesCore;
