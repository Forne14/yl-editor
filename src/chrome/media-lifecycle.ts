// Stub: the media lifecycle (see the next commit).
import type { ContentClient } from "../http/client.ts";
import type { WireMedia } from "../http/wire-types.ts";
import type { MediaTaskOptions, MediaTask, MediaTaskState } from "./media-task.ts";
import type { SaveState } from "./session.ts";
import type { BackgroundTask, BackgroundTaskState, Widget, WidgetContext } from "./types.ts";

export type ShownState = SaveState | "uploading";

export function taskState(_task: BackgroundTask): BackgroundTaskState {
  throw new Error("not implemented");
}

export function shownFieldState(_slot: SaveState, _task: BackgroundTask | undefined): ShownState {
  throw new Error("not implemented");
}

const DEFAULT_MEDIA = new WeakSet<Widget>();

export function markDefaultMediaWidget<W extends Widget>(widget: W): W {
  DEFAULT_MEDIA.add(widget);
  return widget;
}

export function isDefaultMediaWidget(widget: Widget | undefined): boolean {
  return widget !== undefined && DEFAULT_MEDIA.has(widget);
}

export interface MediaOptions {
  jobTimeoutMs: number;
}

export function readMediaOptions(_raw: { jobTimeoutMs?: unknown } | undefined, _warn = console.warn): MediaOptions {
  throw new Error("not implemented");
}

export function provideMediaOptions(_ctx: WidgetContext, _options: MediaOptions): void {
  throw new Error("not implemented");
}

export function contextMediaOptions(_ctx: WidgetContext): MediaOptions {
  throw new Error("not implemented");
}

export type MediaBackgroundTask = BackgroundTask & { readonly media: MediaTask };

export interface BackgroundMediaOptions extends Omit<MediaTaskOptions, "client"> {
  client: Pick<ContentClient, "uploadMedia" | "mediaJob" | "cancelMediaJob">;
  toValue(media: WireMedia): unknown;
  failure(state: Extract<MediaTaskState, { phase: "failed" | "gave-up" }>): { message: string; action?: string };
}

export function startBackgroundMedia(_options: BackgroundMediaOptions): MediaBackgroundTask {
  throw new Error("not implemented");
}

export function readyMedia(_task: BackgroundTask): WireMedia | undefined {
  throw new Error("not implemented");
}

export function addressExists(_payload: unknown, _path: string, _read: (root: unknown, path: string) => unknown): boolean {
  throw new Error("not implemented");
}
