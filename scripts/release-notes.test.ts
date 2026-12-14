import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs without types
import { tagMessage } from "./release-notes.mjs";

const wrap = (body: string) =>
  `# Changelog\n\n## [Unreleased]\n\n- unreleased item\n\n## [1.2.3] - 2026-01-01\n\n${body}\n## [1.2.2] - 2025-01-01\n\n- **Breaking:** older release\n`;
const message = (body: string) => tagMessage(wrap(body), "1.2.3", "v1.2.3") as string;

describe("tagMessage", () => {
  it("lists the bullets under a ### Breaking heading until the next ### heading", () => {
    const body = "### Breaking\n\n- one\n- two\n\n### Added\n\n- not breaking\n";
    expect(message(body)).toBe("v1.2.3: breaking changes\n\n- one\n- two");
  });

  it.each([
    ["colon inside the marker", "- **Breaking:** drops x"],
    ["issue and area after the marker", "- **Breaking** (#31, wire): drops x"],
    ["marker with a trailing phrase", "- **Breaking for code that calls it:** drops x"],
  ])("lists an inline bullet: %s", (_name, bullet) => {
    const body = `### Added\n\n- plain\n\n### Changed\n\n${bullet}\n`;
    expect(message(body)).toBe(`v1.2.3: breaking changes\n\n- ${bullet.slice(2)}`);
  });

  it("lists a bullet whose Breaking marker is mid-bullet and joins its continuation lines", () => {
    const body =
      "### Fixed\n\n- a fix that spans\n  lines. **Breaking** for host CSS: the toast\n  now sets width.\n- other fix\n";
    expect(message(body)).toBe(
      "v1.2.3: breaking changes\n\n- a fix that spans lines. **Breaking** for host CSS: the toast now sets width.",
    );
  });

  it("finds the marker opening a sentence on a continuation line of a bullet", () => {
    const body = "### Fixed\n\n- first line.\n  **Breaking** second line\n";
    expect(message(body)).toBe("v1.2.3: breaking changes\n\n- first line. **Breaking** second line");
  });

  it.each([
    ["mid-sentence", "- undoes the **Breaking** toast width from 1.1.0"],
    ["inside a code span", "- documents the `**Breaking:**` marker"],
    ["glued to a word", "- see **Breakingly** odd"],
    ["as part of a hyphenated word", "- **Breaking-free** builds now ship"],
  ])("does not count a marker %s", (_name, bullet) => {
    expect(message(`### Fixed\n\n${bullet}\n`)).toBe(`v1.2.3\n\n${bullet}`);
  });

  it("keeps sub-items on their own indented lines and joins their continuation lines", () => {
    const body =
      "### Changed\n\n- **Breaking** (#31): one batch.\n  - first sub that\n    wraps.\n  - second sub\n- plain\n";
    expect(message(body)).toBe(
      "v1.2.3: breaking changes\n\n- **Breaking** (#31): one batch.\n  - first sub that wraps.\n  - second sub",
    );
  });

  it("does not count a plain bullet as breaking because a sub-item mentions the marker", () => {
    const body = "### Changed\n\n- plain parent\n  - **Breaking:** quoted in a sub-item\n";
    expect(message(body)).toBe("v1.2.3\n\n- plain parent\n  - **Breaking:** quoted in a sub-item");
  });

  it("gives a two-space paragraph after the sub-items back to the bullet, marker included", () => {
    const body = "### Changed\n\n- parent\n  - sub\n\n  More about the parent. **Breaking** for hosts.\n";
    expect(message(body)).toBe(
      "v1.2.3: breaking changes\n\n- parent More about the parent. **Breaking** for hosts.\n  - sub",
    );
  });

  it("does not attach indented lines under a plain paragraph to the bullet before it", () => {
    const body = "### Changed\n\n- a\n\nSome paragraph\n  **Breaking** indented code\n";
    expect(message(body)).toBe("v1.2.3\n\n- a");
  });

  it("mixes heading and inline bullets in changelog order without duplicates", () => {
    const body =
      "### Added\n\n- **Breaking:** inline first\n\n### Breaking\n\n- **Breaking:** under heading and marked\n- under heading\n\n### Fixed\n\n- x. **Breaking** inline last\n";
    expect(message(body)).toBe(
      "v1.2.3: breaking changes\n\n- **Breaking:** inline first\n- **Breaking:** under heading and marked\n- under heading\n- x. **Breaking** inline last",
    );
  });

  it("falls back to the tag and the first five bullets when nothing is breaking", () => {
    const body = "### Added\n\n- a\n- b\n- c\n- d\n- e\n- f\n";
    expect(message(body)).toBe("v1.2.3\n\n- a\n- b\n- c\n- d\n- e");
  });

  it("does not count a plain word breaking as a marker", () => {
    expect(message("### Added\n\n- fixes a breaking layout\n")).toBe("v1.2.3\n\n- fixes a breaking layout");
  });

  it("stops at the next ## heading, so other versions' Breaking bullets are ignored", () => {
    expect(message("### Added\n\n- only this\n")).toBe("v1.2.3\n\n- only this");
  });

  it("throws when the changelog has no heading for the version", () => {
    expect(() => tagMessage(wrap("- a\n"), "9.9.9", "v9.9.9")).toThrow('CHANGELOG.md has no "## [9.9.9]" heading');
  });
});

describe("tagMessage on the real CHANGELOG.md", () => {
  it("lists all 13 Breaking bullets of ## [1.0.0]", () => {
    const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
    const lines = (tagMessage(changelog, "1.0.0", "v1.0.0") as string).split("\n");
    expect(lines[0]).toBe("v1.0.0: breaking changes");
    const bullets = lines.slice(2).filter((line) => line.startsWith("- "));
    expect(bullets).toHaveLength(13);
    expect(bullets.every((line) => line.includes("**Breaking"))).toBe(true);
    expect(new Set(bullets).size).toBe(13);
    // The #31 batch keeps its seven sub-items as their own lines.
    expect(lines.filter((line) => line.startsWith("  - "))).toHaveLength(7);
  });
});
