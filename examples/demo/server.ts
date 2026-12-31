// The demo site: a plain node:http server on the real SQLite store, content handlers and document access, imported
// by package self-reference so they resolve to dist/. Run `npm run build` first, then `node examples/demo/server.ts`.
// Test hooks under /__test/* exist only with DEMO_TEST_HOOKS=1; see test-hooks.ts.
//
// Media: each tenant gets an in-memory test MediaStore (src/media-test-store.ts, run straight from src/: it has only
// type imports, and is handed dist's MediaRefusal). The media routes go to a second handlers instance with the
// `media` option; uploads stream in, everything else is buffered as before. Stored files are served at /media/<id>.
// POST /__test/media (test hooks only) flips the store's switches: { process: "sync" | "async", readyAfterPolls, fail,
// busy, retryAfterMs }, plus the demo's own throttleMs (each chunk of an upload body waits that long, so a spec sees
// progress) and holdAfterBytes (an upload body is read up to that many bytes, then held until it is set back to null,
// so a spec sees a mid-upload state whatever the socket buffers swallow), any subset; it answers the mode now in force. A new store first holds two seeded images (m1, m2), which
// pages/gallery's seed names; `?media=1` renders that page, resolving its ids through the store at page render.
// `?video=1` renders pages/cover (#90): video uploads (MP4, WebM, MOV) go to a third handlers instance with a 60 MB
// limit, always through the job path, and answer a render of kind video (media-video.ts); images keep 40 MB. The
// cover's fixtures (public/video/) and uploaded videos are served with byte ranges, which WebKit needs to play them.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { MediaRefusal, type MediaRender } from "@yl/editor";
import { createContentHandlers, type ContentHandlers } from "@yl/editor/http";
import { createTestMediaStore, type TestMediaMode, type TestMediaStore } from "../../src/media-test-store.ts";
import {
  access,
  canEditAnything,
  COVER_DOC,
  PROJECT_CARDS,
  PROJECTS_DOC,
  registry,
  STORY_DOC,
  type Session,
} from "./content.ts";
import { buns, loaf, makePng } from "./media-images.ts";
import { ranged, VIDEO_MAX_BYTES, VIDEO_TYPES, withVideo } from "./media-video.ts";
import { renderPage } from "./render.ts";
import { richTextBundle } from "./richtext-bundle.ts";
import { TENANT_ID, existingTenant, tenantFor, type Tenant } from "./tenants.ts";
import { handleTestHook } from "./test-hooks.ts";
import { contentSecurityPolicy, html, json, notFound, sessionOf, tenantIdOf } from "./web.ts";

const PORT = Number(process.env["PORT"] ?? 4317);
// Loopback only: the test hooks can rewrite any tenant's database.
const HOST = "127.0.0.1";
const TEST_HOOKS = process.env["DEMO_TEST_HOOKS"] === "1";
const MAX_BODY = 1024 * 1024;
const MEDIA_MAX_BYTES = 40_000_000;
const MEDIA_ROUTES = new Set(["/api/content/media", "/api/content/media-job"]);

interface TenantMedia {
  store: TestMediaStore;
  handlers: ContentHandlers;
  /** The same store with the video limit, for uploads whose Content-Type is a video type. */
  videoHandlers: ContentHandlers;
  /** Demo switch (`POST /__test/media { throttleMs }`): each chunk of an upload body waits this long, so a spec sees progress. */
  throttleMs: number;
  /**
   * Demo switch (`POST /__test/media { holdAfterBytes }`): an upload body is read up to this many bytes, then waits
   * until it is set back to null. Bound: every held read wakes at that release, or when its request ends.
   */
  holdAfterBytes: number | null;
  /** The reads held now, woken by the release. */
  held: Set<() => void>;
}

// Keyed by the tenant object, so a dropped or reset tenant starts with a fresh media store too.
const tenantMedia = new WeakMap<Tenant, Promise<TenantMedia>>();

/** The images every new media store holds first, so `SEEDED_MEDIA`'s ids (m1, m2) resolve. */
const SEED_IMAGES = [
  { filename: "sourdough-loaf.png", bytes: makePng(320, 180, loaf) },
  { filename: "cardamom-buns.png", bytes: makePng(240, 140, buns) },
];

async function seedMedia(store: TestMediaStore): Promise<void> {
  const signal = new AbortController().signal;
  for (const image of SEED_IMAGES) {
    const body = new Blob([new Uint8Array(image.bytes)]).stream();
    const info = { filename: image.filename, type: "image/png", size: image.bytes.length };
    await store.upload(body, info, { key: "pages/gallery", path: "seed" }, { signal });
  }
}

function mediaFor(tenant: Tenant): Promise<TenantMedia> {
  let media = tenantMedia.get(tenant);
  if (!media) {
    const store = withVideo(createTestMediaStore({ MediaRefusal, maxBytes: MEDIA_MAX_BYTES }), MediaRefusal);
    const handlersFor = (maxBytes: number) =>
      createContentHandlers({
        store: tenant.store,
        registry,
        access,
        locals: (request) => sessionOf(request),
        actor: (locals) => (locals as Session).actor,
        media: { store, maxBytes },
      });
    const handlers = handlersFor(MEDIA_MAX_BYTES);
    const videoHandlers = handlersFor(VIDEO_MAX_BYTES);
    media = seedMedia(store).then(() => ({
      store,
      handlers,
      videoHandlers,
      throttleMs: 0,
      holdAfterBytes: null,
      held: new Set(),
    }));
    tenantMedia.set(tenant, media);
  }
  return media;
}

/** The body of an upload, each chunk held back by the tenant's throttle (0: as it comes). */
function throttled(body: IncomingMessage, tenantId: string): ReadableStream<Uint8Array> {
  const tenant = existingTenant(tenantId);
  const media = tenant ? tenantMedia.get(tenant) : undefined;
  // Pulled, not pushed: Readable.toWeb keeps enqueueing after a cancel (a browser's aborted upload) and throws
  // "Controller is already closed" out of the server.
  const chunks = body[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let read = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const settings = media ? await media : undefined;
        // Held: nothing more is read until the spec releases it (or the request goes away).
        while (settings && settings.holdAfterBytes !== null && read >= settings.holdAfterBytes && !body.destroyed) {
          await new Promise<void>((resolve) => {
            const wake = () => {
              settings.held.delete(wake);
              body.off("close", wake);
              resolve();
            };
            settings.held.add(wake);
            body.once("close", wake);
          });
        }
        const { value, done } = await chunks.next();
        if (done) return controller.close();
        read += value.length;
        const throttleMs = settings?.throttleMs ?? 0;
        if (throttleMs > 0) await new Promise((resolve) => setTimeout(resolve, throttleMs));
        controller.enqueue(new Uint8Array(value));
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await chunks.return?.();
      body.destroy();
    },
  });
}

/** The renders of a page's media values, resolved at page render as a host would. */
async function resolveMedia(tenant: Tenant, values: unknown[]): Promise<Map<string, MediaRender>> {
  const ids = values.flatMap((value) => {
    const id = typeof value === "object" && value !== null ? (value as { id?: unknown }).id : value;
    return typeof id === "string" && id !== "" ? [id] : [];
  });
  if (ids.length === 0) return new Map();
  const { store } = await mediaFor(tenant);
  const found = await store.resolve([...new Set(ids)]);
  return new Map([...found].map(([id, media]) => [id, media.render]));
}

const isMediaUpload = (method: string, url: string) =>
  method === "POST" && new URL(url).pathname === "/api/content/media";

async function setMediaMode(request: Request, tenant: Tenant): Promise<Response> {
  const media = await mediaFor(tenant);
  const { store } = media;
  const body = (await request.json().catch(() => ({}))) as Partial<TestMediaMode> & {
    throttleMs?: unknown;
    holdAfterBytes?: unknown;
  };
  if (typeof body.throttleMs === "number" && body.throttleMs >= 0) media.throttleMs = body.throttleMs;
  if (typeof body.holdAfterBytes === "number" && body.holdAfterBytes >= 0) media.holdAfterBytes = body.holdAfterBytes;
  if (body.holdAfterBytes === null) {
    media.holdAfterBytes = null;
    for (const wake of [...media.held]) wake();
  }
  if (body.process === "sync" || body.process === "async") store.mode.process = body.process;
  if (typeof body.readyAfterPolls === "number") store.mode.readyAfterPolls = body.readyAfterPolls;
  if (typeof body.fail === "string" || body.fail === null) store.mode.fail = body.fail;
  if (typeof body.busy === "number") store.mode.busy = body.busy;
  if (typeof body.retryAfterMs === "number") store.mode.retryAfterMs = body.retryAfterMs;
  return json({ ...store.mode, throttleMs: media.throttleMs, holdAfterBytes: media.holdAfterBytes });
}

async function serveMedia(request: Request, tenant: Tenant, id: string): Promise<Response> {
  const file = (await mediaFor(tenant)).store.file(id);
  if (!file) return notFound();
  if (file.type.startsWith("video/")) return ranged(request, file.bytes, file.type);
  return new Response(file.bytes as BlobPart, { headers: { "content-type": file.type, "cache-control": "no-cache" } });
}

const publicDirectory = fileURLToPath(new URL("./public/", import.meta.url));
const videoDirectory = fileURLToPath(new URL("./public/video/", import.meta.url));
const VIDEO_FILES: Record<string, string> = {
  "loop.mp4": "video/mp4",
  "loop.webm": "video/webm",
  "other.mp4": "video/mp4",
  "poster.webp": "image/webp",
};

/** The cover's fixtures, by name from a fixed list, with byte ranges. */
async function serveVideoFixture(request: Request, name: string): Promise<Response> {
  const type = VIDEO_FILES[name];
  if (!type) return notFound();
  return ranged(request, new Uint8Array(await readFile(`${videoDirectory}${name}`)), type);
}
const distDirectory = fileURLToPath(new URL("../../dist/", import.meta.url));
const themesDirectory = fileURLToPath(new URL("../themes/", import.meta.url));

const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

async function toRequest(message: IncomingMessage): Promise<Request> {
  const url = `http://${message.headers.host ?? `${HOST}:${PORT}`}${message.url ?? "/"}`;
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  const method = message.method ?? "GET";
  if (method === "GET" || method === "HEAD") return new Request(url, { method, headers });
  // An upload streams through to the handlers, which count its bytes against their own limit.
  if (isMediaUpload(method, url)) {
    const body = throttled(message, tenantIdOf(message));
    return new Request(url, { method, headers, body, duplex: "half" } as RequestInit);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of message as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("Body too large");
    chunks.push(chunk);
  }
  return new Request(url, { method, headers, body: Buffer.concat(chunks) });
}

async function send(response: Response, out: ServerResponse, tenantId: string): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => {
    if (name !== "set-cookie") headers[name] = value;
  });
  const setCookies = response.headers.getSetCookie();
  if (setCookies.length > 0) headers["set-cookie"] = setCookies;
  headers["content-security-policy"] = contentSecurityPolicy(tenantId);
  headers["x-content-type-options"] = "nosniff";
  headers["cache-control"] ??= "no-store";
  out.writeHead(response.status, headers);
  out.end(Buffer.from(await response.arrayBuffer()));
}

/** A file under `directory`, or null when the path escapes it or names nothing servable. */
async function staticFile(directory: string, relativePath: string): Promise<Response | null> {
  const type = CONTENT_TYPES[extname(relativePath)];
  if (!type) return null;
  const path = resolve(directory, relativePath);
  if (!path.startsWith(directory.endsWith(sep) ? directory : directory + sep)) return null;
  try {
    return new Response(await readFile(path), { headers: { "content-type": type, "cache-control": "no-cache" } });
  } catch {
    return null;
  }
}

async function renderHome(request: Request, tenant: Tenant): Promise<Response> {
  const url = new URL(request.url);
  const session = sessionOf(request);
  const editing = url.searchParams.get("edit") === "1" && canEditAnything(session);
  // Editors see drafts; visitors see what is live. Unvalidated, so a broken row renders instead of failing the page.
  const read = (key: string) => tenant.store.get(key, { draft: editing, unvalidated: true, includeRetired: editing });
  const lists = url.searchParams.get("lists") === "1";
  const rowlist = url.searchParams.get("rowlist") === "1";
  const stackTwice = url.searchParams.get("stack") === "2";
  const stack = url.searchParams.get("stack") === "1" || stackTwice;
  const valuelist = url.searchParams.get("valuelist") === "1";
  const nolead = url.searchParams.get("nolead") === "1";
  const groups = url.searchParams.get("groups") === "1";
  const media = url.searchParams.get("media") === "1";
  const video = url.searchParams.get("video") === "1";
  const publishrule = url.searchParams.get("publishrule") === "1";
  const seo = url.searchParams.get("seo") === "1";
  // The only accepted value; it picks a stylesheet from a fixed list and is never put into the page as given.
  const theme = url.searchParams.get("theme") === "editorial" ? ("editorial" as const) : undefined;
  const [home, about, settings, team, crew, stackDoc, gallery, projects, story, cover, ...projectCards] =
    await Promise.all([
      read("pages/home"),
      read("pages/about"),
      read("settings/site"),
      lists ? read("pages/team") : null,
      rowlist ? read("pages/crew") : null,
      stack ? read("pages/stack") : null,
      media ? read("pages/gallery") : null,
      valuelist ? read(PROJECTS_DOC) : null,
      publishrule ? read(STORY_DOC) : null,
      video ? read(COVER_DOC) : null,
      ...Object.keys(PROJECT_CARDS).map((slug) => (valuelist ? read(`pages/${slug}`) : null)),
    ]);
  const cards = Object.fromEntries(
    Object.keys(PROJECT_CARDS).map((slug, index) => [slug, projectCards[index] ?? null]),
  );
  const scheduling = url.searchParams.get("scheduling") === "1";
  const richtextFallback = url.searchParams.get("richtext") === "fallback";
  // Ids become URLs at page render, through the store's resolve, as a host's page would.
  const field = (document: { payload: unknown } | null, name: string) =>
    typeof document?.payload === "object" && document.payload !== null
      ? (document.payload as Record<string, unknown>)[name]
      : undefined;
  const renders =
    media || video
      ? await resolveMedia(tenant, [
          ...(media ? [field(gallery, "hero"), field(gallery, "card"), field(settings, "logo")] : []),
          ...(video ? [field(cover, "still"), field(cover, "loop"), field(cover, "clip")] : []),
        ])
      : new Map<string, MediaRender>();
  const timeout = Number(url.searchParams.get("mediaJobTimeout"));
  // Test-only: the hero's maxBytes hint, so a spec can upload a body larger than any socket buffer.
  const heroMaxBytes = Number(url.searchParams.get("heroMaxBytes"));
  return html(
    renderPage(
      { home, about, settings, team, crew, stack: stackDoc, gallery, projects, cards, story, cover },
      {
        session,
        editing,
        scheduling,
        richtextFallback,
        lists,
        rowlist,
        stack,
        stackTwice,
        valuelist,
        nolead,
        groups,
        media,
        video,
        publishrule,
        seo,
        ...(theme ? { theme } : {}),
        renders,
        ...(Number.isFinite(timeout) && timeout > 0 ? { mediaJobTimeoutMs: timeout } : {}),
        ...(Number.isSafeInteger(heroMaxBytes) && heroMaxBytes > 0 ? { heroMaxBytes } : {}),
      },
    ),
  );
}

async function recordCspReport(request: Request): Promise<Response> {
  const tenantId = new URL(request.url).searchParams.get("tenant") ?? "";
  let report: unknown;
  try {
    report = JSON.parse(await request.text());
  } catch {
    report = { unparsed: true };
  }
  const tenant = TENANT_ID.test(tenantId) ? existingTenant(tenantId) : undefined;
  if (tenant) tenant.cspReports.push(report);
  else console.warn(`[demo] CSP report for unknown tenant ${tenantId}: ${JSON.stringify(report)}`);
  return new Response(null, { status: 204 });
}

async function route(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  const tenantId = tenantIdOf(request);

  if (pathname === "/healthz") return new Response("ok", { headers: { "content-type": "text/plain" } });
  if (pathname === "/__csp-report" && request.method === "POST") return recordCspReport(request);
  if (pathname === "/__test/media" && request.method === "POST")
    return TEST_HOOKS ? setMediaMode(request, await tenantFor(tenantId, sessionOf)) : notFound();
  if (pathname.startsWith("/__test/")) return TEST_HOOKS ? handleTestHook(request, tenantId) : notFound();
  if (MEDIA_ROUTES.has(pathname)) {
    const media = await mediaFor(await tenantFor(tenantId, sessionOf));
    const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    const isVideo = request.method === "POST" && VIDEO_TYPES.has(type);
    return (isVideo ? media.videoHandlers : media.handlers).handle(request);
  }
  if (pathname.startsWith("/api/content/")) return (await tenantFor(tenantId, sessionOf)).handlers.handle(request);
  if (request.method !== "GET") return notFound();
  if (pathname.startsWith("/media/"))
    return serveMedia(request, await tenantFor(tenantId, sessionOf), pathname.slice("/media/".length));
  if (pathname.startsWith("/video/")) return serveVideoFixture(request, pathname.slice("/video/".length));
  if (pathname === "/") return renderHome(request, await tenantFor(tenantId, sessionOf));
  if (pathname === "/richtext.js") {
    return new Response(await richTextBundle(), {
      headers: { "content-type": CONTENT_TYPES[".js"] ?? "text/javascript", "cache-control": "no-cache" },
    });
  }
  if (pathname.startsWith("/pkg/")) {
    return (await staticFile(distDirectory, decodeURIComponent(pathname.slice("/pkg/".length)))) ?? notFound();
  }
  if (pathname.startsWith("/themes/")) {
    return (await staticFile(themesDirectory, decodeURIComponent(pathname.slice("/themes/".length)))) ?? notFound();
  }
  return (await staticFile(publicDirectory, decodeURIComponent(pathname.slice(1)))) ?? notFound();
}

const server = createServer((message, out) => {
  const tenantId = tenantIdOf(message);
  toRequest(message)
    .then(route)
    .catch((error: unknown) => {
      console.error("[demo]", error);
      return new Response("Internal error", { status: 500, headers: { "content-type": "text/plain" } });
    })
    .then((response) => send(response, out, tenantId))
    .catch((error: unknown) => {
      console.error("[demo] could not respond", error);
      out.destroy();
    });
});

// Node closes an idle keep-alive socket after 5s by default. A browser or Playwright request that reuses the socket just
// as it closes fails with ECONNRESET, and POSTs aren't retried: a pause of a few seconds mid-test (a slow step on a
// loaded machine) turned into a failed save. Outlast any one test's idle gaps instead.
server.keepAliveTimeout = 120_000;
server.headersTimeout = 121_000;

server.listen(PORT, HOST, () => {
  console.log(`Demo on http://${HOST}:${PORT}/${TEST_HOOKS ? " (test hooks on)" : ""}`);
});
