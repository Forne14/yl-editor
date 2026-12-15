// The stacked list's rules (#83), pure: `(state, event) → { state, effects }` and placement as numbers. No DOM, no
// timers, no `fetch`. The shell is lists.ts / list-stack.ts and mount.ts; this file is stubbed until the build lands.

export interface Rect {
  l: number;
  t: number;
  r: number;
  b: number;
}

export interface StackState {
  ids: readonly string[];
  current: string | undefined;
  epoch: number;
  started: boolean;
  toolsOpen: boolean;
}

export type StackEvent =
  | { type: "edit"; ids: readonly string[]; focused?: string }
  | { type: "dress"; ids: readonly string[] }
  | { type: "switch"; id: string }
  | {
      type: "landed";
      kind: "add" | "duplicate" | "undo";
      ids: readonly string[];
      id: string;
      epoch: number;
      focusFree: boolean;
    }
  | { type: "removed"; ids: readonly string[]; id: string }
  | { type: "moved"; ids: readonly string[] }
  | { type: "refused"; ids: readonly string[] }
  | { type: "openTools" }
  | { type: "closeTools" }
  | { type: "done" };

export type StackEffect =
  | { type: "show"; id: string | undefined }
  | { type: "announce"; id: string }
  | { type: "close-widget" }
  | { type: "release" };

export const initialStack: StackState = { ids: [], current: undefined, epoch: 0, started: false, toolsOpen: false };

export function stackStep(_state: StackState, _event: StackEvent): { state: StackState; effects: StackEffect[] } {
  throw new Error("not implemented");
}

export interface Clip {
  box: Rect;
  pad: number;
  radius: number;
}

export function clipInset(_pad: number, _radius: number): number {
  throw new Error("not implemented");
}

export function scaleOf(_rectWidth: number, _offsetWidth: number): number {
  throw new Error("not implemented");
}

export function frameArea(_input: {
  list: Rect;
  clips: readonly Clip[];
  viewport: Rect;
  margin: Rect;
  gap: number;
  bar: Rect | undefined;
}): { area: Rect; home: Rect } | undefined {
  throw new Error("not implemented");
}

export type Dock = "bottom" | "top";

export function placeStrip(_input: {
  area: Rect;
  home: Rect;
  strip: { w: number; h: number };
  gap: number;
  dock: Dock;
  topClear: number;
}): { left: number; top: number; maxWidth: number; pinned: boolean } {
  throw new Error("not implemented");
}

export function chooseDock(_bottom: Rect, _top: Rect, _fields: readonly Rect[]): Dock {
  throw new Error("not implemented");
}

export function isCompact(_areaWidth: number, _wideWidth: number, _touch: boolean): boolean {
  throw new Error("not implemented");
}

export function scrollDelta(_chip: Rect, _scroller: Rect, _peek: number, _rtl: boolean): number {
  throw new Error("not implemented");
}
