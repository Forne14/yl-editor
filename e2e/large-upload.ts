// A PNG larger than any socket buffer, for specs that hold an upload mid-way (the demo's `holdAfterBytes`). Linux CI
// takes a few MB into its loopback buffers at once, so a 3 MB body reads as all sent before the server reads a byte.
// Written once per name to the OS temp directory and handed to the file chooser by path: a 32 MB buffer sent over the
// browser protocol for every test is slow enough to time tests out on a loaded machine.
import { mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buns, makePng } from "../examples/demo/media-images.ts";

export const LARGE_BODY = 32_000_000;
/** The hero's maxBytes hint raised to take it (`?heroMaxBytes=`). */
export const LARGE_HERO = `&heroMaxBytes=${40_000_000}`;

const directory = join(tmpdir(), "yl-editor-e2e-large");

/** The path of a LARGE_BODY PNG named `name`, written if it isn't there yet. */
export function largePng(name: string): string {
  const path = join(directory, name);
  try {
    if (statSync(path).size === LARGE_BODY) return path;
  } catch {
    // Not written yet.
  }
  mkdirSync(directory, { recursive: true });
  // Written aside and renamed, so a parallel worker never reads it half written.
  const partial = `${path}.${process.pid}.part`;
  writeFileSync(partial, makePng(200, 120, buns, LARGE_BODY));
  renameSync(partial, path);
  return path;
}
