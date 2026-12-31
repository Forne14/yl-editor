// @vitest-environment happy-dom
// The media content render. happy-dom has no layout or image loading: this proves which markup is written and given
// back, not how a browser shows it (the e2e specs in PR 3 do that).
import { afterEach, beforeEach, describe, expect, test, vi, type MockInstance } from "vitest";
import type { WireMediaRender } from "../http/wire-types.ts";
import {
  anchorElement,
  applyRender,
  checkMediaField,
  createMediaRenderer,
  createMediaWarnings,
  dispatchMediaChange,
  findTarget,
  emptyKind,
  markEmpty,
  previewSource,
  seenBox,
  refreshEmpty,
  restoreRender,
  type MediaChangeDetail,
} from "./media-render.ts";
import type { CanonicalMedia } from "./media-value.ts";

let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

/** Parses `html` into the body and returns its first `[data-edit-field]`. */
function field(html: string): HTMLElement {
  document.body.innerHTML = html;
  const node = document.querySelector<HTMLElement>("[data-edit-field]");
  if (!node) throw new Error("no field");
  return node;
}

const render: WireMediaRender = {
  kind: "image",
  src: "/m/2.jpg",
  srcset: "/m/2-800.jpg 800w",
  width: 1600,
  height: 900,
};
const media = (id: string, alt: string | null = "New", decorative = false): CanonicalMedia => ({ id, alt, decorative });
const F = 'data-edit-field="page/home:hero" data-edit-type="media"';

describe("findTarget", () => {
  test("the field itself when it is an img, picture or video", () => {
    expect(findTarget(field(`<img ${F} src="/a.jpg">`)).kind).toBe("img");
    expect(
      findTarget(field(`<picture ${F}><source srcset="/a.webp" type="image/webp"><img src="/a.jpg"></picture>`)).kind,
    ).toBe("picture");
    expect(findTarget(field(`<video ${F}></video>`)).kind).toBe("video");
  });

  test("a picture without an img gets no render", () => {
    expect(findTarget(field(`<picture ${F}><source srcset="/a.webp"></picture>`))).toMatchObject({
      kind: "none",
      reason: "picture-without-img",
    });
  });

  test("a wrapper's one image, picture or video", () => {
    const img = findTarget(field(`<figure ${F}><img src="/a.jpg"></figure>`));
    expect(img.kind).toBe("img");
    const picture = findTarget(field(`<div ${F}><picture><img src="/a.jpg"></picture></div>`));
    expect(picture.kind).toBe("picture");
  });

  test("a wrapper is empty when it has no element children outside .cms-root", () => {
    expect(findTarget(field(`<div ${F}></div>`)).kind).toBe("empty");
    expect(findTarget(field(`<div ${F}>Add a photo <div class="cms-root cms-item-bar"><img></div></div>`)).kind).toBe(
      "empty",
    );
  });

  test("other content, several candidates or svg/canvas/iframe mean other", () => {
    expect(findTarget(field(`<div ${F}><span>Hi</span></div>`))).toMatchObject({ kind: "none", reason: "other" });
    expect(findTarget(field(`<div ${F}><img><img></div>`))).toMatchObject({ kind: "none", reason: "many" });
    for (const tag of ["svg", "canvas", "object", "embed", "iframe"])
      expect(findTarget(field(`<div ${F}><${tag}></${tag}></div>`))).toMatchObject({ kind: "none", reason: "other" });
    expect(findTarget(field(`<canvas ${F}></canvas>`))).toMatchObject({ kind: "none", reason: "other" });
  });

  test("M10: fallback content inside a video is not a candidate", () => {
    const node = field(`<div ${F}><video><source src="/a.mp4"><img src="/fallback.jpg"></video></div>`);
    expect(findTarget(node).kind).toBe("video");
  });

  test("candidates inside another field are skipped", () => {
    const target = findTarget(
      field(
        `<figure ${F}><img src="/a.jpg"><div data-edit-field="page/home:icon" data-edit-type="text"><img></div></figure>`,
      ),
    );
    expect(target.kind).toBe("img");
  });

  test("a media field inside a media field: the outer gets no render", () => {
    const outer = field(
      `<div ${F}><div data-edit-field="page/home:inner" data-edit-type="media"><img src="/a.jpg"></div></div>`,
    );
    expect(findTarget(outer)).toMatchObject({ kind: "none", reason: "nested" });
  });

  test("worked out again from the markup each call", () => {
    const node = field(`<div ${F}></div>`);
    expect(findTarget(node).kind).toBe("empty");
    node.append(document.createElement("img"));
    expect(findTarget(node).kind).toBe("img");
  });
});

describe("warnings", () => {
  const messages = () => warn.mock.calls.map((call) => String(call[0]));

  test("each kind warns once per field per mount, and a new instance warns again", () => {
    const node = field(`<div ${F}><span>Hi</span></div>`);
    const warnings = createMediaWarnings();
    checkMediaField(node, warnings);
    checkMediaField(node, warnings);
    expect(messages()).toHaveLength(1);
    expect(messages()[0]).toContain("cms:change");
    checkMediaField(node, createMediaWarnings());
    expect(messages()).toHaveLength(2);
  });

  test.each([
    ["nested", `<div ${F}><div data-edit-field="page/home:in" data-edit-type="media"><img></div></div>`, "inside"],
    ["picture without img", `<picture ${F}><source srcset="/a.webp"></picture>`, "<img>"],
    ["a lazy loader", `<img ${F} data-src="/a.jpg">`, "data-src"],
    ["a video lazy loader", `<video ${F}><source data-src="/a.mp4" type="video/mp4"></video>`, "data-src"],
    ["a video with src and sources", `<video ${F} src="/a.mp4"><source src="/a.webm"></video>`, "src wins"],
    ["an autoplay video that isn't muted", `<video ${F} autoplay></video>`, "muted"],
    ["video art direction", `<video ${F}><source media="(min-width: 40em)" src="/w.mp4"></video>`, "media"],
    ["a video that is a list item", `<video ${F} data-edit-item="page/home:list[_key=a]"></video>`, "data-edit-item"],
    [
      "art direction",
      `<picture ${F}><source media="(min-width: 40em)" srcset="/w.jpg"><img src="/a.jpg"></picture>`,
      "media",
    ],
    ["an img that is a list item", `<img ${F} data-edit-item="page/home:list[_key=a]" src="/a.jpg">`, "data-edit-item"],
  ])("%s warns", (_name, html, fragment) => {
    checkMediaField(field(html), createMediaWarnings());
    expect(messages().some((message) => message.includes(fragment))).toBe(true);
  });

  test("each video warning has its own kind (M14), and a plain video field warns nothing", () => {
    checkMediaField(
      field(`<video ${F} autoplay muted loop playsinline><source src="/a.mp4"></video>`),
      createMediaWarnings(),
    );
    expect(messages()).toEqual([]);
    const node = field(`<video ${F} autoplay src="/a.mp4" data-src="/b.mp4"><source src="/a.webm"></video>`);
    checkMediaField(node, createMediaWarnings());
    expect(messages()).toHaveLength(3);
  });

  test("autoplay without muted reads the muted property, not the attribute (M14: React sets only the property)", () => {
    const node = field(`<video ${F} autoplay></video>`) as HTMLVideoElement;
    node.muted = true;
    checkMediaField(node, createMediaWarnings());
    expect(messages()).toEqual([]);
  });

  test("an inline or display: contents wrapper warns, an img field does not", () => {
    checkMediaField(field(`<span ${F} style="display: contents"></span>`), createMediaWarnings());
    expect(messages().some((message) => message.includes("display: contents"))).toBe(true);
    expect(messages().join()).toContain("the popover opens under it only when the field has no box");
    warn.mockClear();
    checkMediaField(field(`<img ${F} src="/a.jpg">`), createMediaWarnings());
    expect(messages()).toEqual([]);
  });
});

describe("box and preview", () => {
  test("the anchor is the field, or the target when the field has no client rects", () => {
    const node = field(`<span ${F} style="display: contents"><img src="/a.jpg"></span>`);
    vi.spyOn(node, "getClientRects").mockReturnValue([] as unknown as DOMRectList);
    expect(anchorElement(node)).toBe(node.querySelector("img"));
    const block = field(`<div ${F}><img src="/a.jpg"></div>`);
    vi.spyOn(block, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    expect(anchorElement(block)).toBe(block);
  });

  // #102, review round 1 finding 1: what the badge and a sign are placed from.
  test.each<[string, string, string]>([
    ["a block wrapper keeps its own box", `<div ${F}><img></div>`, "div"],
    ["an inline-block wrapper keeps its own box", `<span ${F} style="display: inline-block"><img></span>`, "span"],
    ["a block wrapper around a picture keeps its own box", `<div ${F}><picture><img></picture></div>`, "div"],
    ["an inline wrapper is seen as its image", `<span ${F} style="display: inline"><img></span>`, "img"],
    ["a display: contents wrapper is seen as its image", `<div ${F} style="display: contents"><img></div>`, "img"],
    ["a display: contents wrapper, as its video", `<div ${F} style="display: contents"><video></video></div>`, "video"],
    ["a picture is seen as its image", `<picture ${F} style="display: inline"><img></picture>`, "img"],
    // Round 2 of #115: the outline is drawn on the block, whose empty image may have no size.
    ["a picture made a block keeps its own box", `<picture ${F} style="display: block"><img></picture>`, "picture"],
    ["an image is its own box", `<img ${F}>`, "img"],
    ["an empty inline wrapper has only its own", `<span ${F} style="display: inline"></span>`, "span"],
    [
      "a text field keeps its own, whatever is in it",
      `<span data-edit-field="k:t" data-edit-type="text" style="display: inline"><img></span>`,
      "span",
    ],
  ])("%s", (_name, html, tag) => {
    const node = field(html);
    // happy-dom lays nothing out: every image and video gets a size.
    for (const media of document.querySelectorAll("img, video"))
      media.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100);
    expect(seenBox(node)).toBe(node.localName === tag ? node : node.querySelector(tag));
  });

  test.each<[string, DOMRect]>([
    ["no box, or one of no size", new DOMRect(30, 40, 0, 0)],
    ["no height", new DOMRect(30, 40, 200, 0)],
  ])("a wrapper whose image has %s is seen as itself", (_name, box) => {
    const node = field(`<a ${F} style="display: inline; padding: 20px"><img alt=""></a>`);
    (node.querySelector("img") as HTMLImageElement).getBoundingClientRect = () => box;
    expect(seenBox(node)).toBe(node);
  });

  test("the preview is currentSrc, else the src attribute, else none", () => {
    const node = field(`<div ${F}><img src="/a.jpg"></div>`);
    const img = node.querySelector("img") as HTMLImageElement;
    Object.defineProperty(img, "currentSrc", { value: "http://x/a-800.jpg", configurable: true });
    expect(previewSource(findTarget(node))).toBe("http://x/a-800.jpg");
    Object.defineProperty(img, "currentSrc", { value: "", configurable: true });
    expect(previewSource(findTarget(node))).toBe("/a.jpg");
    expect(previewSource(findTarget(field(`<div ${F}></div>`)))).toBeNull();
  });
});

describe("applyRender on an img", () => {
  test("writes src, srcset and alt, and nothing else", () => {
    const node = field(
      `<img ${F} src="/a.jpg" alt="Old" class="hero" sizes="100vw" loading="lazy" decoding="async" style="color: red">`,
    );
    const before = node.outerHTML;
    applyRender(findTarget(node), render, media("m2"));
    expect(node.getAttribute("src")).toBe("/m/2.jpg");
    expect(node.getAttribute("srcset")).toBe("/m/2-800.jpg 800w");
    expect(node.getAttribute("alt")).toBe("New");
    for (const name of ["class", "sizes", "loading", "decoding", "style"])
      expect(node.getAttribute(name)).toBe(
        new DOMParser().parseFromString(before, "text/html").body.firstElementChild?.getAttribute(name),
      );
    expect(node.hasAttribute("width")).toBe(false);
    expect(node.hasAttribute("height")).toBe(false);
  });

  test("removes srcset when the render has none", () => {
    const node = field(`<img ${F} src="/a.jpg" srcset="/a-400.jpg 400w">`);
    applyRender(findTarget(node), { kind: "image", src: "/b.jpg", width: 2, height: 1 }, media("m2"));
    expect(node.hasAttribute("srcset")).toBe(false);
  });

  test("keeps the host's width and sets height from the render's aspect ratio", () => {
    const node = field(`<img ${F} src="/a.jpg" width="800" height="800">`);
    applyRender(findTarget(node), render, media("m2"));
    expect(node.getAttribute("width")).toBe("800");
    expect(node.getAttribute("height")).toBe("450");
  });

  test("writes only the size attributes the host had", () => {
    const widthOnly = field(`<img ${F} src="/a.jpg" width="800">`);
    applyRender(findTarget(widthOnly), render, media("m2"));
    expect(widthOnly.hasAttribute("height")).toBe(false);
    const heightOnly = field(`<img ${F} src="/a.jpg" height="300">`);
    applyRender(findTarget(heightOnly), render, media("m2"));
    expect(heightOnly.getAttribute("height")).toBe("300");
    expect(heightOnly.hasAttribute("width")).toBe(false);
  });

  test("decorative writes an empty alt", () => {
    const node = field(`<img ${F} src="/a.jpg" alt="Old">`);
    applyRender(findTarget(node), render, media("m2", "held", true));
    expect(node.getAttribute("alt")).toBe("");
  });

  test("an alt-only change writes only alt, even when the host's src differs from the render", () => {
    const node = field(`<img ${F} src="/host-crop.jpg" srcset="/host 1x" alt="Old" width="10" height="10">`);
    const write = applyRender(findTarget(node), render, media("m1", "New"), { previous: media("m1", "Old") });
    expect(node.getAttribute("src")).toBe("/host-crop.jpg");
    expect(node.getAttribute("srcset")).toBe("/host 1x");
    expect(node.getAttribute("height")).toBe("10");
    expect(node.getAttribute("alt")).toBe("New");
    expect(write.changes).toHaveLength(1);
  });

  test("sources are ignored on an img target", () => {
    const node = field(`<img ${F} src="/a.jpg">`);
    applyRender(findTarget(node), { ...render, sources: [{ type: "image/avif", srcset: "/m/2.avif" }] }, media("m2"));
    expect(node.parentElement?.querySelector("source")).toBeNull();
  });

  test("no value never empties an img field", () => {
    const node = field(`<img ${F} src="/a.jpg">`);
    const write = applyRender(findTarget(node), undefined, null);
    expect(node.isConnected).toBe(true);
    expect(node.getAttribute("src")).toBe("/a.jpg");
    expect(write.changes).toEqual([]);
  });

  test("no render (GET media failed or missing the id) writes nothing", () => {
    const node = field(`<img ${F} src="/a.jpg">`);
    expect(applyRender(findTarget(node), null, media("m2")).changes).toEqual([]);
    expect(node.getAttribute("src")).toBe("/a.jpg");
  });

  test("a video render or a video target writes nothing", () => {
    const node = field(`<img ${F} src="/a.jpg">`);
    expect(applyRender(findTarget(node), { ...render, kind: "video" }, media("m2")).changes).toEqual([]);
    const video = field(`<video ${F} src="/a.mp4"></video>`);
    expect(applyRender(findTarget(video), render, media("m2")).changes).toEqual([]);
    expect(video.getAttribute("src")).toBe("/a.mp4");
  });

  test("an other target writes nothing", () => {
    const node = field(`<div ${F}><span>x</span></div>`);
    const html = node.innerHTML;
    expect(applyRender(findTarget(node), render, media("m2")).changes).toEqual([]);
    expect(node.innerHTML).toBe(html);
  });

  test("restore gives back exactly the markup found, attributes the host never had included", () => {
    const node = field(`<img ${F} src="/a.jpg" alt="Old" width="800" height="800">`);
    const before = node.outerHTML;
    const write = applyRender(findTarget(node), render, media("m2"));
    expect(node.outerHTML).not.toBe(before);
    restoreRender(write);
    expect(node.outerHTML).toBe(before);
  });
});

describe("applyRender in a picture", () => {
  const sources = [
    { type: "image/avif", srcset: "/m/2.avif" },
    { type: "image/webp", srcset: "/m/2.webp" },
  ];

  test("updates existing sources in place and drops their width and height", () => {
    const node = field(
      `<picture ${F}><source type="image/webp" srcset="/a.webp" sizes="50vw" width="1" height="1" class="s"><source type="image/jpeg" srcset="/a.jpg"><img src="/a.jpg"></picture>`,
    );
    const first = node.querySelector("source");
    applyRender(findTarget(node), { ...render, sources }, media("m2"));
    const now = [...node.querySelectorAll("source")];
    expect(now[0]).toBe(first);
    expect(now.map((source) => [source.getAttribute("type"), source.getAttribute("srcset")])).toEqual([
      ["image/avif", "/m/2.avif"],
      ["image/webp", "/m/2.webp"],
    ]);
    expect(first?.getAttribute("sizes")).toBe("50vw");
    expect(first?.getAttribute("class")).toBe("s");
    expect(first?.hasAttribute("width")).toBe(false);
    expect(first?.hasAttribute("height")).toBe(false);
    expect(node.querySelector("img")?.getAttribute("src")).toBe("/m/2.jpg");
  });

  test("adds only the surplus, before the img, copying the first old source's sizes", () => {
    const node = field(
      `<picture ${F}><source type="image/webp" srcset="/a.webp" sizes="50vw"><img src="/a.jpg"></picture>`,
    );
    applyRender(findTarget(node), { ...render, sources }, media("m2"));
    const added = node.querySelectorAll("source")[1];
    expect(added?.getAttribute("sizes")).toBe("50vw");
    expect(added?.nextElementSibling).toBe(node.querySelector("img"));
  });

  test("removes the surplus old sources, and drops render sources with an empty type or srcset", () => {
    const node = field(
      `<picture ${F}><source type="image/webp" srcset="/a.webp"><source type="image/jpeg" srcset="/a.jpg"><img src="/a.jpg"></picture>`,
    );
    applyRender(
      findTarget(node),
      {
        ...render,
        sources: [
          { type: "image/avif", srcset: "/m/2.avif" },
          { type: "", srcset: "/x" },
          { type: "image/png", srcset: "" },
        ],
      },
      media("m2"),
    );
    expect(node.querySelectorAll("source")).toHaveLength(1);
  });

  test("restore puts every source back where it was", () => {
    const node = field(
      `<picture ${F}><source type="image/webp" srcset="/a.webp" width="2"><source type="image/jpeg" srcset="/a.jpg"><img src="/a.jpg"></picture>`,
    );
    const before = node.outerHTML;
    restoreRender(applyRender(findTarget(node), { ...render, sources: sources.slice(0, 1) }, media("m2")));
    expect(node.outerHTML).toBe(before);
    const grown = field(`<picture ${F}><img src="/a.jpg"></picture>`);
    const grownBefore = grown.outerHTML;
    restoreRender(applyRender(findTarget(grown), { ...render, sources }, media("m2")));
    expect(grown.outerHTML).toBe(grownBefore);
  });
});

describe("applyRender in a wrapper", () => {
  test("an empty wrapper gets one img before the first non-chrome child; host text stays", () => {
    const node = field(`<figure ${F}><span class="cms-root cms-item-bar"></span>Photo</figure>`);
    applyRender(findTarget(node), render, media("m2"));
    const img = node.querySelector("img");
    expect(img?.getAttribute("src")).toBe("/m/2.jpg");
    expect(img?.previousSibling).toBe(node.querySelector(".cms-root"));
    expect(img?.nextSibling?.textContent).toBe("Photo");
    expect(img?.hasAttribute("width")).toBe(false);
  });

  test("an empty wrapper gets a picture when the render has sources", () => {
    const node = field(`<div ${F}></div>`);
    applyRender(findTarget(node), { ...render, sources: [{ type: "image/avif", srcset: "/m/2.avif" }] }, media("m2"));
    expect(node.firstElementChild?.localName).toBe("picture");
    expect(node.querySelector("picture > source")?.getAttribute("type")).toBe("image/avif");
    expect(node.querySelector("picture > img")?.getAttribute("alt")).toBe("New");
  });

  test("no value empties a wrapper of its target, and never removes siblings", () => {
    const node = field(`<div ${F}>Text<img src="/a.jpg"><span class="cms-root"></span></div>`);
    const write = applyRender(findTarget(node), undefined, null);
    expect(node.querySelector("img")).toBeNull();
    expect(node.textContent).toBe("Text");
    expect(node.querySelector(".cms-root")).not.toBeNull();
    restoreRender(write);
    expect(node.innerHTML).toBe('Text<img src="/a.jpg"><span class="cms-root"></span>');
  });

  test("restore removes an inserted image", () => {
    const node = field(`<div ${F}>Text</div>`);
    restoreRender(applyRender(findTarget(node), render, media("m2")));
    expect(node.innerHTML).toBe("Text");
  });

  test("render URLs are only ever set as src or srcset on img and source", () => {
    const node = field(`<div ${F}></div>`);
    const urls = {
      kind: "image" as const,
      src: "/u/src",
      srcset: "/u/set 1x",
      sources: [{ type: "image/avif", srcset: "/u/s" }],
      width: 1,
      height: 1,
    };
    applyRender(findTarget(node), urls, media("m2"));
    for (const element of node.querySelectorAll("*"))
      for (const attribute of element.attributes) {
        if (!attribute.value.includes("/u/")) continue;
        expect(["img", "source"]).toContain(element.localName);
        expect(["src", "srcset"]).toContain(attribute.name);
      }
  });
});

describe("data-cms-empty", () => {
  test("set on an empty wrapper while dressed, toggled by renders, removed by its closure", () => {
    const node = field(`<div ${F}></div>`);
    const undress = markEmpty(node);
    expect(node.hasAttribute("data-cms-empty")).toBe(true);
    const write = applyRender(findTarget(node), render, media("m2"));
    expect(node.hasAttribute("data-cms-empty")).toBe(false);
    restoreRender(write);
    expect(node.hasAttribute("data-cms-empty")).toBe(true);
    undress();
    expect(node.hasAttribute("data-cms-empty")).toBe(false);
    undress();
    expect(node.hasAttribute("data-cms-empty")).toBe(false);
  });

  test("Q-I: a wrapper of a video with no src and no <source src> says Add video; a <video> field gets none", () => {
    const node = field(`<div ${F}><video autoplay muted><source type="video/mp4"></video></div>`);
    const undress = markEmpty(node, "Add image", "Add video");
    expect(node.getAttribute("data-cms-empty")).toBe("Add video");
    expect(emptyKind(node)).toBe("video");
    node.querySelector("source")?.setAttribute("src", "/a.mp4");
    refreshEmpty(node);
    expect(node.hasAttribute("data-cms-empty")).toBe(false);
    expect(emptyKind(node)).toBeUndefined();
    undress();
    const bare = field(`<video ${F}></video>`);
    markEmpty(bare, "Add image", "Add video");
    expect(bare.hasAttribute("data-cms-empty")).toBe(false);
    expect(emptyKind(bare)).toBe("video");
    expect(emptyKind(field(`<div ${F}></div>`))).toBe("image");
  });

  test("never written to a field that isn't dressed", () => {
    const node = field(`<div ${F}><img src="/a.jpg"></div>`);
    applyRender(findTarget(node), undefined, null);
    expect(node.hasAttribute("data-cms-empty")).toBe(false);
  });

  test("not set on a filled wrapper; after undress a render doesn't set it", () => {
    const node = field(`<div ${F}><img src="/a.jpg"></div>`);
    const undress = markEmpty(node);
    expect(node.hasAttribute("data-cms-empty")).toBe(false);
    undress();
    applyRender(findTarget(node), undefined, null);
    expect(node.hasAttribute("data-cms-empty")).toBe(false);
  });
});

describe("cms:change", () => {
  test("is cancelable and bubbles, with key, path, value and render", () => {
    const node = field(`<div ${F}></div>`);
    const seen: CustomEvent<MediaChangeDetail>[] = [];
    document.addEventListener("cms:change", (event) => seen.push(event as CustomEvent<MediaChangeDetail>), {
      once: true,
    });
    const detail: MediaChangeDetail = { key: "page/home", path: "hero", value: { id: "m2", alt: "" }, render };
    expect(dispatchMediaChange(node, detail)).toBe(true);
    expect(seen[0]?.cancelable).toBe(true);
    expect(seen[0]?.detail).toEqual(detail);
    node.addEventListener("cms:change", (event) => event.preventDefault(), { once: true });
    expect(dispatchMediaChange(node, detail)).toBe(false);
  });
});

describe("the renderer", () => {
  function setup(answer?: (key: string, ids: readonly string[]) => Promise<Map<string, WireMediaRender>>) {
    const media = vi.fn(
      answer ??
        (async (_key: string, ids: readonly string[]) =>
          new Map(ids.filter((id) => id !== "gone").map((id) => [id, { ...render, src: `/m/${id}.jpg` }]))),
    );
    return { media, renderer: createMediaRenderer({ client: { media } }) };
  }

  test("lookups in one microtask are one GET media per document, and an id in flight is not asked again", async () => {
    const { media, renderer } = setup();
    const results = await Promise.all([
      renderer.resolve("page/home", ["a", "b"]),
      renderer.resolve("page/home", ["b", "c"]),
      renderer.resolve("page/other", ["d"]),
    ]);
    expect(media).toHaveBeenCalledTimes(2);
    expect(media.mock.calls[0]?.[0]).toBe("page/home");
    expect([...(media.mock.calls[0]?.[1] ?? [])].sort()).toEqual(["a", "b", "c"]);
    expect(results[1]?.get("c")?.src).toBe("/m/c.jpg");
    await renderer.resolve("page/home", ["a"]);
    expect(media).toHaveBeenCalledTimes(2);
    expect(renderer.cached("page/home", "a")?.src).toBe("/m/a.jpg");
  });

  test("the cache follows the access gate: a render one document resolved is not handed to another", async () => {
    const { media, renderer } = setup();
    await renderer.resolve("page/home", ["a"]);
    await renderer.resolve("page/secret", ["a"]);
    expect(media.mock.calls.map((call) => call[0])).toEqual(["page/home", "page/secret"]);
    await renderer.resolve("page/home", ["a"]);
    expect(media).toHaveBeenCalledTimes(2);
  });

  test("ready answers fill the cache", async () => {
    const { media, renderer } = setup();
    renderer.remember("page/home", { id: "r", render });
    expect(await renderer.resolve("page/home", ["r"])).toEqual(new Map([["r", render]]));
    expect(media).not.toHaveBeenCalled();
  });

  test("missing ids and failures are not cached", async () => {
    let fail = true;
    const { media, renderer } = setup(async (_key, ids) => {
      if (fail) throw new Error("offline");
      return new Map(ids.map((id) => [id, render]));
    });
    await expect(renderer.resolve("page/home", ["a"])).rejects.toThrow("offline");
    fail = false;
    expect((await renderer.resolve("page/home", ["a"])).get("a")).toEqual(render);
    expect(media).toHaveBeenCalledTimes(2);
  });

  test("render fires a cancelable cms:change before writing, then writes", async () => {
    const { renderer } = setup();
    const node = field(`<div ${F}></div>`);
    const order: string[] = [];
    node.addEventListener("cms:change", (event) => {
      order.push(`change:${node.querySelector("img") ? "after" : "before"}`);
      expect((event as CustomEvent<MediaChangeDetail>).detail).toMatchObject({
        key: "page/home",
        path: "hero",
        value: { id: "m2", alt: "x" },
        render: { src: "/m/m2.jpg" },
      });
    });
    const result = await renderer.render({
      record: {},
      field: node,
      key: "page/home",
      path: "hero",
      value: { id: "m2", alt: "x" },
    });
    expect(order).toEqual(["change:before"]);
    expect(result.status).toBe("written");
    expect(node.querySelector("img")?.getAttribute("src")).toBe("/m/m2.jpg");
  });

  test("a host that calls preventDefault() gets no write", async () => {
    const { renderer } = setup();
    const node = field(`<div ${F}></div>`);
    node.addEventListener("cms:change", (event) => event.preventDefault());
    const result = await renderer.render({
      record: {},
      field: node,
      key: "page/home",
      path: "hero",
      value: { id: "m2", alt: "" },
    });
    expect(result.status).toBe("prevented");
    expect(node.children).toHaveLength(0);
  });

  test("a missing id or a failed GET media writes nothing and fires render: null", async () => {
    const { renderer } = setup();
    const node = field(`<img ${F} src="/a.jpg">`);
    const details: MediaChangeDetail[] = [];
    node.addEventListener("cms:change", (event) => details.push((event as CustomEvent<MediaChangeDetail>).detail));
    const result = await renderer.render({
      record: {},
      field: node,
      key: "page/home",
      path: "hero",
      value: { id: "gone", alt: "" },
    });
    expect(result.status).toBe("unresolved");
    expect(details[0]?.render).toBeNull();
    expect(node.getAttribute("src")).toBe("/a.jpg");
  });

  test("no value fires render: undefined and empties a wrapper", async () => {
    const { media, renderer } = setup();
    const node = field(`<div ${F}><img src="/a.jpg"></div>`);
    const details: MediaChangeDetail[] = [];
    node.addEventListener("cms:change", (event) => details.push((event as CustomEvent<MediaChangeDetail>).detail));
    await renderer.render({ record: {}, field: node, key: "page/home", path: "hero", value: null });
    expect(details[0]).toEqual({ key: "page/home", path: "hero", value: null, render: undefined });
    expect(node.querySelector("img")).toBeNull();
    expect(media).not.toHaveBeenCalled();
  });

  test("an unreadable value is never sent to GET media and writes nothing", async () => {
    const { media, renderer } = setup();
    const node = field(`<img ${F} src="/a.jpg">`);
    const result = await renderer.render({ record: {}, field: node, key: "page/home", path: "hero", value: { id: 7 } });
    expect(result.status).toBe("unresolved");
    expect(media).not.toHaveBeenCalled();
    expect(node.getAttribute("src")).toBe("/a.jpg");
  });

  test("a late answer never overwrites a newer render of the same record", async () => {
    const gates: Record<string, () => void> = {};
    const { renderer } = setup(
      (_key, ids) =>
        new Promise((resolve) => {
          gates[ids[0] ?? ""] = () => resolve(new Map(ids.map((id) => [id, { ...render, src: `/m/${id}.jpg` }])));
        }),
    );
    const node = field(`<img ${F} src="/a.jpg">`);
    const record = {};
    const first = renderer.render({ record, field: node, key: "page/home", path: "hero", value: "old" });
    await Promise.resolve();
    const second = renderer.render({ record, field: node, key: "page/home", path: "hero", value: "new" });
    await Promise.resolve();
    gates["new"]?.();
    expect((await second).status).toBe("written");
    gates["old"]?.();
    expect((await first).status).toBe("stale");
    expect(node.getAttribute("src")).toBe("/m/new.jpg");
  });

  test("nothing renders after destroy(), and what is in flight is aborted", async () => {
    let signal: AbortSignal | undefined;
    const media = vi.fn(
      (_key: string, _ids: readonly string[], options?: { signal?: AbortSignal }) =>
        new Promise<Map<string, WireMediaRender>>((_resolve, reject) => {
          signal = options?.signal;
          options?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const renderer = createMediaRenderer({ client: { media } });
    const node = field(`<img ${F} src="/a.jpg">`);
    const fired = vi.fn();
    node.addEventListener("cms:change", fired);
    const pending = renderer.render({ record: {}, field: node, key: "page/home", path: "hero", value: "m2" });
    await Promise.resolve();
    await Promise.resolve();
    renderer.destroy();
    expect(signal?.aborted).toBe(true);
    expect((await pending).status).toBe("stale");
    expect(
      (await renderer.render({ record: {}, field: node, key: "page/home", path: "hero", value: null })).status,
    ).toBe("stale");
    expect(fired).not.toHaveBeenCalled();
    expect(renderer.cached("page/home", "m2")).toBeUndefined();
  });

  test("an alt-only change writes only alt", async () => {
    const { renderer } = setup();
    const node = field(`<img ${F} src="/host.jpg" alt="Old">`);
    await renderer.render({
      record: {},
      field: node,
      key: "page/home",
      path: "hero",
      value: { id: "m1", alt: "New" },
      previous: { id: "m1", alt: "Old" },
    });
    expect(node.getAttribute("src")).toBe("/host.jpg");
    expect(node.getAttribute("alt")).toBe("New");
  });

  test("a kind: video render on an image target warns and writes nothing", async () => {
    const { renderer } = setup(
      async (_key, ids) => new Map(ids.map((id) => [id, { ...render, kind: "video" as const }])),
    );
    const warnings = createMediaWarnings();
    const withWarn = createMediaRenderer({
      client: { media: async (k, i) => await renderer.resolve(k, i) },
      warn: warnings,
    });
    const node = field(`<img ${F} src="/a.jpg">`);
    const result = await withWarn.render({ record: {}, field: node, key: "page/home", path: "hero", value: "m2" });
    expect(result.status).toBe("skipped");
    expect(node.getAttribute("src")).toBe("/a.jpg");
    expect(warn.mock.calls.some((call) => String(call[0]).includes("video"))).toBe(true);
  });
});

describe("the content render into a <video> (#90)", () => {
  const VIDEO: WireMediaRender = {
    kind: "video",
    src: "/m/3.mp4",
    sources: [
      { type: "video/mp4", srcset: "/m/3.mp4" },
      { type: "video/webm", srcset: "/m/3.webm" },
    ],
    poster: "/m/3.webp",
    width: 960,
    height: 540,
  };
  const HOST =
    `<video ${F} poster="/a.webp" autoplay muted loop playsinline class="cover">` +
    `<source src="/a.mp4" type="video/mp4"><source src="/a.webm" type="video/webm">` +
    `<track kind="captions" src="/c.vtt"></video>`;
  let load: MockInstance<() => void>;
  let pause: MockInstance<() => void>;

  beforeEach(() => {
    load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  });

  /** The markup with each element's attributes sorted: an attribute removed and put back comes last in the DOM. */
  const canonical = (node: Element): string => {
    const copy = node.cloneNode(true) as Element;
    for (const element of [copy, ...copy.querySelectorAll("*")]) {
      const attributes = [...element.attributes]
        .map((a) => [a.name, a.value] as const)
        .sort(([a], [b]) => a.localeCompare(b));
      for (const [name] of attributes) element.removeAttribute(name);
      for (const [name, value] of attributes) element.setAttribute(name, value);
    }
    return copy.outerHTML;
  };
  const playing = (video: Element) => Object.defineProperty(video, "paused", { value: false, configurable: true });

  test("R2: the poster and each <source>'s src and type are written in place, then one load(); restore gives the markup back", () => {
    const node = field(HOST);
    playing(node);
    const before = node.outerHTML;
    const write = applyRender(findTarget(node), VIDEO, media("m3"));
    expect(node.getAttribute("poster")).toBe("/m/3.webp");
    expect([...node.querySelectorAll("source")].map((s) => [s.getAttribute("src"), s.getAttribute("type")])).toEqual([
      ["/m/3.mp4", "video/mp4"],
      ["/m/3.webm", "video/webm"],
    ]);
    expect(node.hasAttribute("src")).toBe(false);
    expect(load).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
    restoreRender(write);
    expect(node.outerHTML).toBe(before);
    expect(load).toHaveBeenCalledTimes(2);
    restoreRender(write);
    expect(load).toHaveBeenCalledTimes(2);
  });

  test("R2: a surplus source goes after the last <source>, never after the <track>, and comes off on restore", () => {
    const node = field(`<video ${F}><source src="/a.mp4" type="video/mp4"><track src="/c.vtt"></video>`);
    const before = node.outerHTML;
    const write = applyRender(findTarget(node), VIDEO, media("m3"));
    expect([...node.children].map((child) => child.getAttribute("src"))).toEqual(["/m/3.mp4", "/m/3.webm", "/c.vtt"]);
    restoreRender(write);
    expect(node.outerHTML).toBe(before);
  });

  test("R2: a video without <source> children gets src", () => {
    const node = field(`<div ${F}><video muted></video></div>`);
    applyRender(findTarget(node), VIDEO, media("m3"));
    expect(node.querySelector("video")?.getAttribute("src")).toBe("/m/3.mp4");
    expect(node.querySelectorAll("source")).toHaveLength(0);
  });

  test("M1: a paused video is paused again right after load()", () => {
    const node = field(`<video ${F} src="/a.mp4"></video>`);
    const order: string[] = [];
    load.mockImplementation(() => void order.push("load"));
    pause.mockImplementation(() => void order.push("pause"));
    applyRender(findTarget(node), VIDEO, media("m3"));
    expect(order).toEqual(["load", "pause"]);
  });

  test("R2: never play(), and never the host's flags", () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const node = field(HOST);
    const flags = () => ["autoplay", "muted", "loop", "playsinline", "class"].map((name) => node.getAttribute(name));
    const before = flags();
    restoreRender(applyRender(findTarget(node), VIDEO, media("m3")));
    applyRender(findTarget(node), undefined, null);
    expect(load).toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
    expect(flags()).toEqual(before);
  });

  test("M6: no value removes the poster, the src and every <source>, never the <video>; restore puts them back", () => {
    const node = field(
      `<div ${F}><video poster="/a.webp" src="/a.mp4"><source src="/a.webm"><track src="/c.vtt"></video></div>`,
    );
    const before = canonical(node);
    const write = applyRender(findTarget(node), undefined, null);
    expect(node.innerHTML).toBe(`<video><track src="/c.vtt"></video>`);
    expect(load).toHaveBeenCalledTimes(1);
    restoreRender(write);
    expect(canonical(node)).toBe(before);
  });

  test("R7: an image render on a video writes nothing", () => {
    const node = field(HOST);
    const before = node.outerHTML;
    expect(applyRender(findTarget(node), render, media("m3")).changes).toEqual([]);
    expect(node.outerHTML).toBe(before);
    expect(load).not.toHaveBeenCalled();
  });

  test("M4: a source the host removed after the write is skipped; the rest is given back", () => {
    const node = field(`<video ${F}><source src="/a.mp4" type="video/mp4"></video>`);
    const write = applyRender(findTarget(node), VIDEO, media("m3"));
    expect(node.querySelector("source")?.getAttribute("src")).toBe("/m/3.mp4");
    node.querySelectorAll("source")[1]?.remove();
    restoreRender(write);
    expect(node.innerHTML).toBe(`<source src="/a.mp4" type="video/mp4">`);
  });

  test("M4: a video the host replaced is left alone, and nothing loads", () => {
    const node = field(`<div ${F}><video src="/a.mp4"></video></div>`);
    const write = applyRender(findTarget(node), VIDEO, media("m3"));
    const old = node.querySelector("video");
    node.innerHTML = `<video src="/host.mp4"></video>`;
    load.mockClear();
    restoreRender(write);
    expect(node.innerHTML).toBe(`<video src="/host.mp4"></video>`);
    expect(old?.getAttribute("src")).toBe("/m/3.mp4");
    expect(load).not.toHaveBeenCalled();
  });

  test("M4: a source the host added stays; ours are given back, a removed one after the last remaining <source>", () => {
    const node = field(`<video ${F}><source src="/a.mp4"><source src="/a.webm"><source src="/a.ogv"></video>`);
    const write = applyRender(findTarget(node), { ...VIDEO, sources: [] }, media("m3"));
    expect(node.innerHTML).toBe(`<source src="/m/3.mp4">`);
    const added = document.createElement("source");
    added.setAttribute("src", "/host.mp4");
    node.append(added);
    node.append(document.createElement("track"));
    restoreRender(write);
    expect([...node.children].map((child) => child.getAttribute("src") ?? child.localName)).toEqual([
      "/a.mp4",
      "/host.mp4",
      "/a.webm",
      "/a.ogv",
      "track",
    ]);
  });

  test("M3: one load() per restore, however many writes it gives back", async () => {
    const renderer = createMediaRenderer({
      client: {
        media: async (_k, ids) => new Map(ids.map((id) => [id, { ...VIDEO, src: `/m/${id}.mp4`, sources: [] }])),
      },
    });
    const node = field(`<video ${F} src="/a.mp4"></video>`);
    const request = { record: {}, field: node, key: "page/home", path: "loop" };
    const first = await renderer.render({ ...request, value: { id: "m3", alt: "" } });
    const second = await renderer.render({ ...request, value: { id: "m4", alt: "" }, previous: { id: "m3", alt: "" } });
    const writes = [first, second].flatMap((result) => (result.status === "written" ? [result.write] : []));
    load.mockClear();
    expect(renderer.restore({ ...request, value: { id: "m1", alt: "" } }, writes)).toBe(true);
    expect(node.getAttribute("src")).toBe("/a.mp4");
    expect(load).toHaveBeenCalledTimes(1);
  });

  test("M8: the same id as last written writes nothing and doesn't load", async () => {
    const renderer = createMediaRenderer({
      client: { media: async (_k, ids) => new Map(ids.map((id) => [id, VIDEO])) },
    });
    const node = field(`<video ${F} src="/a.mp4"></video>`);
    const result = await renderer.render({
      record: {},
      field: node,
      key: "page/home",
      path: "loop",
      value: { id: "m3", alt: "" },
      previous: { id: "m3", alt: "" },
    });
    expect(result.status === "written" && result.write.changes).toEqual([]);
    expect(node.getAttribute("src")).toBe("/a.mp4");
    expect(load).not.toHaveBeenCalled();
  });

  test("R7: a render without a poster, an image render on a video, and a several-candidate source each warn once", async () => {
    const answers: Record<string, WireMediaRender> = {
      bare: { ...VIDEO, poster: undefined },
      image: render,
      many: { ...VIDEO, sources: [{ type: "video/mp4", srcset: "/m/3.mp4 1x, /m/3@2.mp4 2x" }] },
    };
    const renderer = createMediaRenderer({
      client: { media: async (_k, ids) => new Map(ids.map((id) => [id, answers[id] ?? VIDEO])) },
      warn: createMediaWarnings(),
    });
    const node = field(`<video ${F}><source src="/a.mp4"></video>`);
    for (const id of ["bare", "image", "many", "bare"])
      await renderer.render({ record: {}, field: node, key: "page/home", path: "loop", value: { id, alt: "" } });
    const said = warn.mock.calls.map((call) => String(call[0]));
    expect(said).toHaveLength(3);
    expect(said.some((message) => message.includes("poster"))).toBe(true);
    expect(said.some((message) => message.includes("kind"))).toBe(true);
    expect(said.some((message) => message.includes("srcset"))).toBe(true);
  });
});
