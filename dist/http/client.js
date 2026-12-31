import { DEFAULT_BASE, isErrorEnvelope, MAX_MEDIA_IDS, mediaFilename, parseRetryAfter, REQUESTED_WITH_HEADER, REQUESTED_WITH_VALUE, UPLOAD_FILENAME_HEADER, } from "./wire-types.js";
import { MAX_DOCUMENT_KEYS } from "./limits.js";
/** A non-2xx response from the content handlers, decoded from its error envelope (or, without one, from its status). */
export class ContentRequestError extends Error {
    status;
    code;
    issues;
    current;
    /** From a `Retry-After` header, in milliseconds (`busy`). */
    retryAfterMs;
    /** From a `too_large` envelope: the server's limit in bytes. */
    limit;
    /** From a `validation` envelope: `"publish"` when the document failed the publish rule, not its schema. */
    rule;
    constructor(status, code, message, issues, current, details = {}) {
        super(message);
        this.status = status;
        this.code = code;
        this.issues = issues;
        this.current = current;
        this.name = "ContentRequestError";
        if (details.retryAfterMs !== undefined)
            this.retryAfterMs = details.retryAfterMs;
        if (details.limit !== undefined)
            this.limit = details.limit;
        if (details.rule !== undefined)
            this.rule = details.rule;
    }
}
/** Codes a status means when the body is not our envelope (a proxy's or the platform's own page). */
const STATUS_CODES = { 413: "too_large", 415: "unsupported", 503: "busy" };
/** A non-2xx answer as a `ContentRequestError`, from its envelope when it has one, else from its status. */
function errorFrom(status, body, retryAfter) {
    const retryAfterMs = headerWait(retryAfter);
    const details = retryAfterMs !== undefined ? { retryAfterMs } : {};
    if (!isErrorEnvelope(body))
        return new ContentRequestError(status, STATUS_CODES[status] ?? "internal", `Request failed with status ${status}`, undefined, undefined, details);
    const { code, message, issues, current, limit, rule } = body.error;
    return new ContentRequestError(status, code, message, issues, current, {
        ...details,
        ...(rule === "publish" ? { rule } : {}),
        ...(isPositive(limit) ? { limit } : {}),
    });
}
async function decodeError(response) {
    const body = await response.json().catch(() => undefined);
    return errorFrom(response.status, body, response.headers.get("Retry-After"));
}
const unreadable = (status, what) => new ContentRequestError(status, "internal", `Unreadable ${what} answer`);
const isRecord = (value) => typeof value === "object" && value !== null;
const isPositive = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
const isPositiveInteger = (value) => typeof value === "number" && Number.isInteger(value) && value > 0;
const optionalString = (value) => value === undefined || typeof value === "string";
/** A render as the wire should carry it, rebuilt with only its own keys; undefined when it is not one. */
function readRender(value) {
    if (!isRecord(value))
        return undefined;
    const { kind, src, srcset, sources, width, height, poster, filename } = value;
    if (kind !== "image" && kind !== "video")
        return undefined;
    if (typeof src !== "string" || src.trim() === "" || !isPositiveInteger(width) || !isPositiveInteger(height))
        return undefined;
    if (!optionalString(srcset) || !optionalString(poster) || !optionalString(filename))
        return undefined;
    const render = { kind, src, width, height };
    if (typeof srcset === "string")
        render.srcset = srcset;
    if (sources !== undefined) {
        if (!Array.isArray(sources))
            return undefined;
        const read = [];
        for (const source of sources) {
            if (!isRecord(source) || typeof source.type !== "string" || typeof source.srcset !== "string")
                return undefined;
            // An entry with an empty type or srcset can't be a <source>: it is dropped, the others kept.
            if (source.type.trim() === "" || source.srcset.trim() === "")
                continue;
            read.push({ type: source.type, srcset: source.srcset });
        }
        render.sources = read;
    }
    if (typeof poster === "string")
        render.poster = poster;
    if (typeof filename === "string")
        render.filename = filename;
    return render;
}
function readMedia(value) {
    if (!isRecord(value) || typeof value.id !== "string" || value.id.length === 0)
        return undefined;
    const render = readRender(value.render);
    return render ? { id: value.id, render } : undefined;
}
/** A header's Retry-After in milliseconds; 0 (or a date already past) counts as absent, as a body's 0 does. */
function headerWait(header) {
    const wait = parseRetryAfter(header, Date.now());
    return wait !== undefined && wait > 0 ? wait : undefined;
}
/** A Retry-After header wins over a body's `retryAfterMs`; either must be a positive number of milliseconds. */
function retryAfterOf(header, body) {
    const fromHeader = headerWait(header);
    if (fromHeader !== undefined)
        return fromHeader;
    return isPositive(body) ? body : undefined;
}
function readUpload(status, body, retryAfter) {
    if (!isRecord(body))
        return undefined;
    if (status === 202) {
        if (typeof body.job !== "string" || body.job.length === 0)
            return undefined;
        const retryAfterMs = retryAfterOf(retryAfter, body.retryAfterMs);
        return { status: "processing", job: body.job, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
    }
    const media = readMedia(body.media);
    return media ? { status: "ready", media } : undefined;
}
function readJob(body, retryAfter) {
    if (!isRecord(body))
        return undefined;
    if (body.status === "ready") {
        const media = readMedia(body.media);
        return media ? { status: "ready", media } : undefined;
    }
    if (body.status === "failed") {
        if (typeof body.reason !== "string" || !optionalString(body.message))
            return undefined;
        return {
            status: "failed",
            reason: body.reason,
            ...(typeof body.message === "string" ? { message: body.message } : {}),
        };
    }
    if (body.status !== "processing")
        return undefined;
    const answer = { status: "processing" };
    if (typeof body.progress === "number" && Number.isFinite(body.progress))
        answer.progress = Math.min(1, Math.max(0, body.progress));
    const retryAfterMs = retryAfterOf(retryAfter, body.retryAfterMs);
    if (retryAfterMs !== undefined)
        answer.retryAfterMs = retryAfterMs;
    return answer;
}
/** Most bytes of encoded query one `GET media` carries, well under the 8 kB request line most servers take. */
export const MAX_MEDIA_QUERY_LENGTH = 6000;
/**
 * `items` split so each request names at most `max` of them and its query stays under MAX_MEDIA_QUERY_LENGTH. `base`
 * is the query's length without items; `cost` is what one item adds to it.
 */
function chunksOf(items, base, cost, max) {
    const chunks = [];
    let chunk = [];
    let length = base;
    for (const item of items) {
        const added = cost(item);
        // A single item longer than the cap still goes, alone: the server answers what it can.
        if (chunk.length > 0 && (chunk.length >= max || length + added > MAX_MEDIA_QUERY_LENGTH)) {
            chunks.push(chunk);
            chunk = [];
            length = base;
        }
        chunk.push(item);
        length += added;
    }
    if (chunk.length > 0)
        chunks.push(chunk);
    return chunks;
}
/** `ids` split so each `GET media` names at most 100 ids and its query stays under MAX_MEDIA_QUERY_LENGTH. */
function mediaChunks(key, ids) {
    const base = new URLSearchParams({ key }).toString().length;
    return chunksOf(ids, base, (id) => new URLSearchParams({ id }).toString().length + 1, MAX_MEDIA_IDS);
}
/** `keys` split so each `GET documents` names at most 100 keys and its query stays under MAX_MEDIA_QUERY_LENGTH. */
function documentChunks(keys) {
    const base = "keys=".length;
    // Each key after the first adds an encoded comma (`%2C`); counting one for every key keeps the bound safe.
    return chunksOf(keys, base, (key) => new URLSearchParams({ k: key }).toString().length - 2 + 3, MAX_DOCUMENT_KEYS);
}
const abortReason = (signal) => signal.reason ?? new DOMException("The upload was aborted", "AbortError");
/**
 * A client for the content handlers, for the chrome and for scripts of your own. It sends the `X-Requested-With` header
 * every route needs.
 *
 * @example
 * ```ts
 * // createContentClient comes from @yl/editor/client
 * const content = createContentClient(); // base "/api/content", global fetch
 * const summaries = await content.documents(["pages/home"]);
 * ```
 * @see docs/http.md → Client
 */
export function createContentClient(options = {}) {
    const base = (options.base ?? DEFAULT_BASE).replace(/\/+$/, "");
    const fetcher = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    const makeXhr = options.xhr ?? (() => new XMLHttpRequest());
    // One warning per client: a route the server doesn't have is the host developer's setup, not the editor's doing.
    let warnedRoute = false;
    const noticed = (error, route) => {
        if (error.code === "route_not_found" && !warnedRoute) {
            warnedRoute = true;
            console.warn(`[@yl/editor/client] ${route.split("?")[0]} answered route_not_found: the server has no such route under ${base}. ` +
                "For media, pass createContentHandlers({ media: { store, maxBytes } }).");
        }
        return error;
    };
    const request = async (method, route, body, signal) => {
        const headers = {
            [REQUESTED_WITH_HEADER]: REQUESTED_WITH_VALUE,
            Accept: "application/json",
        };
        if (body !== undefined)
            headers["Content-Type"] = "application/json";
        const response = await fetcher(`${base}/${route}`, {
            method,
            headers,
            credentials: "same-origin",
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            ...(signal ? { signal } : {}),
        });
        if (!response.ok)
            throw noticed(await decodeError(response), route);
        return response;
    };
    const send = async (method, route, body) => (await (await request(method, route, body)).json());
    /** A GET whose body is hand-checked by `read`; anything it can't read is `internal`. */
    const checked = async (route, what, signal, read) => {
        const response = await request("GET", route, undefined, signal);
        const body = await response.json().catch(() => undefined);
        const result = read(body, response);
        if (result === undefined)
            throw unreadable(response.status, what);
        return result;
    };
    const fieldQuery = (field, extra = {}) => new URLSearchParams({ key: field.key, path: field.path, ...extra });
    const uploadMedia = (field, file, { onProgress, onSent, signal } = {}) => new Promise((resolve, reject) => {
        if (signal?.aborted)
            return reject(abortReason(signal));
        const xhr = makeXhr();
        let settled = false;
        const settle = (finish) => {
            if (settled)
                return;
            settled = true;
            signal?.removeEventListener("abort", onAbort);
            finish();
        };
        const onAbort = () => {
            if (!signal)
                return;
            settle(() => reject(abortReason(signal)));
            xhr.abort();
        };
        signal?.addEventListener("abort", onAbort);
        xhr.upload.addEventListener("progress", (event) => {
            if (!settled)
                onProgress?.({ loaded: event.loaded, total: event.lengthComputable ? event.total : null });
        });
        xhr.upload.addEventListener("load", () => {
            if (!settled)
                onSent?.();
        });
        const networkError = () => settle(() => reject(new TypeError("Network error during the upload")));
        xhr.addEventListener("error", networkError);
        xhr.addEventListener("timeout", networkError);
        // An abort this client didn't ask for (the browser dropped it) reads as a network error.
        xhr.addEventListener("abort", networkError);
        xhr.addEventListener("load", () => settle(() => {
            const { status } = xhr;
            let body;
            try {
                body = JSON.parse(xhr.responseText);
            }
            catch {
                body = undefined;
            }
            const retryAfter = xhr.getResponseHeader("Retry-After");
            if (status < 200 || status >= 300)
                return reject(noticed(errorFrom(status, body, retryAfter), "media"));
            const result = readUpload(status, body, retryAfter);
            if (result)
                resolve(result);
            else
                reject(unreadable(status, "upload"));
        }));
        xhr.open("POST", `${base}/media?${fieldQuery(field)}`);
        xhr.setRequestHeader(REQUESTED_WITH_HEADER, REQUESTED_WITH_VALUE);
        xhr.setRequestHeader("Accept", "application/json");
        if (file.type !== "")
            xhr.setRequestHeader("Content-Type", file.type);
        // Well-formed, so encoding can't throw; never empty (a pasted image); cut to 200 characters.
        xhr.setRequestHeader(UPLOAD_FILENAME_HEADER, encodeURIComponent(mediaFilename(file.name, file.type)));
        xhr.send(file);
    });
    const mediaChunk = async (key, ids, signal) => {
        const query = new URLSearchParams({ key });
        for (const id of ids)
            query.append("id", id);
        return checked(`media?${query}`, "media", signal, (body) => {
            if (!isRecord(body) || !isRecord(body.media))
                return undefined;
            // An unreadable render is left out like an unknown id: one bad item must not hide the rest of the batch.
            const renders = new Map();
            for (const [id, value] of Object.entries(body.media)) {
                const render = readRender(value);
                if (render)
                    renders.set(id, render);
            }
            return renders;
        });
    };
    const post = async (route, body) => (await send("POST", route, body)).document;
    /**
     * A write's options. The pre-1.0 shape passed `expectedVersion` as a bare number: destructured, it would be dropped
     * and the write sent with no version check, so it is refused. Called inside an async method, so it rejects.
     */
    const optionsOf = (method, options) => {
        const given = options;
        if (typeof given === "number")
            throw new TypeError(`${method}: pass { expectedVersion: ${given} } as the options object, not a bare number`);
        return options ?? {};
    };
    const read = (key) => send("GET", `document?${new URLSearchParams({ key })}`);
    return {
        documents: async (keys) => {
            // Entries, then fromEntries: own data properties only, so no answer can reach a prototype setter.
            const entries = [];
            for (const chunk of documentChunks([...new Set(keys)])) {
                const query = new URLSearchParams({ keys: chunk.join(",") });
                entries.push(...Object.entries((await send("GET", `documents?${query}`)).documents));
            }
            return Object.fromEntries(entries);
        },
        field: async (key, path, value, options) => {
            const { expectedVersion } = optionsOf("field", options);
            return post("field", { key, path, value, expectedVersion });
        },
        writeFields: async (key, entries, options) => {
            const { expectedVersion } = optionsOf("writeFields", options);
            // JSON drops an undefined value, which the schema would then read as a missing one: refuse it here, as the store does.
            if (entries.some((entry) => entry.value === undefined))
                throw new TypeError("writeFields: an entry's value is undefined; null is a legal value");
            return post("fields", { key, entries, expectedVersion });
        },
        array: async (key, path, op, options) => {
            const { expectedVersion } = optionsOf("array", options);
            return post("array", { key, path, op, expectedVersion });
        },
        document: async (key) => (await read(key)).document,
        documentForPublish: read,
        publish: async (key, options) => {
            const { at, expectedVersion } = optionsOf("publish", options);
            return post("publish", { key, at, expectedVersion });
        },
        publishPaths: async (key, entries, options) => {
            const { expectedVersion } = optionsOf("publishPaths", options);
            // JSON drops an undefined value, which the server would read as "take the draft's": refuse it here, as the store does.
            if (entries.some((entry) => Object.hasOwn(entry, "value") && entry.value === undefined))
                throw new TypeError("publishPaths: an entry's value is undefined; leave the key out to take the draft's value");
            return post("publish-paths", { key, entries, expectedVersion });
        },
        unpublish: async (key, options) => {
            const { expectedVersion } = optionsOf("unpublish", options);
            return post("unpublish", { key, expectedVersion });
        },
        restoreRevision: async (key, revisionId, options) => {
            const { expectedVersion } = optionsOf("restoreRevision", options);
            return post("restore-revision", { key, revisionId, expectedVersion });
        },
        publishDue: () => send("POST", "publish-due", {}),
        publishCheck: async (key, { signal } = {}) => (await (await request("POST", "publish-check", { key }, signal)).json()),
        discard: async (key, options) => {
            const { expectedVersion } = optionsOf("discard", options);
            return (await send("POST", "discard", { key, expectedVersion })).document;
        },
        retire: async (key, options) => {
            const { expectedVersion } = optionsOf("retire", options);
            return post("retire", { key, expectedVersion });
        },
        restore: async (key, options) => {
            const { expectedVersion } = optionsOf("restore", options);
            return post("restore", { key, expectedVersion });
        },
        rename: async (key, slug, options) => {
            const { expectedVersion } = optionsOf("rename", options);
            return post("rename", { key, slug, expectedVersion });
        },
        revisions: async (key) => (await send("GET", `revisions?${new URLSearchParams({ key })}`)).revisions,
        create: (type, slug, payload) => post("create", { type, slug, payload }),
        uploadMedia,
        mediaJob: (field, job, { signal } = {}) => checked(`media-job?${fieldQuery(field, { job })}`, "media-job", signal, (body, response) => readJob(body, response.headers.get("Retry-After"))),
        cancelMediaJob: async (field, job, { signal } = {}) => {
            await request("DELETE", `media-job?${fieldQuery(field, { job })}`, undefined, signal);
        },
        media: async (key, ids, { signal } = {}) => {
            const renders = new Map();
            for (const chunk of mediaChunks(key, [...new Set(ids)]))
                for (const [id, render] of await mediaChunk(key, chunk, signal))
                    renders.set(id, render);
            return renders;
        },
    };
}
//# sourceMappingURL=client.js.map