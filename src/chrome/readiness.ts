// The Publish sheet's readiness shell (#84): carries out what `readiness-core.ts` decides. It asks `publish-check`
// (one ticket and one AbortController per request, a 10 s timeout on the request), matches the host's issues to the
// page's fields, and draws and takes back the markers that follow Go to field. Rules live in the core; this file only
// does effects.
//
// What it adds to host markup (host contract 2 on the board): while a field is marked, `data-cms-state="unready"` on
// the field (only while its save state is idle), and the marker badge's id in its `aria-describedby`. The badge itself
// is a node in the chrome root. Unmarking, Done and `destroy()` take both back: the attribute comes back through
// `host.restate`, the id leaves the list, the badge goes. Nothing is written while not editing (an undressed field is
// never marked).
//
// Invariants of the shell (review round 1 of #101, feat(chrome): publish readiness on the Publish sheet):
// - CLAIMS AND RELEASES. `running` holds one entry per `ask` the core issued and has not ended: `start` claims it, and
//   exactly one of `finish` (an answer or a failure landed) or `stop` (an `abort` effect, `destroy`) releases it, each
//   clearing that entry's timer if it has one. An entry is only released by its own run (`running.get(key) === run`),
//   so a superseded run never frees its successor.
// - TIMEOUT. The 10 s cover the `publish-check` request only: the timer starts once `host.settled(key)` has resolved
//   and the request goes out, never during the wait for the document's writes. An abort during that wait (the sheet
//   closing, a newer ticket) ends the run before any timer or request exists. One timer per running request, at most.
// - MARKERS. `applied` holds one badge per marked field element, exactly the dressed, visible fields the core's marks
//   name (`wanted()`); every `mark`/`unmark` effect and every `sync()` makes `applied` equal to it. Removing an entry
//   takes back the badge, the `aria-describedby` id and the `unready` state.
// - RESOLUTION. Markup decides which fields an issue reaches, never layout (ruled in review round 1): the field at the
//   issue's path or the nearest above it; else every field under it, in page order. "Not on this page" only when none.
//   First, in this order (review round 2): an empty path is the whole document's (`document`), and while not editing
//   no issue reaches a field (`notEditing`); both show the host's message only, with no Go to field, no note and no
//   console warning. Only an `off` issue warns, once per document per mount.
// - FIELD (review round 4). An issue is matched on the server's `field` first (the path as the page writes it, keyed
//   on keyed items), by the same rule: the field itself, the nearest above, else every field under it. The index form
//   from the issue's own `path` is tried beside it at each level, so a page that writes a keyed item by index is still
//   reached. No payload is read for such an issue: the session's cached draft decides only for an issue without
//   `field` (a server from before it), the old matching kept as the fallback.
// - REDRAW. `sync()` from the outside (a scan, a swap, a dressing, a refresh) notifies the subscribers, so a sheet row
//   that shows Go to field, Not on this page or Needs edit access redraws when the fields, payload or edit access it
//   was drawn from change.
// - WHAT THE HOST OWES (review round 3, in `mount.ts`). The sheet row draws `rowView` from the core, never a count from
//   a bare phase. While `isMarked(record)`, the field's label badge stays hidden: the marker badge takes its place, and
//   the next hover or focus after the marker goes shows the label again. A state the field's own badge shows (ready to
//   save, drop here) wins instead: the marker badge is hidden (`yieldTo`) while that badge shows, and shows again when
//   it goes, if the marker still stands. At most one field yields at a time, the one the floating badge is on. `forbidden` (a 403) drops edit and publish
//   access and sends `accessLost` with both. A refresh sends `moved` only for a version this session didn't write: it
//   compares the version taken from the summaries against the versions its own writes produced while it ran, read once
//   the document's writes have settled. A catch-up (`took`) is always another editor's document.
// Bounds: one controller and at most one timer per running request (at most four, the core's limit), both gone when
// the request ends; one badge per marked field element; scroll and resize listeners exist only while a badge does.
import { ContentRequestError, type ContentClient } from "../http/client.ts";
import type { PublishCheckResponse } from "../http/wire-types.ts";
import { element, uniqueId } from "./dom.ts";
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
 * An issue as the sheet row shows it. "document" (an empty path) and "notEditing" show the message only. For "field": `paths` are every field it reaches, in page order, and `path` is the
 * first of them, the one Go to field focuses.
 */
export interface ResolvedIssue {
  message: string;
  status: IssueStatus;
  path?: string;
  paths?: string[];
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

const inHiddenSubtree = (node: Element) => node.closest("[hidden], [inert]") !== null;

const byPageOrder = (a: FieldRecord, b: FieldRecord) =>
  a.element === b.element
    ? 0
    : a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING
      ? -1
      : 1;

/**
 * Which page fields, if any, each issue of `key` reaches: markup decides, never layout. An empty path reaches none
 * (`document`), and nothing does while not editing (`notEditing`). Else the field at the issue's path or
 * the nearest above it first; else every field under the issue's path (an issue on `cover` reaches `cover.desktop` and
 * `cover.phone`), in page order, so Go to field focuses the first and marks them all. "off" only when none exist.
 */
export function resolveIssues(
  key: string,
  issues: readonly Issue[],
  fields: readonly FieldRecord[],
  payload: unknown,
  canEdit: boolean,
  editing: boolean,
): ResolvedIssue[] {
  // The records' own order is not the page's (a swap appends what it brings in): sort by the markup.
  const mine = fields.filter((record) => record.info.key === key && !inHiddenSubtree(record.element)).sort(byPageOrder);
  return issues.map((issue) => {
    // A root-level rule names no field: the message is all there is (ruled in review round 2).
    if (issue.path.length === 0 || issue.field === "") return { message: issue.message, status: "document" };
    // Fields are dressed, and Go to field means something, only while editing.
    if (!editing) return { message: issue.message, status: "notEditing" };
    if (!canEdit) return { message: issue.message, status: "locked" };
    const candidates = candidatePaths(issue.path, payload, issue.field);
    for (const forms of candidates) {
      const hit = mine.find((record) => forms.includes(record.info.path));
      if (hit) return { message: issue.message, status: "field", path: hit.info.path, paths: [hit.info.path] };
    }
    const exact = candidates[0] ?? [];
    const under = [
      ...new Set(
        mine
          .filter((record) => exact.some((form) => within(record.info.path, form) && record.info.path !== form))
          .map((record) => record.info.path),
      ),
    ];
    const [first] = under;
    if (first !== undefined) return { message: issue.message, status: "field", path: first, paths: under };
    return { message: issue.message, status: "off" };
  });
}

/**
 * One mark per field, with every message that reaches it (two issues on one field give one marker; an issue that
 * reaches several fields marks each).
 */
export function marksOf(resolved: readonly ResolvedIssue[]): Mark[] {
  const marks = new Map<string, Mark>();
  for (const issue of resolved) {
    if (issue.status !== "field") continue;
    for (const path of issue.paths ?? (issue.path === undefined ? [] : [issue.path])) {
      const mark = marks.get(path) ?? { path, messages: [] };
      mark.messages.push(issue.message);
      marks.set(path, mark);
    }
  }
  return [...marks.values()];
}

export interface ReadinessHost {
  client: Pick<ContentClient, "publishCheck">;
  strings: Strings;
  /** Where marker badges live: the chrome root. */
  container: HTMLElement;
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
  /** Writes the field's save state again, as `showField` does, once a marker leaves it. */
  restate(record: FieldRecord): void;
  /**
   * The check answered 403. The route allows canEdit OR canPublish, so both rights are gone: the host drops both and
   * sends `accessLost` with `publish` and `edit` (review round 3), which ends the row and takes the markers off.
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
  /**
   * Re-matches every standing marker against the page's fields: after a scan, a swap or a dressing. Then tells the
   * subscribers, so a sheet row drawn from the old fields redraws.
   */
  sync(): void;
  /** Writes `unready` on a marked field whose save state is idle (the caller just wrote its state). */
  restateMarked(record: FieldRecord): void;
  isMarked(record: FieldRecord): boolean;
  /**
   * The field whose own badge shows a state (ready to save, drop here): its marker badge is hidden while it does.
   * `undefined` when no state badge shows, so every marker badge shows (review round 3).
   */
  yieldTo(node: HTMLElement | undefined): void;
  destroy(): void;
}

interface Running {
  ticket: number;
  controller: AbortController;
  /** Set once the writes have settled and the request goes out: the timeout covers the request only. */
  timer?: ReturnType<typeof setTimeout>;
}

interface Applied {
  record: FieldRecord;
  badge: HTMLElement;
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
  /** Per marked field element, its badge and the record it was drawn for. */
  const applied = new Map<HTMLElement, Applied>();
  const warned = new Set<string>();
  let watching = false;
  /** The one field whose state badge shows now, if any: its marker badge is hidden. */
  let yielding: HTMLElement | undefined;

  const place = ({ record, badge }: Applied) => {
    const box = record.element.getBoundingClientRect();
    badge.style.setProperty("--cms-badge-top", `${box.top}px`);
    badge.style.setProperty("--cms-badge-left", `${box.left}px`);
  };
  const replace = () => {
    for (const entry of applied.values()) place(entry);
  };
  const watch = (on: boolean) => {
    if (on === watching) return;
    watching = on;
    const method = on ? "addEventListener" : "removeEventListener";
    window[method]("scroll", replace, { passive: true });
    window[method]("resize", replace);
  };

  const describedBy = (node: HTMLElement) => (node.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);

  function release(node: HTMLElement): void {
    const entry = applied.get(node);
    if (!entry) return;
    applied.delete(node);
    const left = describedBy(node).filter((id) => id !== entry.badge.id);
    // A field the chrome already let go of (Done) had its attribute restored: nothing to take out.
    if (left.length !== describedBy(node).length) node.setAttribute("aria-describedby", left.join(" "));
    entry.badge.remove();
    if (entry.record.detach !== undefined) host.restate(entry.record);
    if (applied.size === 0) watch(false);
  }

  function wanted(): Map<HTMLElement, { record: FieldRecord; mark: Mark }> {
    const wantedBy = new Map<HTMLElement, { record: FieldRecord; mark: Mark }>();
    for (const [key, doc] of Object.entries(state.docs)) {
      for (const mark of doc.marks) {
        for (const record of host.fields()) {
          if (record.info.key !== key || record.info.path !== mark.path) continue;
          // Only a dressed field: while not editing, host markup is never written.
          if (record.detach === undefined || inHiddenSubtree(record.element)) continue;
          wantedBy.set(record.element, { record, mark });
        }
      }
    }
    return wantedBy;
  }

  function sync(): void {
    const next = wanted();
    for (const node of [...applied.keys()]) {
      const now = next.get(node);
      // Gone, or the scan made a new record for the same element: start over for it.
      if (!now || applied.get(node)?.record !== now.record) release(node);
    }
    for (const [node, { record, mark }] of next) {
      let entry = applied.get(node);
      if (!entry) {
        const badge = element("div", {
          class: "cms-badge cms-badge--unready",
          id: uniqueId("cms-unready"),
          "aria-hidden": "true",
        });
        host.container.append(badge);
        entry = { record, badge };
        applied.set(node, entry);
        node.setAttribute("aria-describedby", [...describedBy(node), badge.id].join(" "));
        watch(true);
      }
      entry.badge.textContent = mark.messages.join(" · ");
      entry.badge.hidden = node === yielding;
      place(entry);
      markState(record);
    }
  }

  function markState(record: FieldRecord): void {
    if (record.element.dataset.cmsState === "idle") record.element.dataset.cmsState = "unready";
  }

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
      case "mark":
      case "unmark":
        sync();
        break;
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
        const target = host
          .fields()
          .find(
            (record) =>
              record.info.key === effect.key && record.info.path === effect.path && record.detach !== undefined,
          );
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
      if (destroyed) return;
      sync();
      // The fields, payload or edit access a sheet row was drawn from may have changed: it redraws what differs.
      notify();
    },
    restateMarked: (record) => {
      if (applied.has(record.element)) markState(record);
    },
    isMarked: (record) => applied.has(record.element),
    yieldTo(node) {
      yielding = node;
      for (const [marked, entry] of applied) entry.badge.hidden = marked === yielding;
    },
    destroy() {
      dispatch({ type: "destroy" });
      destroyed = true;
      for (const [key, run] of [...running]) stop(key, run);
      for (const node of [...applied.keys()]) release(node);
      watch(false);
      listeners.clear();
    },
  };
}
