// The readiness shell (#84, #102): carries out what `readiness-core.ts` decides. It asks `publish-check` (one ticket and
// one AbortController per request, a 10 s timeout on the request), matches the host's issues to the page's fields for the
// sheet's rows and the field markers, and carries out Go to field (scroll the field into view and focus it, never open
// it). Rules live in the core; this file only does effects.
//
// It writes nothing to host markup. A marked field is drawn by the mount's `showField` and `syncBadge`, which a `redraw`
// effect calls through `host.redraw`; Go to field only moves focus, as the keyboard does.
//
// Field markers (#102): `marksOf` says which fields an issue marks, `messagesOf` with which words, `writtenPaths` how a
// landed write is told to the core. All pure: they read the markup and a payload, and keep nothing.
//
// Invariants of the shell (review round 1 of #101, feat(chrome): publish readiness on the Publish sheet):
// - CLAIMS AND RELEASES. `running` holds one entry per `ask` the core issued and has not ended: `start` claims it, and
//   exactly one of `finish` (an answer or a failure landed) or `stop` (an `abort` effect, `destroy`) releases it, each
//   clearing that entry's timer if it has one. An entry is only released by its own run (`running.get(key) === run`),
//   so a superseded run never frees its successor.
// - TIMEOUT. The 10 s cover the `publish-check` request only: the timer starts once `host.settled(key)` has resolved
//   and the request goes out, never during the wait for the document's writes. An abort during that wait (the sheet
//   closing, a newer ticket) ends the run before any timer or request exists. One timer per running request, at most.
// - RESOLUTION. Markup decides which field an issue reaches, never layout (ruled in review round 1): the field at the
//   issue's path or the nearest above it; else the first field under it in page order (Go to field marks them all).
//   Dressed fields only (review round 7). "Not on this page" only when none. First, in this order (review round 2): an
//   empty path is the whole document's (`document`), and while not editing no issue reaches a field (`notEditing`); both show the host's message only, with no Go to field, no note
//   and no console warning. Only an `off` issue warns, once per document per mount. A publisher without edit access
//   gets `locked`.
// - FIELD (review round 4). An issue is matched on the server's `field` first (the path as the page writes it, keyed
//   on keyed items), by the same rule: the field itself, the nearest above, else the fields under it. The index form
//   from the issue's own `path` is tried beside the key at each step, so a page that writes a keyed item by index is still
//   reached. No payload is read for such an issue: the session's cached draft decides only for an issue without
//   `field` (a server from before it), the old matching kept as the fallback.
// - GO TO FIELD. A `focus` effect reaches only a dressed field (`detach` set) at the resolved path, its first copy in
//   page order outside `hidden` and `inert` (#102); anything else is a no-op. It scrolls the box the field is seen as (`seenBox`) to the centre and focuses the field; it never opens the widget (Enter or a click does).
//   Resolution uses the same filter (`isDressed`, review round 7), so every Go to field button reaches a focusable
//   field: an undressed match falls through to the next rule (above, under, off), never to a button that does nothing.
//   A field undressed after the row drew it (Done, a swap) redraws the row through `sync()`.
// - REDRAW. `sync()` from the outside (a scan, a swap, a dressing, a refresh) notifies the subscribers, so a sheet row
//   that shows Go to field, Not on this page or Needs edit access redraws when the fields, payload or edit access it
//   was drawn from change.
// - WHAT THE HOST OWES (review round 3, in `mount.ts`). The sheet row draws `rowView` from the core, never a count from
//   a bare phase. `forbidden` (a 403) drops edit and publish access and sends `accessLost`. A refresh sends `moved`
//   when the version it found differs from the one held before it, computed without waiting on any write, so it never
//   delays `dress()`. A catch-up (`took`) is always another editor's document.
// Bounds: one controller and at most one timer per running request (at most four, the core's limit), both gone when
// the request ends.
import { ContentRequestError, type ContentClient } from "../http/client.ts";
import type { PublishCheckResponse } from "../http/wire-types.ts";
import { isItemKey, valueAtPath } from "./dom.ts";
import type { FieldRecord } from "./fields.ts";
import { seenBox } from "./media-render.ts";
import {
  initialReadiness,
  stepReadiness,
  type Issue,
  type Mark,
  type ReadinessEffect,
  type ReadinessEvent,
  type ReadinessState,
  within,
} from "./readiness-core.ts";
import { format, type Strings } from "./strings.ts";

/** How long a check may take before the row says it failed. */
export const CHECK_TIMEOUT_MS = 10_000;

export type IssueStatus = "field" | "off" | "locked" | "document" | "notEditing";

/**
 * An issue as the sheet row shows it. "document" (an empty path) and "notEditing" show the message only. For "field",
 * `path` is the field Go to field focuses: the one at or above the issue, else the first under it in page order.
 */
export interface ResolvedIssue {
  message: string;
  status: IssueStatus;
  path?: string;
}

const KEYED = (key: string) => `[_key=${key}]`;
const KEY_MARKER = "[_key=";

/** A field path's steps, one per issue path step: `team[_key=a].photo` is `team`, `[_key=a]`, `photo`. */
const fieldSteps = (field: string) => (field === "" ? [] : field.split(/\.|(?=\[_key=)/));

const joinSteps = (steps: readonly string[]) =>
  steps.reduce((out, step) => (out === "" || step.startsWith(KEY_MARKER) ? out + step : `${out}.${step}`), "");

/**
 * Every path that writes each step in one of its forms, the first form of every step first. A page may write one item by
 * its key and the next by its index. Bound: a step has two forms at most, and only an item in a list has two, so there
 * are 2^(lists the path goes through) paths; a content path goes through one or two.
 */
const everyForm = (steps: readonly (readonly string[])[]): string[] => {
  let paths: string[][] = [[]];
  for (const forms of steps) paths = paths.flatMap((path) => [...new Set(forms)].map((form) => [...path, form]));
  return paths.map(joinSteps);
};

/**
 * The paths an issue may be written as in `data-edit-field`, longest first: each prefix of the issue, with every item by
 * its key or by its index (`everyForm`), the wholly keyed one first. The nearest field above an issue is the first one
 * that matches. With the server's `field` (review round 4), the keys are its own, and the indexes come from the issue's
 * path when the two have as many steps; no payload is read. Without it, the keys are read from `payload`, the session's
 * draft as it knows it.
 */
export function candidatePaths(path: readonly (string | number)[], payload: unknown, field?: string): string[][] {
  let steps: string[][];
  if (field !== undefined) {
    const named = fieldSteps(field);
    steps = named.map((step, at) => (named.length === path.length ? [step, String(path[at])] : [step]));
  } else {
    let node = payload;
    steps = path.map((segment) => {
      node =
        node !== null && typeof node === "object" ? (node as Record<string | number, unknown>)[segment] : undefined;
      const id = typeof segment === "number" ? valueAtPath(node, "_key") : undefined;
      return isItemKey(id) ? [KEYED(id), String(segment)] : [String(segment)];
    });
  }
  return steps.map((_, at) => everyForm(steps.slice(0, steps.length - at)));
}

/** Dressed for editing: the only kind of field Go to field can focus (`detach` puts the dressing back). */
const isDressed = (record: FieldRecord) => record.detach !== undefined;

const inHiddenSubtree = (node: Element) => node.closest("[hidden], [inert]") !== null;

const byPageOrder = (a: FieldRecord, b: FieldRecord) =>
  a.element === b.element
    ? 0
    : a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING
      ? -1
      : 1;

/**
 * The fields of `key` an issue can reach, in page order: dressed, and not `hidden` or `inert`. Only a dressed field takes
 * Go to field's focus, so only one is resolved to: an undressed match falls through (review round 7 of #101). The
 * records' own order is not the page's (a swap appends what it brings in): sorted by the markup.
 */
const reachable = (fields: readonly FieldRecord[], key: string): FieldRecord[] =>
  fields
    .filter((record) => record.info.key === key && isDressed(record) && !inHiddenSubtree(record.element))
    .sort(byPageOrder);

/**
 * The field Go to field focuses for a resolved issue: the first reachable copy at exactly `path`, in page order (M12 of
 * #102). One resolution, shared with the mount, which shows that field's stacked item first (P17, #83 review round 3).
 */
export const focusTarget = (fields: readonly FieldRecord[], key: string, path: string): FieldRecord | undefined =>
  reachable(fields, key).find((record) => record.info.path === path);

/** The fields among `mine` one issue reaches: those at its path, else at the nearest above, else every one under it. */
function reachedBy(issue: Issue, mine: readonly FieldRecord[], payload: unknown): FieldRecord[] {
  const candidates = candidatePaths(issue.path, payload, issue.field);
  for (const forms of candidates) {
    const hits = mine.filter((record) => forms.includes(record.info.path));
    if (hits.length > 0) return hits;
  }
  const exact = candidates[0] ?? [];
  return mine.filter((record) => exact.some((form) => within(record.info.path, form)));
}

/** A root-level rule names no field: the message is all there is (ruled in review round 2 of #101). */
const isDocumentIssue = (issue: Issue) => issue.path.length === 0 || issue.field === "";

/**
 * What Go to field marks (#102, rule 1): every field each issue reaches, one mark per issue and field path (a field shown
 * twice has one, drawn on both). `issue` is the issue's own path, keyed where the item has a key.
 */
export function marksOf(
  key: string,
  issues: readonly Issue[],
  fields: readonly FieldRecord[],
  payload: unknown,
): Mark[] {
  const mine = reachable(fields, key);
  return issues
    .filter((issue) => !isDocumentIssue(issue))
    .flatMap((issue) => {
      const own = candidatePaths(issue.path, payload, issue.field)[0]?.[0] ?? "";
      const paths = new Set(reachedBy(issue, mine, payload).map((record) => record.info.path));
      return [...paths].map((path) => ({ path, issue: own, message: issue.message }));
    });
}

/** The messages of one field's marks, as the badge and the description show them (rule 7); "" when none is left. */
export function messagesOf(marks: readonly Mark[]): string {
  return [...new Set(marks.map((mark) => mark.message.trim()).filter((message) => message !== ""))].join(" · ");
}

/**
 * A written path in every form a field may write it: each item on the way by its key or by its index, step by step
 * (`everyForm`, which has the bound), read from the payload that landed (rule 8). The core then compares paths exactly.
 */
export function writtenPaths(path: string, payload: unknown): string[] {
  let node = payload;
  return everyForm(
    fieldSteps(path).map((step) => {
      const items = Array.isArray(node) ? (node as unknown[]) : undefined;
      const named = step.startsWith(KEY_MARKER) ? step.slice(KEY_MARKER.length, -1) : undefined;
      const at = named === undefined ? step : String(items?.findIndex((item) => valueAtPath(item, "_key") === named));
      const child = valueAtPath(node, at);
      const itemKey = items ? valueAtPath(child, "_key") : undefined;
      node = child;
      return [step, ...(isItemKey(itemKey) ? [KEYED(itemKey)] : []), ...(child === undefined ? [] : [at])];
    }),
  );
}

/**
 * Which page field, if any, each issue of `key` reaches: markup decides, never layout. An empty path reaches none
 * (`document`), and nothing does while not editing (`notEditing`). Else the field at the issue's path or the nearest
 * above it; else the first field under the issue's path in page order (an issue on `cover` reaches `cover.desktop`
 * before `cover.phone`). Only dressed fields count: they are the ones Go to field can focus. "off" only when none.
 */
export function resolveIssues(
  key: string,
  issues: readonly Issue[],
  fields: readonly FieldRecord[],
  payload: unknown,
  canEdit: boolean,
  editing: boolean,
): ResolvedIssue[] {
  const mine = reachable(fields, key);
  return issues.map((issue) => {
    if (isDocumentIssue(issue)) return { message: issue.message, status: "document" };
    // Fields are dressed, and Go to field means something, only while editing.
    if (!editing) return { message: issue.message, status: "notEditing" };
    if (!canEdit) return { message: issue.message, status: "locked" };
    const [first] = reachedBy(issue, mine, payload);
    if (first) return { message: issue.message, status: "field", path: first.info.path };
    return { message: issue.message, status: "off" };
  });
}

export interface ReadinessHost {
  client: Pick<ContentClient, "publishCheck">;
  strings: Strings;
  fields(): readonly FieldRecord[];
  /**
   * The document's draft payload as the session knows it, for index-to-key path matching of an issue that carries no
   * `field` (a server from before it). An issue with `field` never reads it.
   */
  payload(key: string): unknown;
  canEdit(key: string): boolean;
  /** Resolves once none of the document's writes is queued or on the wire. */
  settled(key: string): Promise<void>;
  announce(text: string): void;
  /** The document's marks changed (#102): its dressed fields are shown again, then the badge. */
  redraw(key: string): void;
  /**
   * The check answered 403. The route allows canEdit OR canPublish, so both rights are gone: the host drops both and
   * sends `editLost` and `accessLost` (review round 3), which end the marks and the row's check.
   */
  forbidden(key: string): void;
  timeoutMs?: number;
}

export interface Readiness {
  state(): ReadinessState;
  dispatch(event: ReadinessEvent): void;
  subscribe(listener: () => void): () => void;
  /** The document's issues as the row shows them, with the console warning once per document. */
  resolve(key: string, issues: readonly Issue[]): ResolvedIssue[];
  /** What Go to field marks: every field the document's listed issues reach on the page now (#102). */
  marks(key: string): Mark[];
  /** The page's fields changed (a scan, a swap, a dressing): tells the subscribers, so a row drawn from them redraws. */
  sync(): void;
  destroy(): void;
}

interface Running {
  ticket: number;
  controller: AbortController;
  /** Set once the writes have settled and the request goes out: the timeout covers the request only. */
  timer?: ReturnType<typeof setTimeout>;
}

const rejectOnAbort = (signal: AbortSignal): Promise<never> =>
  new Promise((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

export function createReadiness(host: ReadinessHost): Readiness {
  let state = initialReadiness();
  let destroyed = false;
  const listeners = new Set<() => void>();
  const running = new Map<string, Running>();
  const warned = new Set<string>();

  function carryOut(effect: ReadinessEffect): void {
    switch (effect.type) {
      case "ask":
        start(effect.key, effect.ticket);
        break;
      case "abort": {
        const run = running.get(effect.key);
        if (run?.ticket !== effect.ticket) break;
        stop(effect.key, run);
        break;
      }
      case "announce":
        host.announce(
          effect.kind === "failed"
            ? format(host.strings.readinessFailed, { key: effect.key })
            : `${effect.key}: ${
                effect.count === 1
                  ? host.strings.readinessOne
                  : format(host.strings.readinessMany, { count: effect.count })
              }`,
        );
        break;
      case "redraw":
        host.redraw(effect.key);
        break;
      case "focus": {
        const target = focusTarget(host.fields(), effect.key, effect.path);
        if (!target) break;
        // Scrolled in and focused, never opened: Enter or a click opens the widget.
        seenBox(target.element).scrollIntoView?.({ block: "center" });
        // Already scrolled: the browser's own scroll would go to the field's box, not the one it is seen as.
        target.element.focus({ preventScroll: true });
        break;
      }
    }
  }

  function stop(key: string, run: Running): void {
    if (run.timer !== undefined) clearTimeout(run.timer);
    run.controller.abort();
    if (running.get(key) === run) running.delete(key);
  }

  function start(key: string, ticket: number): void {
    const controller = new AbortController();
    const run: Running = { ticket, controller };
    running.set(key, run);
    void (async () => {
      try {
        // Closing the sheet or a newer ticket ends this wait: no timer exists yet, and no request goes out.
        await Promise.race([host.settled(key), rejectOnAbort(controller.signal)]);
        run.timer = setTimeout(() => dispatch({ type: "timedOut", key, ticket }), host.timeoutMs ?? CHECK_TIMEOUT_MS);
        // Aborting cancels the request itself; the race still drops an answer that was already on its way.
        const result: PublishCheckResponse = await Promise.race([
          host.client.publishCheck(key, { signal: controller.signal }),
          rejectOnAbort(controller.signal),
        ]);
        finish(key, run);
        dispatch({ type: "answered", key, ticket, result });
      } catch (error) {
        if (controller.signal.aborted) return;
        finish(key, run);
        if (error instanceof ContentRequestError && error.status === 403) host.forbidden(key);
        else dispatch({ type: "answered", key, ticket, result: null });
      }
    })();
  }

  function finish(key: string, run: Running): void {
    if (run.timer !== undefined) clearTimeout(run.timer);
    if (running.get(key) === run) running.delete(key);
  }

  function dispatch(event: ReadinessEvent): void {
    if (destroyed && event.type !== "destroy") return;
    const step = stepReadiness(state, event);
    state = step.state;
    for (const effect of step.effects) carryOut(effect);
    notify();
  }

  function notify(): void {
    for (const listener of [...listeners]) listener();
  }

  return {
    state: () => state,
    dispatch,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    resolve(key, issues) {
      const resolved = resolveIssues(key, issues, host.fields(), host.payload(key), host.canEdit(key), state.editing);
      const off = resolved.find((issue) => issue.status === "off");
      const declared = host.fields().some((record) => record.info.key === key);
      if (off && declared && !warned.has(key)) {
        warned.add(key);
        const issue = issues[resolved.indexOf(off)];
        const named = issue?.field ?? issue?.path.join(".") ?? "";
        console.warn(
          `[@yl/editor] publish check names "${named}" for ${key}, but no editable field on this page matches it.`,
        );
      }
      return resolved;
    },
    marks: (key) => marksOf(key, state.docs[key]?.issues ?? [], host.fields(), host.payload(key)),
    sync() {
      // The fields, payload or edit access a sheet row was drawn from may have changed: it redraws what differs.
      if (!destroyed) notify();
    },
    destroy() {
      dispatch({ type: "destroy" });
      destroyed = true;
      for (const [key, run] of [...running]) stop(key, run);
      listeners.clear();
    },
  };
}
