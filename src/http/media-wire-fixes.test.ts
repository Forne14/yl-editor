// Inputs the package doesn't control, on the wire (spec 2026-11-media-widget §8.13 Wire and Renders).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { contractRegistry } from "../contract.ts";
import { createTestMediaStore, SAMPLE_PNG, type TestMediaStore } from "../media-test-store.ts";
import { createSqliteContentStore } from "../sqlite-store.ts";
import { makeTestDb } from "../test-support.ts";
import { MediaRefusal, type MediaFileInfo, type MediaRender, type MediaStore } from "../types.ts";
import { createContentClient, type UploadXhr, type UploadXhrProgress } from "./client.ts";
import { createContentHandlers, type ContentHandlers } from "./handlers.ts";
import { mediaFilename } from "./wire-types.ts";

const field = { key: "notes/first", path: "hero" };
let media: TestMediaStore;
let handlers: ContentHandlers;

const handlersWith = (store: MediaStore | undefined) =>
  createContentHandlers({
    store: content,
    registry: contractRegistry,
    access: { canEdit: () => ({ allowed: true }), canPublish: () => ({ allowed: true }) },
    locals: () => null,
    ...(store ? { media: { store, maxBytes: 10_000 } } : {}),
  });
let content: ReturnType<typeof createSqliteContentStore>;

beforeEach(async () => {
  content = createSqliteContentStore(makeTestDb(), contractRegistry);
  await content.create("note", "first", { title: "A", tags: [] });
  media = createTestMediaStore({ MediaRefusal, maxBytes: 10_000 });
  handlers = handlersWith(media);
});

afterEach(() => vi.restoreAllMocks());

/** A store whose every render is `render`. */
function storeAnswering(render: Record<string, unknown>): MediaStore {
  const bad = render as unknown as MediaRender;
  return {
    upload: async (body) => {
      await new Response(body).arrayBuffer();
      return { status: "ready", media: { id: "m1", render: bad, variants: null } };
    },
    resolve: async (ids) => new Map(ids.map((id) => [id, { id, render: bad, variants: null }])),
  };
}

const uploadRequest = (filename: string) =>
  new Request(`http://host/api/content/media?${new URLSearchParams(field)}`, {
    method: "POST",
    headers: {
      "X-Requested-With": "yl-editor",
      "Content-Type": "image/png",
      "X-Upload-Filename": filename,
      "Content-Length": String(SAMPLE_PNG.byteLength),
    },
    body: SAMPLE_PNG as BlobPart,
  });

const getMedia = (ids: string[]) => {
  const query = new URLSearchParams({ key: field.key });
  for (const id of ids) query.append("id", id);
  return new Request(`http://host/api/content/media?${query}`, { headers: { "X-Requested-With": "yl-editor" } });
};

describe("mediaFilename", () => {
  test("a well-formed name is kept", () => {
    expect(mediaFilename("café 1.png", "image/png")).toBe("café 1.png");
  });

  test("a lone surrogate becomes U+FFFD, so encoding it can't throw", () => {
    const name = mediaFilename("a\uD800b.png", "image/png");
    expect(name).toBe("a�b.png");
    expect(() => encodeURIComponent(name)).not.toThrow();
  });

  test("an empty or blank name becomes image.<ext from type>", () => {
    expect(mediaFilename("", "image/png")).toBe("image.png");
    expect(mediaFilename("  ", "image/jpeg")).toBe("image.jpg");
    expect(mediaFilename("", "image/svg+xml")).toBe("image.svg");
    expect(mediaFilename("", "")).toBe("image");
  });

  test("names are cut to 200 characters, keeping the extension", () => {
    const name = mediaFilename(`${"x".repeat(300)}.jpeg`, "image/jpeg");
    expect([...name]).toHaveLength(200);
    expect(name.endsWith(".jpeg")).toBe(true);
    const emoji = mediaFilename(`${"😀".repeat(300)}.png`, "image/png");
    expect([...emoji]).toHaveLength(200);
    expect(emoji.endsWith(".png")).toBe(true);
  });
});

describe("handlers", () => {
  test("an unknown route has its own code, route_not_found", async () => {
    const response = await handlers.handle(new Request("http://host/api/content/nope", { headers: {} }));
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("route_not_found");
  });

  test("an empty filename is stored as image.<ext>, a long one cut to 200 characters", async () => {
    const seen: MediaFileInfo[] = [];
    const recording: MediaStore = {
      ...media,
      upload: (body, file, ...rest) => {
        seen.push(file);
        return media.upload(body, file, ...rest);
      },
    };
    const on = handlersWith(recording);
    expect((await on.handle(uploadRequest(""))).status).toBe(201);
    expect(seen[0]?.filename).toBe("image.png");
    expect((await on.handle(uploadRequest(encodeURIComponent(`${"y".repeat(400)}.png`)))).status).toBe(201);
    expect([...(seen[1]?.filename ?? "")]).toHaveLength(200);
  });

  test("a render with a blank src is unusable: left out of GET media, a 500 on upload", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const on = handlersWith(storeAnswering({ kind: "image", src: "  ", width: 1, height: 1 }));
    expect((await on.handle(uploadRequest("a.png"))).status).toBe(500);
    const body = (await (await on.handle(getMedia(["m1"]))).json()) as { media: Record<string, unknown> };
    expect(body.media).toEqual({});
  });

  test("sources with an empty type or srcset are dropped, the rest kept", async () => {
    const on = handlersWith(
      storeAnswering({
        kind: "image",
        src: "/a",
        width: 1,
        height: 1,
        sources: [
          { type: "image/avif", srcset: "/a.avif" },
          { type: "", srcset: "/x" },
          { type: "image/webp", srcset: "" },
        ],
      }),
    );
    const body = (await (await on.handle(getMedia(["m1"]))).json()) as {
      media: Record<string, { sources?: unknown }>;
    };
    expect(body.media["m1"]?.sources).toEqual([{ type: "image/avif", srcset: "/a.avif" }]);
  });
});

describe("client", () => {
  const scripted = (body: unknown, status = 200) =>
    createContentClient({
      base: "http://host/api/content",
      fetch: async () => new Response(JSON.stringify(body), { status }),
    });

  test("route_not_found is its own code, with one developer warning per client", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = scripted({ error: { code: "route_not_found", message: "Unknown route" } }, 404);
    await expect(client.media(field.key, ["a"])).rejects.toMatchObject({ code: "route_not_found", status: 404 });
    await expect(client.media(field.key, ["b"])).rejects.toMatchObject({ code: "route_not_found" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("route");
  });

  test("a blank src is unreadable", async () => {
    const client = scripted({ media: { a: { kind: "image", src: " ", width: 1, height: 1 } } });
    expect((await client.media(field.key, ["a"])).size).toBe(0);
  });

  test("sources with an empty type or srcset are dropped", async () => {
    const client = scripted({
      media: {
        a: {
          kind: "image",
          src: "/a",
          width: 1,
          height: 1,
          sources: [
            { type: "", srcset: "/x" },
            { type: "image/avif", srcset: "/a.avif" },
          ],
        },
      },
    });
    expect((await client.media(field.key, ["a"])).get("a")?.sources).toEqual([
      { type: "image/avif", srcset: "/a.avif" },
    ]);
  });

  test("GET media is split by encoded query length as well as by count", async () => {
    const urls: string[] = [];
    const client = createContentClient({
      base: "http://host/api/content",
      fetch: async (input) => {
        urls.push(String(input));
        return new Response(JSON.stringify({ media: {} }), { status: 200 });
      },
    });
    const ids = Array.from({ length: 100 }, (_, index) => `${"é".repeat(40)}${index}`);
    await client.media(field.key, ids);
    expect(urls.length).toBeGreaterThan(1);
    for (const url of urls) expect(new URL(url).search.length).toBeLessThanOrEqual(6200);
    expect(urls.flatMap((url) => new URL(url).searchParams.getAll("id")).sort()).toEqual([...ids].sort());
  });

  test("an upload sends a well-formed, non-empty, cut filename", async () => {
    const headers: Record<string, string>[] = [];
    const xhr = (): UploadXhr => {
      const sent: Record<string, string> = {};
      headers.push(sent);
      const listeners: Record<string, ((event: UploadXhrProgress) => void)[]> = {};
      return {
        addEventListener: (type: string, listener: (event: UploadXhrProgress) => void) => {
          (listeners[type] ??= []).push(listener);
        },
        upload: { addEventListener: () => {} },
        open: () => {},
        setRequestHeader: (name: string, value: string) => {
          sent[name] = value;
        },
        send: () => {
          queueMicrotask(() =>
            listeners["load"]?.forEach((listener) => listener({ loaded: 0, total: 0, lengthComputable: false })),
          );
        },
        abort: () => {},
        status: 201,
        responseText: JSON.stringify({ media: { id: "m", render: { kind: "image", src: "/m", width: 1, height: 1 } } }),
        getResponseHeader: () => null,
      };
    };
    const client = createContentClient({ base: "http://host/api/content", xhr });
    // A Blob with a name, not a File: File's constructor would already replace a lone surrogate.
    const file = (name: string) => Object.assign(new Blob([SAMPLE_PNG as BlobPart], { type: "image/png" }), { name });
    await client.uploadMedia(field, file("a\uD800.png"));
    await client.uploadMedia(field, file(""));
    expect(decodeURIComponent(headers[0]?.["X-Upload-Filename"] ?? "")).toBe("a�.png");
    expect(decodeURIComponent(headers[1]?.["X-Upload-Filename"] ?? "")).toBe("image.png");
  });
});
