// Limits the handlers enforce and the client splits its requests by. Internal: not exported from `@yl/editor/http`.
// Kept free of zod and `src/types.ts`, because `client.ts` imports it and ships to the browser.
/** Most keys one `GET documents` may name, after deduping; more is `400 bad_request`. */
export const MAX_DOCUMENT_KEYS = 100;
/** Most entries one `POST publish-paths` may carry; none, or more, is `400 bad_request`. */
export const MAX_PUBLISH_PATHS = 100;
/** Most entries one `POST fields` may carry; none, or more, is `400 bad_request`. */
export const MAX_WRITE_PATHS = 100;
//# sourceMappingURL=limits.js.map