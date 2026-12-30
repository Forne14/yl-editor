// `@yl/editor/client`: the typed client for the content routes, and the wire types and helpers a client needs. Free of
// zod and the core, so a browser bundle can carry it: everything here and everything it imports is checked by
// `src/http/client-isolation.test.ts`. See docs/http.md → Client.
export { createContentClient, ContentRequestError, } from "./http/client.js";
export { isErrorEnvelope, MAX_MEDIA_IDS, mediaFilename, parseRetryAfter, UPLOAD_FILENAME_HEADER, } from "./http/wire-types.js";
//# sourceMappingURL=client.js.map