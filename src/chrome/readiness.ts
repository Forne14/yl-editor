// The Publish sheet's readiness shell (#84): carries out what `readiness-core.ts` decides. It asks `publish-check`
// (one ticket and one AbortController per request, a 10 s timeout on the request), matches the host's issues to the
// page's fields for the sheet's rows, and carries out Go to field (scroll the field into view and focus it, never open
// it). Rules live in the core; this file only does effects.
//
// It writes nothing to host markup: the field markers moved to #102 (Chrome: field markers for publish readiness) in
// review round 5. Go to field only moves focus, which a dressed field takes as it does from the keyboard.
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
//   issue's path or the nearest above it; else the first field under it in page order. Dressed fields only (review
//   round 7). "Not on this page" only when none. First, in this order (review round 2): an empty path is the whole document's (`document`), and while not
//   editing no issue reaches a field (`notEditing`); both show the host's message only, with no Go to field, no note
//   and no console warning. Only an `off` issue warns, once per document per mount. A publisher without edit access
//   gets `locked`.
// - FIELD (review round 4). An issue is matched on the server's `field` first (the path as the page writes it, keyed
//   on keyed items), by the same rule: the field itself, the nearest above, else the fields under it. The index form
//   from the issue's own `path` is tried beside it at each level, so a page that writes a keyed item by index is still
//   reached. No payload is read for such an issue: the session's cached draft decides only for an issue without
//   `field` (a server from before it), the old matching kept as the fallback.
// - GO TO FIELD. A `focus` effect reaches only a dressed field (`detach` set) at the resolved path; anything else is a
//   no-op. It scrolls the field to the centre and focuses it; it never opens the widget (Enter or a click does).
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
import type { FieldRecord } from "./fields.ts";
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
 * The paths an issue may be written as in `data-edit-field`, longest first: each prefix of the issue, in the keyed
 * form (`team[_key=ana].photo`) and the index form (`team.0.photo`). The nearest field above an issue is the first one
 * that matches. With the server's `field` (review round 4), the keyed form is its own, and the index form comes from
 * the issue's path when the two have as many steps; no payload is read. Without it, the keyed form is mapped from
 * `payload`, the session's draft as it knows it.
 */
export function candidatePaths(path: readonly (string | number)[], payload: unknown, field?: string): string[][] {
  const out: string[][] = [];
  if (field !== undefined) {
    const steps = fieldSteps(field);
    const aligned = steps.length === path.length;
    for (let length = steps.length; length >= 1; length -= 1) {
      const keyed = joinSteps(steps.slice(0, length));
      const indexed = aligned ? path.slice(0, length).join(".") : keyed;
      out.push(keyed === indexed ? [keyed] : [keyed, indexed]);
    }
    return out;
  }
  for (let length = path.length; length >= 1; length -= 1) {
    let indexed = "";
    let keyed = "";
    let node: unknown = payload;
    for (let at = 0; at < length; at += 1) {
      const segment = path[at] as string | number;
      const child =
        node !== null && typeof node === "object" ? (node as Record<string | number, unknown>)[segment] : undefined;
      if (typeof segment === "number") {
        const id = child !== null && typeof child === "object" ? (child as { _key?: unknown })._key : undefined;
        indexed += `.${segment}`;
        keyed = typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id) ? keyed + KEYED(id) : `${keyed}.${segment}`;
      } else {
        indexed += indexed === "" ? segment : `.${segment}`;
        keyed += keyed === "" ? segment : `.${segment}`;
      }
      node = child;
    }
    out.push(keyed === indexed ? [keyed] : [keyed, indexed]);
  }
  return out;
}

/** Dressed for editing: the only kind of field Go to field can focus (`detach` puts the dressing back). */
const isDressed = (record: FieldRecord) => record.detach !== undefined;

/**
 * The field Go to field focuses for a resolved issue: the first dressed record at exactly `path`, in the records' own
 * order. One resolution, shared with the mount, which shows that field's stacked item first (P17, #83 review round 3).
 */
export const focusTarget = (fields: readonly FieldRecord[], key: string, path: string): FieldRecord | undefined =>
  fields.find((record) => record.info.key === key && record.info.path === path && isDressed(record));

const inHiddenSubtree = (node: Element) => node.closest("[hidden], [inert]") !== null;

const byPageOrder = (a: FieldRecord, b: FieldRecord) =>
  a.element === b.element
    ? 0
    : a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING
      ? -1
      : 1;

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
  // Only a dressed field takes Go to field's focus (the `focus` effect's own filter), so only one is resolved to: an
  // undressed match falls through the same rule (review round 7). The records' own order is not the page's (a swap
  // appends what it brings in): sort by the markup.
  const mine = fields
    .filter((record) => record.info.key === key && isDressed(record) && !inHiddenSubtree(record.element))
    .sort(byPageOrder);
  return issues.map((issue) => {
    // A root-level rule names no field: the message is all there is (ruled in review round 2).
    if (issue.path.length === 0 || issue.field === "") return { message: issue.message, status: "document" };
    // Fields are dressed, and Go to field means something, only while editing.
    if (!editing) return { message: issue.message, status: "notEditing" };
    if (!canEdit) return { message: issue.message, status: "locked" };
    const candidates = candidatePaths(issue.path, payload, issue.field);
    for (const forms of candidates) {
      const hit = mine.find((record) => forms.includes(record.info.path));
      if (hit) return { message: issue.message, status: "field", path: hit.info.path };
    }
    const exact = candidates[0] ?? [];
    const first = mine.find((record) =>
      exact.some((form) => within(record.info.path, form) && record.info.path !== form),
    );
    if (first) return { message: issue.message, status: "field", path: first.info.path };
    return { message: issue.message, status: "off" };
  });
}

/** Every page field each issue reaches, with the issue's own path: what Go to field marks. */
export function marksOf(
  _key: string,
  _issues: readonly Issue[],
  _fields: readonly FieldRecord[],
  _payload: unknown,
): Mark[] {
  throw new Error("not implemented");
}

/** The messages of one field's marks, as the badge and the description show them; "" when none is left. */
export function messagesOf(_marks: readonly Mark[]): string {
  throw new Error("not implemented");
}

/** A written path in every form a field may write it. */
export function writtenPaths(_path: string, _payload: unknown): string[] {
  throw new Error("not implemented");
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
  /**
   * The check answered 403. The route allows canEdit OR canPublish, so both rights are gone: the host drops both and
   * sends `accessLost` (review round 3), which ends the row's check.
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
      case "focus": {
        const target = focusTarget(host.fields(), effect.key, effect.path);
        if (!target) break;
        // Scrolled in and focused, never opened: Enter or a click opens the widget.
        target.element.scrollIntoView?.({ block: "center" });
        target.element.focus();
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
