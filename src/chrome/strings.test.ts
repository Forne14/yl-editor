import { afterEach, describe, expect, test, vi } from "vitest";
import { defaultStrings, isApple, mergeStrings, shortcutFor, type Strings } from "./strings.ts";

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

describe("panel write strings (#98)", () => {
  test("a conflict names the document, in the ruled words (Q7 B)", () => {
    expect((defaultStrings as Record<string, string>)["panelConflict"]).toBe(
      "Not saved: {key} changed since this page loaded. The page now shows the latest version.",
    );
  });
});

describe("tag chip strings (#81)", () => {
  test("a removal and the chip's key hint use the ruled words", () => {
    const strings = defaultStrings as Record<string, string>;
    expect(strings["tagRemoved"]).toBe("Removed {tag}.");
    expect(strings["removeTagHint"]).toBe("Press Delete to remove.");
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

  test("#90: the video keys say what the board (§4) and the rulings (Q-K) say", () => {
    expect({
      mediaAddVideo: defaultStrings.mediaAddVideo,
      mediaEmptyVideo: defaultStrings.mediaEmptyVideo,
      mediaChooseVideo: defaultStrings.mediaChooseVideo,
      mediaDropHintVideo: defaultStrings.mediaDropHintVideo,
      mediaRemoveVideo: defaultStrings.mediaRemoveVideo,
      mediaPlayVideo: defaultStrings.mediaPlayVideo,
      mediaPauseVideo: defaultStrings.mediaPauseVideo,
      mediaVideoProcessing: defaultStrings.mediaVideoProcessing,
      mediaPlayHint: defaultStrings.mediaPlayHint,
      mediaTapHint: defaultStrings.mediaTapHint,
      mediaReadyAnnounceVideo: defaultStrings.mediaReadyAnnounceVideo,
      mediaMissingVideo: defaultStrings.mediaMissingVideo,
      mediaAnyVideo: defaultStrings.mediaAnyVideo,
    }).toEqual({
      mediaAddVideo: "Add video",
      mediaEmptyVideo: "No video yet. Press Enter to add one.",
      mediaChooseVideo: "Choose video",
      mediaDropHintVideo: "or drop a video here",
      mediaRemoveVideo: "Remove video",
      mediaPlayVideo: "Play loop",
      mediaPauseVideo: "Pause loop",
      mediaVideoProcessing: "Making a web version and a poster. You can close this and keep editing.",
      mediaPlayHint: "Hover to play",
      mediaTapHint: "Tap to play",
      mediaReadyAnnounceVideo: "{label}: ready. Press Done to use it.",
      mediaMissingVideo: "The video saved here can’t be found. Choose a new one.",
      mediaAnyVideo: "Any video",
    });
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

describe("shortcuts per platform (#31)", () => {
  test("the unused keys are gone", () => {
    for (const key of ["reloadToSee", "revisionsTitle", "yes", "no"]) expect(key in defaultStrings).toBe(false);
  });

  test("defaultStrings is frozen, so a host cannot change it for every mount", () => {
    expect(Object.isFrozen(defaultStrings)).toBe(true);
  });

  test("itemRemoved and pasteAnnounce carry a {shortcut} placeholder, not a hard-coded key", () => {
    expect(defaultStrings.itemRemoved).toContain("{shortcut}");
    expect(defaultStrings.pasteAnnounce).toContain("{shortcut}");
    expect(defaultStrings.itemRemoved).not.toMatch(/Ctrl|⌘/);
    expect(defaultStrings.pasteAnnounce).not.toMatch(/Alt|⌥/);
  });

  test("a Mac gets the symbol forms", () => {
    expect(shortcutFor(defaultStrings, "undo", true)).toBe("⌘Z");
    expect(shortcutFor(defaultStrings, "pasteOptions", true)).toBe("⌥F10");
  });

  test("any other platform gets the named keys, in the host's words", () => {
    expect(shortcutFor(defaultStrings, "undo", false)).toBe("Ctrl+Z");
    expect(shortcutFor(defaultStrings, "pasteOptions", false)).toBe("Alt+F10");
    expect(shortcutFor({ ...defaultStrings, keyControl: "Strg" }, "undo", false)).toBe("Strg+Z");
  });
});

describe("isApple reads the platform (#31)", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("an empty userAgentData.platform falls back to navigator.platform", () => {
    vi.stubGlobal("navigator", { userAgentData: { platform: "" }, platform: "MacIntel" });
    expect(isApple()).toBe(true);
  });

  test("a non-empty userAgentData.platform wins over navigator.platform", () => {
    vi.stubGlobal("navigator", { userAgentData: { platform: "Windows" }, platform: "MacIntel" });
    expect(isApple()).toBe(false);
  });
});
