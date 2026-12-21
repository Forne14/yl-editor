// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import type { DiffEntry } from "../diff.ts";
import { diffPayloads } from "../diff.ts";
import {
  acceptsFile,
  acceptsHint,
  cleanText,
  describeMediaChange,
  describeTypes,
  fileExtLabel,
  fileInputAccept,
  foldMediaDiff,
  formatBytes,
  impliedAccept,
  isAltMissing,
  isTooLarge,
  isVideoAccept,
  isVideoField,
  mediaDiffIds,
  mediaLocale,
  parseAccept,
  parseMaxBytes,
  readMediaHints,
  readMediaValue,
  sameMedia,
  shortName,
  writeMediaValue,
} from "./media-value.ts";

describe("shortName", () => {
  test("a name up to 32 characters is kept", () => {
    expect(shortName("cardamom-buns.jpg")).toBe("cardamom-buns.jpg");
    expect(shortName("x".repeat(28) + ".jpg")).toBe("x".repeat(28) + ".jpg");
  });

  test("a long name is cut in the middle so the extension stays", () => {
    const name = shortName("harbour-at-dusk-from-the-north-pier-final-v3.jpg");
    expect(name).toBe("harbour-at-dusk-fro…final-v3.jpg");
    expect([...name]).toHaveLength(32);
  });

  test("a long name without an extension keeps its last 12 characters", () => {
    const name = shortName("a".repeat(20) + "b".repeat(20));
    expect([...name]).toHaveLength(32);
    expect(name.endsWith("b".repeat(12))).toBe(true);
    expect(name).toContain("…");
  });

  test("never splits a surrogate pair, and a smaller max is honoured", () => {
    const name = shortName("😀".repeat(40) + ".png");
    expect([...name]).toHaveLength(32);
    expect(name).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect([...shortName("abcdefghijklmnopqrstuvwxyz.jpeg", 20)]).toHaveLength(20);
  });
});
import { defaultStrings } from "./strings.ts";

afterEach(() => {
  document.documentElement.removeAttribute("lang");
  vi.restoreAllMocks();
});

describe("readMediaValue", () => {
  test("null and undefined are no media", () => {
    expect(readMediaValue(null)).toEqual({ status: "empty", raw: null });
    expect(readMediaValue(undefined)).toEqual({ status: "empty", raw: undefined });
  });

  test("a bare id string (legacy) reads as media with no alt written", () => {
    expect(readMediaValue("m1")).toEqual({
      status: "media",
      media: { id: "m1", alt: null, decorative: false },
      raw: "m1",
    });
  });

  test("{ id } without alt reads with no alt written", () => {
    expect(readMediaValue({ id: "m1" })).toMatchObject({ status: "media", media: { id: "m1", alt: null } });
  });

  test("a full value reads as is, and only decorative === true counts", () => {
    expect(readMediaValue({ id: "m1", alt: "Buns" })).toMatchObject({
      media: { id: "m1", alt: "Buns", decorative: false },
    });
    expect(readMediaValue({ id: "m1", alt: "", decorative: true })).toMatchObject({
      media: { id: "m1", alt: "", decorative: true },
    });
    expect(readMediaValue({ id: "m1", alt: "", decorative: "yes" })).toMatchObject({ media: { decorative: false } });
  });

  test("a non-string alt reads as not written", () => {
    expect(readMediaValue({ id: "m1", alt: 3 })).toMatchObject({ media: { alt: null } });
  });

  test("decorative with an alt keeps the alt held", () => {
    expect(readMediaValue({ id: "m1", alt: "Buns", decorative: true })).toMatchObject({
      media: { alt: "Buns", decorative: true },
    });
  });

  test.each([
    ["an empty id", { id: "" }],
    ["a numeric id", { id: 7 }],
    ["an empty bare id", ""],
    ["a number", 42],
    ["an array", ["m1"]],
    ["an object with no id", { alt: "x" }],
    ["a boolean", true],
  ])("%s is unreadable and never coerced", (_name, raw) => {
    expect(readMediaValue(raw)).toEqual({ status: "unreadable", raw });
  });
});

describe("writeMediaValue", () => {
  test("writes keys in the order id, alt, decorative and never decorative: false", () => {
    const written = writeMediaValue({ id: "m2", alt: "New", decorative: false });
    expect(written).toEqual({ id: "m2", alt: "New" });
    expect(Object.keys(written)).toEqual(["id", "alt"]);
    expect(Object.keys(writeMediaValue({ id: "m2", alt: "", decorative: true }))).toEqual(["id", "alt", "decorative"]);
  });

  test("decorative writes an empty alt, whatever alt is held", () => {
    expect(writeMediaValue({ id: "m2", alt: "held", decorative: true })).toEqual({
      id: "m2",
      alt: "",
      decorative: true,
    });
  });

  test("an alt never written is written as an empty string", () => {
    expect(writeMediaValue({ id: "m2", alt: null, decorative: false })).toEqual({ id: "m2", alt: "" });
  });

  test("keeps the stored object's extra keys after id, alt, decorative, and drops a stale decorative", () => {
    const raw = { focal: [0.5, 0.5], id: "m1", decorative: true, alt: "", credit: "Ana" };
    const written = writeMediaValue({ id: "m2", alt: "New", decorative: false }, raw);
    expect(written).toEqual({ id: "m2", alt: "New", focal: [0.5, 0.5], credit: "Ana" });
    expect(Object.keys(written)).toEqual(["id", "alt", "focal", "credit"]);
  });

  test("an extra key named __proto__ stays an ordinary key and never sets the prototype", () => {
    const raw = JSON.parse('{"id":"m1","__proto__":{"polluted":true}}') as unknown;
    const written = writeMediaValue({ id: "m1", alt: "a", decorative: false }, raw);
    expect(Object.getPrototypeOf(written)).toBe(Object.prototype);
    expect(Object.hasOwn(written, "__proto__")).toBe(true);
    expect((written as { polluted?: unknown }).polluted).toBeUndefined();
  });

  test("a legacy string value is written back as the object", () => {
    expect(writeMediaValue({ id: "m1", alt: "Buns", decorative: false }, "m1")).toEqual({ id: "m1", alt: "Buns" });
  });
});

describe("sameMedia and isAltMissing", () => {
  const media = (id: string, alt: string | null, decorative = false) => ({ id, alt, decorative });

  test("compares canonical forms", () => {
    const fromLegacy = readMediaValue("m1");
    const fromObject = readMediaValue({ id: "m1" });
    if (fromLegacy.status !== "media" || fromObject.status !== "media") throw new Error("unreadable");
    expect(sameMedia(fromLegacy.media, fromObject.media)).toBe(true);
    expect(sameMedia(media("m1", "a"), media("m1", "b"))).toBe(false);
    expect(sameMedia(media("m1", "a"), media("m2", "a"))).toBe(false);
    expect(sameMedia(media("m1", ""), media("m1", "", true))).toBe(false);
    expect(sameMedia(null, null)).toBe(true);
    expect(sameMedia(null, media("m1", "a"))).toBe(false);
  });

  test("an alt never written equals an empty one, unless one of them is decorative", () => {
    expect(sameMedia(media("m1", null), media("m1", ""))).toBe(true);
    expect(sameMedia(media("m1", ""), media("m1", null))).toBe(true);
    expect(sameMedia(media("m1", null), media("m1", "a"))).toBe(false);
    expect(sameMedia(media("m1", null), media("m1", "", true))).toBe(false);
  });

  test("two decorative values with different held alts are the same written value", () => {
    expect(sameMedia(media("m1", "held", true), media("m1", "", true))).toBe(true);
  });

  test("alt is missing when not written or blank, unless decorative", () => {
    expect(isAltMissing(media("m1", null))).toBe(true);
    expect(isAltMissing(media("m1", "  "))).toBe(true);
    expect(isAltMissing(media("m1", "", true))).toBe(false);
    expect(isAltMissing(media("m1", "Buns"))).toBe(false);
  });
});

describe("hints", () => {
  test("data-edit-accept is split on commas, trimmed, lower-cased; garbage is dropped", () => {
    expect(parseAccept(" Image/JPEG , .HEIC,image/*, ,nonsense, image/png;q=1, ../x ")).toEqual([
      "image/jpeg",
      ".heic",
      "image/*",
    ]);
  });

  test("an empty accept result means no accept", () => {
    expect(parseAccept(null)).toBeUndefined();
    expect(parseAccept(" , ,garbage")).toBeUndefined();
  });

  test("data-edit-max-bytes must be digits, a safe integer and above 0", () => {
    expect(parseMaxBytes(null)).toBeUndefined();
    expect(parseMaxBytes("40000000")).toBe(40_000_000);
    for (const bad of ["0", "-1", "1e6", "4.5", " 12", "99999999999999999999", "abc", ""])
      expect(parseMaxBytes(bad)).toBe("invalid");
  });

  test("readMediaHints ignores a bad max-bytes with one warning", () => {
    const field = document.createElement("div");
    field.setAttribute("data-edit-accept", "image/png");
    field.setAttribute("data-edit-max-bytes", "lots");
    const warn = vi.fn();
    expect(readMediaHints(field, warn)).toEqual({ accept: ["image/png"] });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("data-edit-max-bytes");
  });

  test("readMediaHints reads both hints", () => {
    const field = document.createElement("div");
    field.setAttribute("data-edit-accept", "image/png,.heic");
    field.setAttribute("data-edit-max-bytes", "1000");
    expect(readMediaHints(field)).toEqual({ accept: ["image/png", ".heic"], maxBytes: 1000 });
  });
});

describe("acceptsFile", () => {
  test("no accept takes anything", () => {
    expect(acceptsFile(undefined, { name: "a.pdf", type: "application/pdf" })).toBe(true);
  });

  test("image/* takes any image type, case-insensitive", () => {
    expect(acceptsFile(["image/*"], { name: "a.PNG", type: "Image/PNG" })).toBe(true);
    expect(acceptsFile(["image/*"], { name: "a.pdf", type: "application/pdf" })).toBe(false);
  });

  test("exact types and extensions, case-insensitive", () => {
    expect(acceptsFile(["image/jpeg"], { name: "a.jpg", type: "image/jpeg" })).toBe(true);
    expect(acceptsFile([".heic"], { name: "IMG_1.HEIC", type: "image/heic" })).toBe(true);
    expect(acceptsFile(["image/png"], { name: "a.jpg", type: "image/jpeg" })).toBe(false);
  });

  test("an empty file type is never refused in the browser", () => {
    expect(acceptsFile(["image/png"], { name: "photo", type: "" })).toBe(true);
  });

  test("a file at the limit is not too large; one byte over is", () => {
    expect(isTooLarge(1000, 1000)).toBe(false);
    expect(isTooLarge(1001, 1000)).toBe(true);
    expect(isTooLarge(10 ** 12, undefined)).toBe(false);
  });

  test("the file input takes MIME types, plus image/* when the field gives only extensions", () => {
    expect(fileInputAccept(undefined)).toBe("image/*");
    expect(fileInputAccept(["image/png", ".heic", "image/jpeg"])).toBe("image/png,image/jpeg");
    expect(fileInputAccept([".heic", ".jpg"])).toBe("image/*");
  });
});

describe("formatting", () => {
  test("sizes are in 1000s: kB, MB, GB", () => {
    expect(formatBytes(40_000_000, "en")).toBe("40 MB");
    expect(formatBytes(12_400_000, "en")).toBe("12.4 MB");
    expect(formatBytes(900_000, "en")).toBe("900 kB");
    expect(formatBytes(1_500_000_000, "en")).toBe("1.5 GB");
    expect(formatBytes(999_960, "en")).toBe("1 MB");
  });

  test("sizes follow the locale", () => {
    // French separates number and unit with a narrow no-break space.
    expect(formatBytes(12_400_000, "fr")).toBe("12,4 Mo");
  });

  test("the locale comes from documentElement.lang", () => {
    document.documentElement.lang = "fr";
    expect(mediaLocale()).toBe("fr");
    document.documentElement.lang = "not a locale!!";
    expect(mediaLocale()).not.toBe("not a locale!!");
  });

  test("{types} names MIME types from a fixed table; an unknown one shows its subtype in upper case", () => {
    expect(
      describeTypes(["image/jpeg", "image/png", "image/webp", "image/avif", "image/heic"], defaultStrings, "en-GB"),
    ).toBe("JPEG, PNG, WebP, AVIF or HEIC");
    expect(describeTypes(["image/x-icon", ".jpg", "image/jpeg"], defaultStrings, "en-GB")).toBe("X-ICON or JPEG");
    expect(describeTypes(["image/*"], defaultStrings, "en-GB")).toBe(defaultStrings.mediaAnyImage);
  });

  test("the accepts hint uses types, size, or both", () => {
    expect(acceptsHint({ accept: ["image/png"], maxBytes: 40_000_000 }, defaultStrings, "en")).toBe(
      "PNG · up to 40 MB",
    );
    expect(acceptsHint({ accept: ["image/*"] }, defaultStrings, "en")).toBe("Any image");
    expect(acceptsHint({ maxBytes: 40_000_000 }, defaultStrings, "en")).toBe("Up to 40 MB");
    expect(acceptsHint({}, defaultStrings, "en")).toBeUndefined();
  });

  test("{ext} is the extension in upper case, else the MIME subtype, else This file", () => {
    expect(fileExtLabel({ name: "menu.pdf", type: "application/pdf" }, defaultStrings)).toBe("PDF");
    expect(fileExtLabel({ name: "scan", type: "image/tiff" }, defaultStrings)).toBe("TIFF");
    expect(fileExtLabel({ name: "scan", type: "" }, defaultStrings)).toBe(defaultStrings.mediaThisFile);
    expect(fileExtLabel({ name: "archive.", type: "" }, defaultStrings)).toBe(defaultStrings.mediaThisFile);
  });

  test("{reason} and {name} have whitespace collapsed and are cut to 200 characters", () => {
    expect(cleanText("  a\n\tb   c ")).toBe("a b c");
    expect(cleanText("x".repeat(300))).toHaveLength(200);
    // Cutting never splits a surrogate pair.
    expect(cleanText("😀".repeat(300))).toBe("😀".repeat(200));
  });
});

describe("the media diff", () => {
  const before = {
    hero: { id: "m1", alt: "Old" },
    artists: [
      { _key: "a1", name: "Ana", photo: { id: "p1", alt: "Ana" } },
      { _key: "a2", name: "Bo", photo: { id: "p2", alt: "Bo" } },
    ],
  };
  const after = {
    hero: { id: "m2", alt: "New", focal: 1 },
    artists: [
      { _key: "a2", name: "Bo", photo: { id: "p2", alt: "Bo smiling" } },
      { _key: "a1", name: "Ana", photo: { id: "p1", alt: "Ana" } },
    ],
  };

  test("one entry per media field path, keyed list paths mapped to index paths", () => {
    const folded = foldMediaDiff(diffPayloads(before, after), ["hero", "artists[_key=a2].photo"], before, after);
    const paths = folded.map((entry) => entry.path);
    expect(paths.filter((path) => path === "hero")).toHaveLength(1);
    expect(paths.some((path) => path.startsWith("hero."))).toBe(false);
    expect(folded.find((entry) => entry.path === "hero")).toEqual({
      path: "hero",
      kind: "changed",
      before: before.hero,
      after: after.hero,
    });
    expect(folded.find((entry) => entry.path === "artists.0.photo")).toMatchObject({ kind: "changed" });
    expect(paths.some((path) => path.startsWith("artists.0.photo."))).toBe(false);
    // Fields that aren't media are left as the diff gave them.
    expect(paths).toContain("artists.0.name");
  });

  test("a media path with no difference gets no entry", () => {
    const same = { hero: "m1" };
    expect(foldMediaDiff(diffPayloads(same, { hero: { id: "m1" } }), ["hero"], same, { hero: { id: "m1" } })).toEqual(
      [],
    );
  });

  test("added and removed media stay one entry", () => {
    const entries = diffPayloads({}, { hero: { id: "m1", alt: "a" } });
    expect(foldMediaDiff(entries, ["hero"], {}, { hero: { id: "m1", alt: "a" } })).toEqual([
      { path: "hero", kind: "added", after: { id: "m1", alt: "a" } },
    ]);
  });

  test("the ids an entry needs names for", () => {
    const entry: DiffEntry = { path: "hero", kind: "changed", before: "m1", after: { id: "m2", alt: "" } };
    expect(mediaDiffIds(entry).sort()).toEqual(["m1", "m2"]);
  });

  const names: Record<string, string> = { m1: "old.jpg", m2: "new.jpg", m3: "new.jpg" };
  const nameOf = (id: string) => names[id];

  test("a new image shows as new name (was old name)", () => {
    const entry: DiffEntry = {
      path: "hero",
      kind: "changed",
      before: { id: "m1", alt: "" },
      after: { id: "m2", alt: "" },
    };
    expect(describeMediaChange(entry, nameOf, defaultStrings)).toBe("new.jpg (was old.jpg)");
  });

  test("falls back to ids when a name is unknown (a 403) or both names are equal", () => {
    const entry: DiffEntry = {
      path: "hero",
      kind: "changed",
      before: { id: "m9", alt: "" },
      after: { id: "m2", alt: "" },
    };
    expect(describeMediaChange(entry, nameOf, defaultStrings)).toBe("m2 (was m9)");
    const equal: DiffEntry = {
      path: "hero",
      kind: "changed",
      before: { id: "m2", alt: "" },
      after: { id: "m3", alt: "" },
    };
    expect(describeMediaChange(equal, nameOf, defaultStrings)).toBe("m3 (was m2)");
  });

  test("an alt-only change shows as alt", () => {
    const entry: DiffEntry = {
      path: "hero",
      kind: "changed",
      before: { id: "m1", alt: "Old" },
      after: { id: "m1", alt: "New" },
    };
    expect(describeMediaChange(entry, nameOf, defaultStrings)).toBe("Old → New");
  });

  test("added and removed name the image", () => {
    expect(
      describeMediaChange({ path: "hero", kind: "added", after: { id: "m2", alt: "" } }, nameOf, defaultStrings),
    ).toBe("added new.jpg");
    expect(describeMediaChange({ path: "hero", kind: "removed", before: "m1" }, nameOf, defaultStrings)).toBe(
      "removed old.jpg",
    );
  });
});

// ---------- Video fields (#90: R5, M26, M28, Q-H, Q-K) ----------

describe("isVideoField (M28, R5)", () => {
  const field = (html: string) => {
    document.body.innerHTML = html;
    return document.querySelector<HTMLElement>("[data-edit-field]") as HTMLElement;
  };

  test("a <video> field, or a wrapper holding one video, is a video field", () => {
    expect(isVideoField(field(`<video data-edit-field="k:a" data-edit-type="media"></video>`))).toBe(true);
    expect(isVideoField(field(`<div data-edit-field="k:a" data-edit-type="media"><video></video></div>`))).toBe(true);
  });

  test("else a field whose accept tokens are all video types or video extensions", () => {
    expect(
      isVideoField(
        field(`<div data-edit-field="k:a" data-edit-type="media" data-edit-accept="video/mp4, .webm"></div>`),
      ),
    ).toBe(true);
    expect(
      isVideoField(field(`<div data-edit-field="k:a" data-edit-type="media" data-edit-accept="video/*"></div>`)),
    ).toBe(true);
    expect(
      isVideoField(
        field(`<div data-edit-field="k:a" data-edit-type="media" data-edit-accept="video/mp4,image/png"></div>`),
      ),
    ).toBe(false);
    expect(isVideoField(field(`<div data-edit-field="k:a" data-edit-type="media"><img src="/a.jpg"></div>`))).toBe(
      false,
    );
    expect(isVideoField(field(`<div data-edit-field="k:a" data-edit-type="media"></div>`))).toBe(false);
  });

  test("M26: the video extensions are a fixed list", () => {
    for (const ext of [".mp4", ".m4v", ".webm", ".mov", ".ogv"]) expect(isVideoAccept([ext]), ext).toBe(true);
    expect(isVideoAccept([".mkv"])).toBe(false);
    expect(isVideoAccept(undefined)).toBe(false);
  });
});

describe("a video field's accept (M26, Q-H)", () => {
  test("Q-H: a <video> target with no accept takes video/*; a host's accept wins", () => {
    document.body.innerHTML = `<video id="v" data-edit-field="k:a" data-edit-type="media"></video>
      <div id="w" data-edit-field="k:b" data-edit-type="media"><video></video></div>
      <div id="i" data-edit-field="k:c" data-edit-type="media"><img src="/a.jpg"></div>`;
    const at = (id: string) => document.getElementById(id) as HTMLElement;
    expect(impliedAccept(at("v"), undefined)).toEqual(["video/*"]);
    expect(impliedAccept(at("w"), undefined)).toEqual(["video/*"]);
    expect(impliedAccept(at("v"), ["video/mp4"])).toEqual(["video/mp4"]);
    expect(impliedAccept(at("i"), undefined)).toBeUndefined();
    expect(acceptsFile(impliedAccept(at("v"), undefined), { name: "a.png", type: "image/png" })).toBe(false);
  });

  test("M26: the file input falls back to video/* on a video field", () => {
    expect(fileInputAccept(undefined, true)).toBe("video/*");
    expect(fileInputAccept([".webm"], true)).toBe("video/*");
    expect(fileInputAccept(["video/mp4"], true)).toBe("video/mp4");
    expect(fileInputAccept(undefined)).toBe("image/*");
  });

  test("Q-K: video/* is mediaAnyVideo; .webm is WebM and video/quicktime is MOV", () => {
    expect(describeTypes(["video/*"], defaultStrings, "en-GB")).toBe(defaultStrings.mediaAnyVideo);
    expect(describeTypes(["video/mp4", ".webm", "video/quicktime"], defaultStrings, "en-GB")).toBe("MP4, WebM or MOV");
  });

  test("R5: a video field's accepts line names the types and never the size", () => {
    expect(acceptsHint({ accept: ["video/mp4", "video/webm"], maxBytes: 40_000_000 }, defaultStrings, "en", true)).toBe(
      "MP4 or WebM",
    );
    expect(acceptsHint({ maxBytes: 40_000_000 }, defaultStrings, "en", true)).toBeUndefined();
  });
});
