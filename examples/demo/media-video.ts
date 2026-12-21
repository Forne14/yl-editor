// The demo's video uploads (#90): a MediaStore over the test store that takes MP4, WebM and MOV through the job path
// and answers a render of kind video with the uploaded file as its one source and a fixed poster. No transcoding: the
// file is served back as it came. Images go to the test store unchanged, so its ids (m1, m2, then m3 onwards for
// uploads) don't move; videos get ids of their own (v1 onwards), and `loop` is the cover's seeded loop, served from
// public/video/.
import type { MediaRender } from "@yl/editor";
import type { TestMediaStore, TestMediaVariants } from "../../src/media-test-store.ts";
import type { MediaJobState, MediaRefusal, ResolvedMedia } from "../../src/types.ts";

export const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
/** Above the 50 MB a local preview goes up to (R6), so the 40 MB e2e file is taken. Images keep the test store's 40 MB. */
export const VIDEO_MAX_BYTES = 60_000_000;
/** The poster every uploaded video's render carries: the demo makes none from the file. */
export const VIDEO_POSTER = "/video/poster.webp";

/** The cover loop's render: two sources of the same clip and its poster, the fixtures in public/video/. */
export const LOOP_RENDER: MediaRender = {
  kind: "video",
  src: "/video/loop.mp4",
  sources: [
    { type: "video/mp4", srcset: "/video/loop.mp4" },
    { type: "video/webm", srcset: "/video/loop.webm" },
  ],
  poster: VIDEO_POSTER,
  width: 320,
  height: 180,
  filename: "loop.mp4",
};
export const LOOP_ID = "loop";

const isVideo = (type: string) => VIDEO_TYPES.has(type.split(";")[0]?.trim().toLowerCase() ?? "");

interface VideoJob {
  field: { key: string; path: string };
  polls: number;
  readyAfter: number;
  fail: string | null;
  filename: string;
  media: ResolvedMedia<TestMediaVariants>;
  bytes: Uint8Array;
  settled: MediaJobState<TestMediaVariants> | null;
}

/** `base` plus video uploads, which always answer `processing` and settle after the base's `readyAfterPolls`. */
export function withVideo(base: TestMediaStore, Refusal: typeof MediaRefusal): TestMediaStore {
  const stored = new Map<string, { media: ResolvedMedia<TestMediaVariants>; bytes: Uint8Array }>();
  const jobs = new Map<string, VideoJob>();
  let next = 0;

  const tooLarge = () =>
    new Refusal("too_large", `The file is over ${VIDEO_MAX_BYTES} bytes`, { limit: VIDEO_MAX_BYTES });

  const read = async (body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<Uint8Array> => {
    const reader = body.getReader();
    const stop = () => void reader.cancel(signal.reason).catch(() => {});
    signal.addEventListener("abort", stop);
    if (signal.aborted) stop();
    try {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (signal.aborted) throw signal.reason;
        if (done) break;
        size += value.byteLength;
        if (size > VIDEO_MAX_BYTES) {
          await reader.cancel().catch(() => {});
          throw tooLarge();
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  };

  const store: TestMediaStore = {
    get mode() {
      return base.mode;
    },
    file: (id) => {
      const entry = stored.get(id);
      return entry ? { bytes: entry.bytes, type: entry.media.variants.original.type } : base.file(id);
    },
    count: () => base.count() + stored.size,
    accept: (field, file, context) => {
      if (!isVideo(file.type)) return base.accept(field, file, context);
      if (file.size !== null && file.size > VIDEO_MAX_BYTES) throw tooLarge();
    },
    upload: async (body, file, field, context) => {
      if (!isVideo(file.type)) return base.upload(body, file, field, context);
      const bytes = await read(body, context.signal);
      if (bytes.byteLength === 0) throw new Refusal("invalid", "the video is empty");
      const id = `v${++next}`;
      const type = file.type.split(";")[0]?.trim().toLowerCase() ?? "video/mp4";
      const filename = file.filename.split(/[/\\]/).pop()?.trim() || undefined;
      const media: ResolvedMedia<TestMediaVariants> = {
        id,
        render: {
          kind: "video",
          src: `/media/${id}`,
          sources: [{ type, srcset: `/media/${id}` }],
          poster: VIDEO_POSTER,
          width: 320,
          height: 180,
          ...(filename !== undefined ? { filename } : {}),
        },
        variants: { original: { type, bytes: bytes.byteLength } },
      };
      const job = `vj${next}`;
      jobs.set(job, {
        field: { key: field.key, path: field.path },
        polls: 0,
        readyAfter: Math.max(1, base.mode.readyAfterPolls),
        fail: base.mode.fail,
        filename: filename ?? "the file",
        media,
        bytes,
        settled: null,
      });
      return { status: "processing", job, retryAfterMs: base.mode.retryAfterMs };
    },
    job: async (id, field) => {
      const job = jobs.get(id);
      if (!job) return base.job(id, field);
      if (job.field.key !== field.key || job.field.path !== field.path) return null;
      if (job.settled) return job.settled;
      job.polls++;
      if (job.polls < job.readyAfter) return { status: "processing", progress: job.polls / job.readyAfter };
      if (job.fail !== null)
        job.settled = {
          status: "failed",
          reason: job.fail,
          message: `The server couldn't process ${job.filename}: ${job.fail}.`,
        };
      else {
        stored.set(job.media.id, { media: job.media, bytes: job.bytes });
        job.settled = { status: "ready", media: job.media };
      }
      return job.settled;
    },
    cancelJob: async (id, field) => {
      const job = jobs.get(id);
      if (!job) return base.cancelJob(id, field);
      if (job.field.key === field.key && job.field.path === field.path && !job.settled) jobs.delete(id);
    },
    resolve: async (ids) => {
      const found = await base.resolve(ids.filter((id) => id !== LOOP_ID && !stored.has(id)));
      for (const id of ids) {
        if (id === LOOP_ID)
          found.set(id, { id, render: LOOP_RENDER, variants: { original: { type: "video/mp4", bytes: 0 } } });
        const entry = stored.get(id);
        if (entry) found.set(id, entry.media);
      }
      return found;
    },
  };
  return store;
}

/** A 206 for a `Range: bytes=a-b` request, else a 200 with Accept-Ranges: WebKit plays video only from a server that takes ranges. */
export function ranged(request: Request, bytes: Uint8Array, type: string): Response {
  const size = bytes.byteLength;
  const headers = { "content-type": type, "accept-ranges": "bytes", "cache-control": "no-cache" };
  const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
  if (!match) return new Response(bytes as BlobPart, { headers: { ...headers, "content-length": String(size) } });
  const [, from = "", to = ""] = match;
  const start = from === "" ? Math.max(0, size - Number(to)) : Number(from);
  const end = from === "" || to === "" ? size - 1 : Math.min(Number(to), size - 1);
  if (start > end || start >= size)
    return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
  return new Response(bytes.slice(start, end + 1) as BlobPart, {
    status: 206,
    headers: {
      ...headers,
      "content-range": `bytes ${start}-${end}/${size}`,
      "content-length": String(end - start + 1),
    },
  });
}
