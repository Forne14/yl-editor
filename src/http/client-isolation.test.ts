import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";
import * as clientEntry from "../client.ts";
import * as chromeEntry from "../chrome/index.ts";
import * as httpEntry from "./index.ts";
import { isErrorEnvelope } from "./wire-types.ts";

const src = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const coreTypes = resolve(src, "types.ts");

/** Every module specifier a source file names: static, type-only, re-export, side-effect and dynamic imports. */
const specifiersOf = (file: string): string[] => {
  const text = readFileSync(file, "utf8");
  return ts.preProcessFile(text, true, true).importedFiles.map((imported) => imported.fileName);
};

/** The `@yl/editor/client` entry and every file it reaches through relative imports. */
function clientGraph(): { files: string[]; bare: string[] } {
  const files: string[] = [];
  const bare: string[] = [];
  const queue = [resolve(src, "client.ts")];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (files.includes(file)) continue;
    files.push(file);
    for (const specifier of specifiersOf(file)) {
      if (specifier.startsWith(".")) queue.push(resolve(dirname(file), specifier));
      else bare.push(`${relative(src, file)} imports ${specifier}`);
    }
  }
  return { files, bare };
}

describe("the browser client entry stays free of zod and the core", () => {
  test("the entry and everything it imports name no package, zod included", () => {
    expect(clientGraph().bare).toEqual([]);
  });

  test("the entry and everything it imports never reach src/types.ts", () => {
    const { files } = clientGraph();
    expect(files.map((file) => relative(src, file))).toContain("http/wire-types.ts");
    expect(files.filter((file) => file === coreTypes)).toEqual([]);
  });
});

describe("the client has one entry", () => {
  test("@yl/editor/client exports the client, its error and the zod-free wire helpers", () => {
    expect(Object.keys(clientEntry).sort()).toEqual(
      [
        "ContentRequestError",
        "MAX_MEDIA_IDS",
        "UPLOAD_FILENAME_HEADER",
        "createContentClient",
        "isErrorEnvelope",
        "mediaFilename",
        "parseRetryAfter",
      ].sort(),
    );
  });

  test("@yl/editor/http and @yl/editor/chrome no longer export the client", () => {
    for (const entry of [httpEntry, chromeEntry] as Record<string, unknown>[]) {
      expect(entry).not.toHaveProperty("createContentClient");
      expect(entry).not.toHaveProperty("ContentRequestError");
    }
  });

  test("@yl/editor/http exports the handlers and the zod request schemas, not the client's constants", () => {
    const names = Object.keys(httpEntry);
    expect(names).toContain("createContentHandlers");
    expect(names).toContain("FieldRequestSchema");
    expect(names).toContain("MediaQuerySchema");
    for (const internal of [
      "ERROR_STATUS",
      "DEFAULT_BASE",
      "REQUESTED_WITH_HEADER",
      "REQUESTED_WITH_VALUE",
      "MAX_FILENAME_LENGTH",
      "ErrorEnvelopeSchema",
    ])
      expect(names).not.toContain(internal);
  });
});

describe("isErrorEnvelope", () => {
  test("accepts a well-formed envelope, with or without current", () => {
    expect(isErrorEnvelope({ error: { code: "forbidden", message: "No" } })).toBe(true);
    expect(isErrorEnvelope({ error: { code: "conflict", message: "Stale", current: { version: 2 } } })).toBe(true);
  });

  test("rejects anything else", () => {
    expect(isErrorEnvelope(null)).toBe(false);
    expect(isErrorEnvelope("Bad gateway")).toBe(false);
    expect(isErrorEnvelope({ error: "nope" })).toBe(false);
    expect(isErrorEnvelope({ error: { code: "teapot", message: "Short and stout" } })).toBe(false);
    expect(isErrorEnvelope({ error: { code: "toString", message: "Inherited" } })).toBe(false);
    expect(isErrorEnvelope({ error: { code: "forbidden" } })).toBe(false);
    expect(isErrorEnvelope({ error: { code: "conflict", message: "Stale", current: 3 } })).toBe(false);
  });
});
