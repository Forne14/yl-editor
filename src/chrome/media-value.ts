// A media field's value and hints, read by hand (no zod: this ships to the browser).
import type { DiffEntry } from "../diff.ts";
import type { Strings } from "./strings.ts";

/** A stored media value read into one form. `alt` is null when the value never wrote one (a bare id, `{ id }`). */
export interface CanonicalMedia {
  id: string;
  alt: string | null;
  decorative: boolean;
}

export type MediaRead =
  | { status: "empty"; raw: null | undefined }
  | { status: "media"; media: CanonicalMedia; raw: unknown }
  | { status: "unreadable"; raw: unknown };

export function readMediaValue(_raw: unknown): MediaRead {
  throw new Error("not implemented");
}

export function writeMediaValue(_media: CanonicalMedia, _raw?: unknown): Record<string, unknown> {
  throw new Error("not implemented");
}

export function sameMedia(_a: CanonicalMedia | null, _b: CanonicalMedia | null): boolean {
  throw new Error("not implemented");
}

export function isAltMissing(_media: CanonicalMedia): boolean {
  throw new Error("not implemented");
}

export interface MediaHints {
  accept?: readonly string[];
  maxBytes?: number;
}

export function parseAccept(_attribute: string | null): readonly string[] | undefined {
  throw new Error("not implemented");
}

export function parseMaxBytes(_attribute: string | null): number | undefined | "invalid" {
  throw new Error("not implemented");
}

export function readMediaHints(_field: Element, _warn?: (message: string) => void): MediaHints {
  throw new Error("not implemented");
}

export function acceptsFile(_accept: readonly string[] | undefined, _file: { name: string; type: string }): boolean {
  throw new Error("not implemented");
}

export function isTooLarge(_size: number, _maxBytes: number | undefined): boolean {
  throw new Error("not implemented");
}

export function mediaLocale(): string | undefined {
  throw new Error("not implemented");
}

export function formatBytes(_bytes: number, _locale?: string): string {
  throw new Error("not implemented");
}

export function describeTypes(_accept: readonly string[], _strings: Strings, _locale?: string): string {
  throw new Error("not implemented");
}

export function acceptsHint(_hints: MediaHints, _strings: Strings, _locale?: string): string | undefined {
  throw new Error("not implemented");
}

export function fileInputAccept(_accept: readonly string[] | undefined): string {
  throw new Error("not implemented");
}

export function fileExtLabel(_file: { name: string; type: string }, _strings: Strings): string {
  throw new Error("not implemented");
}

export function shortName(_name: string, _max?: number): string {
  throw new Error("not implemented");
}

export function cleanText(_text: string, _max?: number): string {
  throw new Error("not implemented");
}

export function foldMediaDiff(
  _entries: readonly DiffEntry[],
  _mediaPaths: readonly string[],
  _before: unknown,
  _after: unknown,
): DiffEntry[] {
  throw new Error("not implemented");
}

export function mediaDiffIds(_entry: DiffEntry): string[] {
  throw new Error("not implemented");
}

export function describeMediaChange(
  _entry: DiffEntry,
  _nameOf: (id: string) => string | undefined,
  _strings: Strings,
): string {
  throw new Error("not implemented");
}
