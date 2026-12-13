import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { contractRegistry } from "../contract.ts";
import { createTestMediaStore, SAMPLE_PNG, type TestMediaStore } from "../media-test-store.ts";
import { createSqliteContentStore } from "../sqlite-store.ts";
import { makeTestDb } from "../test-support.ts";
import {
  MediaRefusal,
  type AccessVerdict,
  type ContentStore,
  type DocumentRef,
  type MediaFileInfo,
  type MediaStore,
} from "../types.ts";
import { createContentHandlers, type ChangeEvent, type ContentHandlers } from "./handlers.ts";

const baseHeaders = { "X-Requested-With": "yl-editor" };
const note = { title: "A", tags: [] as string[] };
const MAX_BYTES = 1000;

let content: ContentStore;
let media: TestMediaStore;
let editVerdict: (ref: DocumentRef) => AccessVerdict;
let editCalls: DocumentRef[];
let events: ChangeEvent[];

const handlersWith = (store: MediaStore | undefined, maxBytes = MAX_BYTES): ContentHandlers =>
  createContentHandlers({
    store: content,
    registry: contractRegistry,
    access: {
      canEdit: (_locals, ref) => {
        editCalls.push(ref);
        return editVerdict(ref);
      },
      canPublish: () => ({ allowed: true }),
    },
    locals: () => ({ user: "ada" }),
    onChange: (event) => {
      events.push(event);
    },
    ...(store ? { media: { store, maxBytes } } : {}),
  });

let handlers: ContentHandlers;

beforeEach(async () => {
  content = createSqliteContentStore(makeTestDb(), contractRegistry);
  await content.create("note", "first", note);
  media = createTestMediaStore({ MediaRefusal, maxBytes: 10_000 });
  editVerdict = () => ({ allowed: true });
  editCalls = [];
  events = [];
  handlers = handlersWith(media);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const url = (route: string, query: Record<string, string | string[]>) => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query))
    for (const item of Array.isArray(value) ? value : [value]) search.append(name, item);
  return `http://host/api/content/${route}?${search}`;
};

const field = { key: "notes/first", path: "hero" };

/** A POST media request. `body` may be bytes or a stream; `length` is the declared Content-Length, if any. */
function upload(
  body: Uint8Array | ReadableStream<Uint8Array> = SAMPLE_PNG,
  options: { query?: Record<string, string>; headers?: Record<string, string>; length?: number | null } = {},
) {
  const length = options.length === undefined ? (body instanceof Uint8Array ? body.byteLength : null) : options.length;
  const headers: Record<string, string> = {
    ...baseHeaders,
    "Content-Type": "image/png",
    "X-Upload-Filename": "dot.png",
    ...(length !== null ? { "Content-Length": String(length) } : {}),
    ...options.headers,
  };
  return new Request(url("media", options.query ?? field), {
    method: "POST",
    headers,
    body: body instanceof Uint8Array ? (body as BlobPart) : body,
    duplex: "half",
  } as RequestInit);
}

const getJob = (job: string, query: Record<string, string> = field) =>
  new Request(url("media-job", { ...query, job }), { headers: baseHeaders });
const deleteJob = (job: string) =>
  new Request(url("media-job", { ...field, job }), { method: "DELETE", headers: baseHeaders });
const getMedia = (ids: string[], key = field.key) =>
  new Request(url("media", { key, id: ids }), { headers: baseHeaders });

async function call(request: Request, on: ContentHandlers = handlers) {
  const response = await on.handle(request);
  const text = await response.text();
  // Bodies are asserted structurally; a loose type keeps the assertions readable.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body = (text.length > 0 ? JSON.parse(text) : undefined) as Record<string, any>;
  return { response, status: response.status, text, body };
}

/** A stream that records whether anything read from it. No queue, so only a read pulls. */
function watchedStream(bytes: Uint8Array) {
  const seen = { pulled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        seen.pulled = true;
        controller.enqueue(bytes);
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, seen };
}

/** `size` zero bytes in 100-byte chunks. */
function zeros(size: number): ReadableStream<Uint8Array> {
  let left = size;
  return new ReadableStream({
    pull(controller) {
      if (left <= 0) return controller.close();
      const chunk = Math.min(left, 100);
      left -= chunk;
      controller.enqueue(new Uint8Array(chunk));
    },
  });
}

/** A store that records what upload saw and answers ready without storing anything. */
function spyStore(overrides: Partial<MediaStore> = {}) {
  const seen: { file?: MediaFileInfo; accepted?: MediaFileInfo; bytes?: number; signal?: AbortSignal } = {};
  const store: MediaStore = {
    accept: (_field, file) => {
      seen.accepted = file;
    },
    upload: async (body, file, _field, context) => {
      seen.file = file;
      seen.signal = context.signal;
      seen.bytes = (await new Response(body).arrayBuffer()).byteLength;
      return {
        status: "ready",
        media: { id: "m_spy", render: { kind: "image", src: "/m/spy", width: 1, height: 1 }, variants: null },
      };
    },
    resolve: async () => new Map(),
    ...overrides,
  };
  return { store, seen };
}

describe("routes", () => {
  test("the media option adds four routes, two names with two methods each", () => {
    expect(handlers.routes.slice(-4)).toEqual([
      { method: "GET", name: "media" },
      { method: "POST", name: "media" },
      { method: "GET", name: "media-job" },
      { method: "DELETE", name: "media-job" },
    ]);
    expect(handlersWith(undefined).routes).not.toContainEqual({ method: "POST", name: "media" });
  });

  test("without the option the media routes are 404, with one console.warn for the developer", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const off = handlersWith(undefined);
    const first = await call(upload(), off);
    const second = await call(getJob("j1"), off);
    expect([first.status, second.status]).toEqual([404, 404]);
    expect(first.body.error.code).toBe("route_not_found");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/media/);
  });

  test("a method a route doesn't take is 405 with every method it does take in Allow", async () => {
    const put = await call(new Request(url("media", field), { method: "PUT", headers: baseHeaders }));
    expect(put.status).toBe(405);
    expect(put.body.error.code).toBe("method_not_allowed");
    expect(put.response.headers.get("Allow")).toBe("GET, POST");
    const post = await call(
      new Request(url("media-job", { ...field, job: "j" }), { method: "POST", headers: baseHeaders }),
    );
    expect(post.response.headers.get("Allow")).toBe("GET, DELETE");
  });

  test("an upload is capped by media.maxBytes, never by the JSON body cap (M1)", async () => {
    const tight = createContentHandlers({
      store: content,
      registry: contractRegistry,
      access: { canEdit: () => ({ allowed: true }), canPublish: () => ({ allowed: true }) },
      locals: () => null,
      maxJsonBytes: 16,
      media: { store: media, maxBytes: MAX_BYTES },
    });
    expect(SAMPLE_PNG.byteLength).toBeGreaterThan(16);
    expect((await call(upload(), tight)).status).toBe(201);
  });

  test("media routes need the X-Requested-With header", async () => {
    const { status, body } = await call(new Request(url("media", { key: field.key, id: "m1" })));
    expect(status).toBe(403);
    expect(body.error.code).toBe("forbidden");
  });
});

describe("POST media", () => {
  test("a store that answers ready gives 201 with the id and render, gated by canEdit on the stored row", async () => {
    const { status, body, response } = await call(upload());
    expect(status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(body).toEqual({
      media: { id: "m1", render: { kind: "image", src: "/media/m1", width: 2, height: 1, filename: "dot.png" } },
    });
    expect(editCalls).toEqual([{ type: "note", key: "notes/first" }]);
  });

  test("fires no onChange: nothing in content changed", async () => {
    await call(upload());
    expect(events).toEqual([]);
  });

  test("a store that answers processing gives 202 with the job and retryAfterMs", async () => {
    media.mode.process = "async";
    media.mode.retryAfterMs = 1500;
    const { status, body } = await call(upload());
    expect(status).toBe(202);
    expect(body).toEqual({ job: expect.any(String), retryAfterMs: 1500 });
  });

  test("passes the decoded filename, the bare type and the declared size to accept and upload", async () => {
    const { store, seen } = spyStore();
    const spied = handlersWith(store);
    const name = encodeURIComponent("café 1.png");
    const { status } = await call(
      upload(SAMPLE_PNG, { headers: { "X-Upload-Filename": name, "Content-Type": "Image/PNG; charset=binary" } }),
      spied,
    );
    expect(status).toBe(201);
    const expected = { filename: "café 1.png", type: "image/png", size: SAMPLE_PNG.byteLength };
    expect(seen.accepted).toEqual(expected);
    expect(seen.file).toEqual(expected);
    expect(seen.bytes).toBe(SAMPLE_PNG.byteLength);
    expect(seen.signal).toBeInstanceOf(AbortSignal);
  });

  test("with no Content-Length the size is null and the counter enforces the limit", async () => {
    const { store, seen } = spyStore();
    const spied = handlersWith(store);
    expect((await call(upload(zeros(MAX_BYTES), { length: null }), spied)).status).toBe(201);
    expect(seen.file?.size).toBeNull();
    const over = await call(upload(zeros(MAX_BYTES + 1), { length: null }), spied);
    expect(over.status).toBe(413);
    expect(over.body.error).toMatchObject({ code: "too_large", limit: MAX_BYTES });
  });

  test("a file at the limit goes through", async () => {
    const { store } = spyStore();
    expect((await call(upload(new Uint8Array(MAX_BYTES)), handlersWith(store))).status).toBe(201);
  });

  test("a declared length past maxBytes is 413 before accept or upload sees the body", async () => {
    const { store, seen } = spyStore();
    const watched = watchedStream(SAMPLE_PNG);
    const { status, body } = await call(upload(watched.stream, { length: MAX_BYTES + 1 }), handlersWith(store));
    expect(status).toBe(413);
    expect(body.error).toMatchObject({ code: "too_large", limit: MAX_BYTES });
    expect(seen.accepted).toBeUndefined();
    expect(seen.file).toBeUndefined();
  });

  test("a refusal from accept answers before upload sees the body: unsupported is 415", async () => {
    const { store, seen } = spyStore({
      accept: () => {
        throw new MediaRefusal("unsupported", "Use a JPEG or PNG");
      },
    });
    const watched = watchedStream(SAMPLE_PNG);
    const { status, body } = await call(upload(watched.stream, { length: SAMPLE_PNG.byteLength }), handlersWith(store));
    expect(status).toBe(415);
    expect(body.error).toEqual({ code: "unsupported", message: "Use a JPEG or PNG" });
    expect(seen.file).toBeUndefined();
  });

  test("a body longer than its Content-Length is refused and nothing is stored", async () => {
    const { status, body } = await call(upload(zeros(500), { length: 10 }));
    expect(status).toBe(400);
    expect(body.error.code).toBe("bad_request");
    expect(media.count()).toBe(0);
  });

  test("the counter's verdict wins over a store that swallows the stream error", async () => {
    const { store } = spyStore({
      upload: async (body) => {
        await new Response(body).arrayBuffer().catch(() => undefined);
        return {
          status: "ready",
          media: { id: "m_bad", render: { kind: "image", src: "/m/bad", width: 1, height: 1 }, variants: null },
        };
      },
    });
    const { status } = await call(upload(zeros(MAX_BYTES + 1), { length: null }), handlersWith(store));
    expect(status).toBe(413);
  });

  test("the signal aborts when the counter cuts the body off", async () => {
    const { store, seen } = spyStore({
      upload: async (body, _file, _field, context) => {
        seen.signal = context.signal;
        await new Response(body).arrayBuffer().catch(() => undefined);
        throw new Error("read failed");
      },
    });
    await call(upload(zeros(MAX_BYTES + 1), { length: null }), handlersWith(store));
    expect(seen.signal?.aborted).toBe(true);
  });

  test("busy is 503 with Retry-After in whole seconds", async () => {
    media.mode.busy = 1;
    media.mode.retryAfterMs = 19_200;
    const { status, body, response } = await call(upload());
    expect(status).toBe(503);
    expect(body.error.code).toBe("busy");
    expect(response.headers.get("Retry-After")).toBe("20");
  });

  test("busy without retryAfterMs still carries a Retry-After", async () => {
    const { store } = spyStore({
      upload: async () => {
        throw new MediaRefusal("busy", "Busy");
      },
    });
    const { response } = await call(upload(), handlersWith(store));
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  test("an invalid refusal is 400 bad_request with the store's message", async () => {
    const { store } = spyStore({
      upload: async () => {
        throw new MediaRefusal("invalid", "the image is empty");
      },
    });
    const { status, body } = await call(upload(), handlersWith(store));
    expect(status).toBe(400);
    expect(body.error).toEqual({ code: "bad_request", message: "the image is empty" });
  });

  test("a too_large refusal from the store is 413 with its limit", async () => {
    const { store } = spyStore({
      upload: async () => {
        throw new MediaRefusal("too_large", "Over 500 bytes", { limit: 500 });
      },
    });
    const { status, body } = await call(upload(), handlersWith(store));
    expect(status).toBe(413);
    expect(body.error).toEqual({ code: "too_large", message: "Over 500 bytes", limit: 500 });
  });

  test("an unexpected store error is 500 internal and its message does not leak", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { store } = spyStore({
      upload: async () => {
        throw new Error("disk /var/secret full");
      },
    });
    const { status, text } = await call(upload(), handlersWith(store));
    expect(status).toBe(500);
    expect(text).not.toMatch(/secret/);
  });

  test("an undecodable X-Upload-Filename is 400 bad_request", async () => {
    const malformed = await call(upload(SAMPLE_PNG, { headers: { "X-Upload-Filename": "%E0%A4%A" } }));
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe("bad_request");
    expect(media.count()).toBe(0);
  });

  test("a missing key or path is 400", async () => {
    expect((await call(upload(SAMPLE_PNG, { query: { key: field.key } }))).status).toBe(400);
    expect((await call(upload(SAMPLE_PNG, { query: { path: "hero" } }))).status).toBe(400);
  });

  test("a missing document is 404 not_found and nothing is stored", async () => {
    const { status, body } = await call(upload(SAMPLE_PNG, { query: { key: "notes/none", path: "hero" } }));
    expect(status).toBe(404);
    expect(body.error.code).toBe("not_found");
    expect(media.count()).toBe(0);
  });

  test("a denying canEdit is 403 with its reason and nothing is stored", async () => {
    editVerdict = () => ({ allowed: false, reason: "Not yours" });
    const { status, body } = await call(upload());
    expect(status).toBe(403);
    expect(body.error).toEqual({ code: "forbidden", message: "Not yours" });
    expect(media.count()).toBe(0);
  });
});

describe("variants never leave the server", () => {
  const leaky: MediaStore = {
    upload: async (body) => {
      await body.cancel();
      return { status: "processing", job: "j_leak" };
    },
    job: async () => ({
      status: "ready",
      media: {
        id: "m_leak",
        render: { kind: "image", src: "/m/leak", width: 3, height: 2, secret: "s3://bucket/raw" } as never,
        variants: { bucketKey: "s3://bucket/raw" },
      },
    }),
    resolve: async (ids) =>
      new Map(
        ids.map((id) => [
          id,
          {
            id,
            render: { kind: "image", src: `/m/${id}`, width: 3, height: 2, srcset: "/m/a 1x", secret: "raw" } as never,
            variants: { bucketKey: "s3://bucket/raw" },
          },
        ]),
      ),
  };

  test("not from POST media, GET media-job or GET media, nor any extra render key", async () => {
    const on = handlersWith(leaky);
    const texts = [
      (await call(upload(), on)).text,
      (await call(getJob("j_leak"), on)).text,
      (await call(getMedia(["a"]), on)).text,
    ];
    for (const text of texts) {
      expect(text).not.toMatch(/bucket|variants|secret|raw"/);
    }
    expect((await call(getMedia(["a"]), on)).body).toEqual({
      media: { a: { kind: "image", src: "/m/a", width: 3, height: 2, srcset: "/m/a 1x" } },
    });
  });
});

describe("a render the store gets wrong", () => {
  const good = { kind: "image", src: "/m/good", width: 3, height: 2 };
  const bad = [
    { ...good, src: 7 },
    { ...good, width: 0 },
    { ...good, height: 1.5 },
    { ...good, kind: "audio" },
    { ...good, sources: [{ type: "image/avif" }] },
    { ...good, srcset: 3 },
  ];
  const byId = Object.fromEntries([["good", good], ...bad.map((render, index) => [`bad${index}`, render])]);
  const sloppy: MediaStore = {
    upload: async (body) => {
      await body.cancel();
      return { status: "ready", media: { id: "m_bad", render: bad[0] as never, variants: null } };
    },
    job: async () => ({ status: "ready", media: { id: "m_bad", render: bad[1] as never, variants: null } }),
    resolve: async (ids) => new Map(ids.map((id) => [id, { id, render: byId[id] as never, variants: null }] as const)),
  };

  test("GET media leaves it out, keeps the rest, and warns once per handlers", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const on = handlersWith(sloppy);
    const ids = Object.keys(byId);
    const { status, body } = await call(getMedia(ids), on);
    expect(status).toBe(200);
    expect(body).toEqual({ media: { good } });
    await call(getMedia(ids), on);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/render/);
  });

  test("POST media and GET media-job answer 500 internal instead of sending it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const on = handlersWith(sloppy);
    const posted = await call(upload(), on);
    expect(posted.status).toBe(500);
    expect(posted.body.error.code).toBe("internal");
    const polled = await call(getJob("j1"), on);
    expect(polled.status).toBe(500);
    expect(polled.body.error.code).toBe("internal");
  });
});

describe("GET media-job", () => {
  const startJob = async (readyAfterPolls = 2) => {
    media.mode.process = "async";
    media.mode.readyAfterPolls = readyAfterPolls;
    return (await call(upload())).body.job as string;
  };

  test("answers processing with progress, then ready with the media", async () => {
    const job = await startJob(2);
    expect((await call(getJob(job))).body).toEqual({ status: "processing", progress: 0.5 });
    const ready = await call(getJob(job));
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual({
      status: "ready",
      media: { id: expect.any(String), render: expect.objectContaining({ src: expect.any(String) }) },
    });
  });

  test("answers failed with the reason and message", async () => {
    media.mode.fail = "the image is too tall";
    const job = await startJob(1);
    expect((await call(getJob(job))).body).toEqual({
      status: "failed",
      reason: "the image is too tall",
      message: expect.any(String),
    });
  });

  test("an unknown job, or another field's, is 404 job_not_found", async () => {
    const job = await startJob();
    const unknown = await call(getJob("j_none"));
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("job_not_found");
    expect((await call(getJob(job, { key: field.key, path: "other" }))).body.error.code).toBe("job_not_found");
  });

  test("a store without job() answers job_not_found", async () => {
    const { store } = spyStore();
    expect((await call(getJob("j1"), handlersWith(store))).body.error.code).toBe("job_not_found");
  });

  test("a missing document is not_found, not job_not_found", async () => {
    const { body } = await call(getJob("j1", { key: "notes/none", path: "hero" }));
    expect(body.error.code).toBe("not_found");
  });

  test("a denying canEdit is 403", async () => {
    const job = await startJob();
    editVerdict = () => ({ allowed: false, reason: "Access lost" });
    expect((await call(getJob(job))).status).toBe(403);
  });

  test("a missing job parameter is 400", async () => {
    expect((await call(new Request(url("media-job", field), { headers: baseHeaders }))).status).toBe(400);
  });
});

describe("DELETE media-job", () => {
  test("cancels the job and answers 204 with no body", async () => {
    media.mode.process = "async";
    const job = (await call(upload())).body.job as string;
    const { status, text } = await call(deleteJob(job));
    expect(status).toBe(204);
    expect(text).toBe("");
    expect((await call(getJob(job))).body.error.code).toBe("job_not_found");
  });

  test("a store without cancelJob answers 204: nothing to cancel", async () => {
    const { store } = spyStore();
    expect((await call(deleteJob("j1"), handlersWith(store))).status).toBe(204);
  });

  test("a denying canEdit is 403 and the job keeps running", async () => {
    media.mode.process = "async";
    const job = (await call(upload())).body.job as string;
    editVerdict = () => ({ allowed: false, reason: "No" });
    expect((await call(deleteJob(job))).status).toBe(403);
    editVerdict = () => ({ allowed: true });
    expect((await call(getJob(job))).status).toBe(200);
  });
});

describe("GET media", () => {
  test("answers the render of each known id, leaving unknown ids out", async () => {
    const id = (await call(upload())).body.media.id as string;
    const { status, body } = await call(getMedia([id, "m_none"]));
    expect(status).toBe(200);
    expect(body).toEqual({
      media: { [id]: { kind: "image", src: `/media/${id}`, width: 2, height: 1, filename: "dot.png" } },
    });
    expect(editCalls.at(-1)).toEqual({ type: "note", key: "notes/first" });
  });

  test("takes repeated id params, not a comma list", async () => {
    const resolve = vi.fn(async (ids: readonly string[]) => {
      void ids;
      return new Map();
    });
    const { store } = spyStore({ resolve });
    await call(getMedia(["a,b", "c", "c"]), handlersWith(store));
    expect(resolve).toHaveBeenCalledWith(["a,b", "c"]);
  });

  test("no ids answers an empty map without asking the store", async () => {
    const resolve = vi.fn(async () => new Map());
    const { store } = spyStore({ resolve });
    expect((await call(getMedia([]), handlersWith(store))).body).toEqual({ media: {} });
    expect(resolve).not.toHaveBeenCalled();
  });

  test("more than 100 distinct ids is 400", async () => {
    const ids = Array.from({ length: 101 }, (_, index) => `m${index}`);
    expect((await call(getMedia(ids))).status).toBe(400);
    expect((await call(getMedia([...ids.slice(0, 100), "m0"]))).status).toBe(200);
  });

  test("an id named __proto__ is an ordinary key", async () => {
    const { store } = spyStore({
      resolve: async (ids) =>
        new Map(
          ids.map((id) => [id, { id, render: { kind: "image", src: "/x", width: 1, height: 1 }, variants: null }]),
        ),
    });
    const { text } = await call(getMedia(["__proto__"]), handlersWith(store));
    expect(Object.keys(JSON.parse(text).media)).toEqual(["__proto__"]);
  });

  test("an id the store answers but nobody asked for is left out", async () => {
    const { store } = spyStore({
      resolve: async () =>
        new Map([
          ["other", { id: "other", render: { kind: "image", src: "/x", width: 1, height: 1 }, variants: null }],
        ]),
    });
    expect((await call(getMedia(["a"]), handlersWith(store))).body).toEqual({ media: {} });
  });

  test("needs a key, and canEdit on it", async () => {
    expect((await call(new Request(url("media", { id: "a" }), { headers: baseHeaders }))).status).toBe(400);
    editVerdict = () => ({ allowed: false, reason: "No" });
    expect((await call(getMedia(["a"]))).status).toBe(403);
    expect((await call(getMedia(["a"], "notes/none"))).status).toBe(404);
  });
});

describe("numbers the store provides", () => {
  const unusable = [Number.NaN, Number.POSITIVE_INFINITY, -1, 0];

  test.each(unusable)("a busy refusal with retryAfterMs %s sends the default Retry-After", async (retryAfterMs) => {
    const { store } = spyStore({
      upload: async () => {
        throw new MediaRefusal("busy", "Busy", { retryAfterMs });
      },
    });
    const { response } = await call(upload(), handlersWith(store));
    expect(response.headers.get("Retry-After")).toBe("5");
  });

  test("a huge busy wait is capped to a day of whole seconds", async () => {
    const { store } = spyStore({
      upload: async () => {
        throw new MediaRefusal("busy", "Busy", { retryAfterMs: 1e25 });
      },
    });
    const { response } = await call(upload(), handlersWith(store));
    expect(response.headers.get("Retry-After")).toBe("86400");
  });

  test.each(unusable)("a too_large refusal with limit %s sends no limit", async (limit) => {
    const { store } = spyStore({
      upload: async () => {
        throw new MediaRefusal("too_large", "Big", { limit });
      },
    });
    const { body } = await call(upload(), handlersWith(store));
    expect(body.error).toEqual({ code: "too_large", message: "Big" });
  });

  test.each(unusable)("a 202 with retryAfterMs %s sends none", async (retryAfterMs) => {
    const { store } = spyStore({
      upload: async (body) => {
        await body.cancel();
        return { status: "processing", job: "j", retryAfterMs };
      },
    });
    expect((await call(upload(), handlersWith(store))).body).toEqual({ job: "j" });
  });

  test.each([
    [{ progress: Number.NaN, retryAfterMs: Number.NaN }, { status: "processing" }],
    [{ progress: Number.POSITIVE_INFINITY, retryAfterMs: -5 }, { status: "processing" }],
    [
      { progress: 1.5, retryAfterMs: 0 },
      { status: "processing", progress: 1 },
    ],
    [
      { progress: -0.5, retryAfterMs: 2000 },
      { status: "processing", progress: 0, retryAfterMs: 2000 },
    ],
  ])("a processing job state %o is sent as %o", async (state, expected) => {
    const { store } = spyStore({ job: async () => ({ status: "processing", ...state }) });
    expect((await call(getJob("j"), handlersWith(store))).body).toEqual(expected);
  });
});

describe("a request already aborted", () => {
  test("passes its abort on to the store's signal", async () => {
    const { store, seen } = spyStore({
      upload: async (body, _file, _field, context) => {
        seen.signal = context.signal;
        await body.cancel().catch(() => {});
        throw new Error("aborted");
      },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const controller = new AbortController();
    controller.abort(new Error("client went away"));
    const request = upload();
    await handlersWith(store).handle(new Request(request, { signal: controller.signal }));
    expect(seen.signal?.aborted).toBe(true);
  });
});

/** `size` bytes in `chunk`-byte reads, counting what was read and whether it was cancelled. */
function meteredStream(size: number, chunk = 1 << 20) {
  const seen = { read: 0, cancelled: false };
  let left = size;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (left <= 0) return controller.close();
        const next = Math.min(left, chunk);
        left -= next;
        seen.read += next;
        controller.enqueue(new Uint8Array(next));
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, seen };
}

// A browser still sending when the answer comes loses its status (§8.8, checked on three engines against the demo
// server): the handler reads and throws away what is left of an unread body, up to 64 MiB, before answering.
describe("an early answer drains the body first", () => {
  const DRAIN_CAP = 64 * 1024 * 1024;

  test("a declared length past maxBytes: the whole body is read and thrown away, then 413", async () => {
    const { store, seen } = spyStore();
    const metered = meteredStream(MAX_BYTES * 5, 100);
    const { status } = await call(upload(metered.stream, { length: MAX_BYTES * 5 }), handlersWith(store));
    expect(status).toBe(413);
    expect(metered.seen.read).toBe(MAX_BYTES * 5);
    expect(seen.file).toBeUndefined();
  });

  test("a refusal from accept and a bad filename drain too", async () => {
    const refusing = spyStore({
      accept: () => {
        throw new MediaRefusal("unsupported", "No");
      },
    });
    const first = meteredStream(500, 100);
    expect((await call(upload(first.stream, { length: 500 }), handlersWith(refusing.store))).status).toBe(415);
    expect(first.seen.read).toBe(500);

    const third = meteredStream(500, 100);
    const bad = upload(third.stream, { length: 500, headers: { "X-Upload-Filename": "%E0%A4%A" } });
    expect((await call(bad)).status).toBe(400);
    expect(third.seen.read).toBe(500);
  });

  test("a failed gate or a bad query answers at once: nothing is read for a caller who may not edit", async () => {
    editVerdict = () => ({ allowed: false, reason: "no" });
    const refused = meteredStream(500, 100);
    expect((await call(upload(refused.stream, { length: 500 }))).status).toBe(403);
    expect(refused.seen.read).toBe(0);

    editVerdict = () => ({ allowed: true });
    const query = meteredStream(500, 100);
    expect((await call(upload(query.stream, { length: 500, query: { key: "notes/first" } }))).status).toBe(400);
    expect(query.seen.read).toBe(0);
  });

  test("a body with no length is drained up to the cap, then cancelled", async () => {
    const refusing = spyStore({
      accept: () => {
        throw new MediaRefusal("unsupported", "No");
      },
    });
    const metered = meteredStream(DRAIN_CAP * 2);
    expect((await call(upload(metered.stream, { length: null }), handlersWith(refusing.store))).status).toBe(415);
    expect(metered.seen.read).toBeGreaterThan(DRAIN_CAP - (1 << 20));
    expect(metered.seen.read).toBeLessThanOrEqual(DRAIN_CAP + (1 << 20));
    expect(metered.seen.cancelled).toBe(true);
  });

  test("a body that stalls is cancelled after 10 s, and the answer goes", async () => {
    vi.useFakeTimers();
    try {
      const refusing = spyStore({
        accept: () => {
          throw new MediaRefusal("unsupported", "No");
        },
      });
      const seen = { cancelled: false };
      const stalled = new ReadableStream<Uint8Array>(
        {
          start(controller) {
            controller.enqueue(new Uint8Array(100));
          },
          cancel() {
            seen.cancelled = true;
          },
        },
        { highWaterMark: 0 },
      );
      let status: number | undefined;
      const answered = call(upload(stalled, { length: 1000 }), handlersWith(refusing.store)).then((result) => {
        status = result.status;
      });
      await vi.advanceTimersByTimeAsync(9_000);
      expect(status).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1_100);
      await answered;
      expect(status).toBe(415);
      expect(seen.cancelled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a store that throws while reading: its pending read fails, then the rest is drained", async () => {
    let pending: Promise<unknown> | undefined;
    const partial = spyStore({
      upload: async (body) => {
        const reader = body.getReader();
        await reader.read();
        // A read it left behind, as a background reader would.
        pending = reader.read();
        pending.catch(() => {});
        throw new MediaRefusal("invalid", "Not an image");
      },
    });
    const metered = meteredStream(1000, 100);
    expect((await call(upload(metered.stream, { length: 1000 }), handlersWith(partial.store))).status).toBe(400);
    await expect(pending).rejects.toThrow();
    expect(metered.seen.read).toBe(1000);
  });

  /** A sink that counts what it gets, a little slower than the source. */
  const countingSink = () => {
    const seen = { bytes: 0 };
    const sink = new WritableStream<Uint8Array>({
      async write(chunk) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        seen.bytes += chunk.byteLength;
      },
    });
    return { sink, seen };
  };

  test("a store that answers processing and goes on reading in the background gets every byte", async () => {
    let piped: Promise<void> | undefined;
    const { sink, seen } = countingSink();
    const background = spyStore({
      upload: async (body) => {
        piped = body.pipeTo(sink);
        return { status: "processing", job: "j1" };
      },
    });
    const metered = meteredStream(1000, 100);
    const { status } = await call(upload(metered.stream, { length: 1000 }), handlersWith(background.store));
    expect(status).toBe(202);
    await piped;
    expect(seen.bytes).toBe(1000);
  });

  test("one that only takes the body after an await, once it has answered, gets every byte too", async () => {
    let piped: Promise<void> | undefined;
    const { sink, seen } = countingSink();
    const later = spyStore({
      upload: async (body) => {
        piped = (async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          await body.pipeTo(sink);
        })();
        return { status: "processing", job: "j3" };
      },
    });
    const metered = meteredStream(1000, 100);
    expect((await call(upload(metered.stream, { length: 1000 }), handlersWith(later.store))).status).toBe(202);
    await piped;
    expect(seen.bytes).toBe(1000);
  });

  test("a store that answers without reading or cancelling the body may still pull: nothing is drained (a known limit)", async () => {
    const lazy = spyStore({
      upload: async () => ({
        status: "ready",
        media: { id: "m_lazy", render: { kind: "image", src: "/m/lazy", width: 1, height: 1 }, variants: null },
      }),
    });
    const metered = meteredStream(1000, 100);
    expect((await call(upload(metered.stream, { length: 1000 }), handlersWith(lazy.store))).status).toBe(201);
    expect(metered.seen.read).toBe(0);
  });

  // Yassine's ruling (round 4): the store's cancel only says it stopped consuming; the handler drains the rest, and the
  // answer goes after that drain.
  test("the test store's busy path cancels its body: still a 503 with Retry-After, sent after the drain", async () => {
    media.mode.busy = 1;
    media.mode.retryAfterMs = 3000;
    const metered = meteredStream(1000, 100);
    const { status, response } = await call(upload(metered.stream, { length: 1000 }));
    expect(status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("3");
    expect(metered.seen.read).toBe(1000);
    expect(metered.seen.cancelled).toBe(false);
  });

  test("a store that cancels then refuses the type: 415, after the drain", async () => {
    const refusing = spyStore({
      upload: async (body) => {
        await body.cancel();
        throw new MediaRefusal("unsupported", "No PDFs");
      },
    });
    const metered = meteredStream(1000, 100);
    expect((await call(upload(metered.stream, { length: 1000 }), handlersWith(refusing.store))).status).toBe(415);
    expect(metered.seen.read).toBe(1000);
    expect(metered.seen.cancelled).toBe(false);
  });

  test("a store that cancels on an aborted signal and rejects: the rest is drained, never cancelled by the store", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const aborting = spyStore({
      upload: async (body) => {
        await body.cancel();
        throw new DOMException("The client went away", "AbortError");
      },
    });
    const metered = meteredStream(1000, 100);
    await call(upload(metered.stream, { length: 1000 }), handlersWith(aborting.store));
    expect(metered.seen.read).toBe(1000);
    expect(metered.seen.cancelled).toBe(false);
  });

  test.each([
    ["processing", 202],
    ["ready", 201],
  ] as const)("a store that cancels and answers %s: the %i goes out after the drain", async (answer, code) => {
    const cancelling = spyStore({
      upload: async (body) => {
        await body.cancel();
        return answer === "processing"
          ? { status: "processing", job: "j2" }
          : {
              status: "ready",
              media: { id: "m_c", render: { kind: "image", src: "/m/c", width: 1, height: 1 }, variants: null },
            };
      },
    });
    const metered = meteredStream(1000, 100);
    expect((await call(upload(metered.stream, { length: 1000 }), handlersWith(cancelling.store))).status).toBe(code);
    expect(metered.seen.read).toBe(1000);
    expect(metered.seen.cancelled).toBe(false);
  });

  test("the counter refusing after the store answered: its background read fails, the rest is drained, nothing hangs", async () => {
    let piped: Promise<unknown> | undefined;
    const background = spyStore({
      upload: async (body) => {
        piped = body.pipeTo(new WritableStream()).then(
          () => "ended",
          (error: unknown) => error,
        );
        return { status: "processing", job: "j4" };
      },
    });
    const total = MAX_BYTES * 4;
    const metered = meteredStream(total, 100);
    expect((await call(upload(metered.stream, { length: null }), handlersWith(background.store))).status).toBe(202);
    expect(await piped).toMatchObject({ code: "too_large" });
    await expect.poll(() => metered.seen.read).toBe(total);
  });

  test.each([
    ["ready", 201],
    ["busy", 503],
  ] as const)(
    "a store that cancels with a read pending and answers %s keeps its own answer: the late chunk counts for nothing",
    async (answer, code) => {
      const cancelling = spyStore({
        upload: async (body) => {
          const reader = body.getReader();
          await reader.read();
          // Let that pull settle, so the next read starts a pull of its own.
          await new Promise((resolve) => setTimeout(resolve, 0));
          // A read on its way when the store cancels: its chunk, past maxBytes, lands after the cancel.
          void reader.read().catch(() => {});
          await reader.cancel();
          await new Promise((resolve) => setTimeout(resolve, 5));
          if (answer === "busy") throw new MediaRefusal("busy", "Later", { retryAfterMs: 1000 });
          return {
            status: "ready",
            media: { id: "m_k", render: { kind: "image", src: "/m/k", width: 1, height: 1 }, variants: null },
          };
        },
      });
      const metered = meteredStream(MAX_BYTES * 3, 600);
      const { status } = await call(upload(metered.stream, { length: null }), handlersWith(cancelling.store));
      expect(status).toBe(code);
      expect(metered.seen.read).toBe(MAX_BYTES * 3);
    },
  );

  test("a store that cancels after it answered: the rest is drained then", async () => {
    let cancelled: Promise<void> | undefined;
    const later = spyStore({
      upload: async (body) => {
        cancelled = (async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          await body.cancel();
        })();
        return { status: "processing", job: "j5" };
      },
    });
    const metered = meteredStream(1000, 100);
    expect((await call(upload(metered.stream, { length: 1000 }), handlersWith(later.store))).status).toBe(202);
    await cancelled;
    await expect.poll(() => metered.seen.read).toBe(1000);
    expect(metered.seen.cancelled).toBe(false);
  });

  test("the handler failing after a ready answer (a bad render) drains nothing: the store may still pull", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken = spyStore({
      upload: async () => ({
        status: "ready",
        media: { id: "m_bad", render: { kind: "image", src: "", width: 1, height: 1 }, variants: null },
      }),
    });
    const metered = meteredStream(1000, 100);
    expect((await call(upload(metered.stream, { length: 1000 }), handlersWith(broken.store))).status).toBe(500);
    expect(metered.seen.read).toBe(0);
  });

  test("a store that never reads and throws: the counted body is drained too", async () => {
    const lazy = spyStore({
      upload: async () => {
        throw new MediaRefusal("busy", "Later");
      },
    });
    const metered = meteredStream(1000, 100);
    expect((await call(upload(metered.stream, { length: 1000 }), handlersWith(lazy.store))).status).toBe(503);
    expect(metered.seen.read).toBe(1000);
  });

  test("the counter's own refusal mid-body drains the rest, within the cap", async () => {
    const metered = meteredStream(MAX_BYTES * 4, 100);
    const { status } = await call(upload(metered.stream, { length: null }), handlersWith(spyStore().store));
    expect(status).toBe(413);
    expect(metered.seen.read).toBe(MAX_BYTES * 4);
  });

  test("a declared length past the cap is not read at all: the body is cancelled", async () => {
    const metered = meteredStream(DRAIN_CAP + 1);
    const { status } = await call(upload(metered.stream, { length: DRAIN_CAP + 1 }), handlersWith(spyStore().store));
    expect(status).toBe(413);
    expect(metered.seen.read).toBe(0);
    expect(metered.seen.cancelled).toBe(true);
  });
});
