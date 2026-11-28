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

describe("media strings", () => {
  test("wrong-type copy names the extension, not the file", () => {
    expect(defaultStrings.mediaWrongType).toBe("{ext} isn’t supported. Use {types}.");
    expect(defaultStrings.mediaWrongTypeNoTypes).toBe("{ext} isn’t supported.");
  });
});
