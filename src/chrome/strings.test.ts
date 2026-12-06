import { afterEach, describe, expect, test, vi } from "vitest";
import { defaultStrings, mergeStrings, type Strings } from "./strings.ts";

afterEach(() => vi.restoreAllMocks());

describe("mergeStrings", () => {
  test("a string override replaces the default", () => {
    expect(mergeStrings({ done: "Fertig" }).done).toBe("Fertig");
    expect(mergeStrings(undefined)).toEqual(defaultStrings);
  });

  test("a non-string override is ignored with one warning per key", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const overrides = { done: undefined, cancel: 3, retry: null } as unknown as Partial<Strings>;
    const strings = mergeStrings(overrides);
    expect(strings.done).toBe(defaultStrings.done);
    expect(strings.cancel).toBe(defaultStrings.cancel);
    expect(strings.retry).toBe(defaultStrings.retry);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(String(warn.mock.calls[0]?.[0])).toContain("done");
  });

  test("an empty string is a valid override", () => {
    expect(mergeStrings({ draftsSaveAsYouGo: "" }).draftsSaveAsYouGo).toBe("");
  });
});

describe("value list strings (#68)", () => {
  test("a move that resolves to nothing says so in the ruled words (D6)", () => {
    expect((defaultStrings as Record<string, string>)["itemMoveGone"]).toBe(
      "{item} couldn't move: the saved order has changed. The page now shows the latest version.",
    );
  });
});

describe("media strings", () => {
  test("the ready-entry copy follows the background-save ruling", () => {
    expect(defaultStrings.mediaReadyBadge).toBe("{label} · ready to save");
    expect(defaultStrings.mediaReadyToast).toBe("{label} is ready.");
    expect(defaultStrings.mediaSave).toBe("Save");
    expect(defaultStrings.mediaOpen).toBe("Open");
    expect(defaultStrings.mediaSaveAndFinish).toBe("Save and finish");
    expect(defaultStrings.mediaDiscardUpload).toBe("Discard upload");
  });

  test("wrong-type copy names the extension, not the file", () => {
    expect(defaultStrings.mediaWrongType).toBe("{ext} isn’t supported. Use {types}.");
    expect(defaultStrings.mediaWrongTypeNoTypes).toBe("{ext} isn’t supported.");
  });

  test("the media keys match the prototype's STRINGS table", async () => {
    const { readFile } = await import("node:fs/promises");
    const html = await readFile(
      new URL("../../docs/specs/artefacts/2026-11-media-widget.html", import.meta.url),
      "utf8",
    );
    const table = html.slice(
      html.indexOf("const STRINGS = {"),
      html.indexOf("\n      };", html.indexOf("const STRINGS = {")),
    );
    const proposed = Object.fromEntries(
      [...table.matchAll(/^\s+(media\w+):\s*\n?\s*"((?:[^"\\]|\\.)*)"/gm)].map((match) => [match[1], match[2]]),
    );
    expect(Object.keys(proposed).length).toBeGreaterThan(60);
    // Removed by the background-save ruling (option B, 2026-11-29): an upload never saves by itself.
    const removed = new Set(["mediaSavedLater"]);
    for (const key of removed) expect(key in defaultStrings).toBe(false);
    for (const [key, text] of Object.entries(proposed)) {
      if (removed.has(key)) continue;
      expect([key, (defaultStrings as Record<string, string>)[key]]).toEqual([key, text]);
    }
  });
});
