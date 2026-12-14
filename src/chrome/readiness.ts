// The Publish sheet's readiness shell (#84): carries out what `readiness-core.ts` decides. It asks `publish-check`
// (one ticket and one AbortController per request, a 10 s timeout), matches the host's issues to the page's fields, and
// draws and takes back the markers that follow Go to field. Rules live in the core; this file only does effects.
//
// What it adds to host markup (host contract 2 on the board): while a field is marked, `data-cms-state="unready"` on
// the field (only while its save state is idle), and the marker badge's id in its `aria-describedby`. The badge itself
// is a node in the chrome root. Unmarking, Done and `destroy()` take both back: the attribute comes back through
// `host.restate`, the id leaves the list, the badge goes. Nothing is written while not editing (an undressed field is
// never marked).
// Bounds: one controller and one timer per running request (at most four, the core's limit), both gone when the
// request ends; one badge per marked field element; scroll and resize listeners exist only while a badge does.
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
} from "./readiness-core.ts";
import { format, type Strings } from "./strings.ts";

/** How long a check may take before the row says it failed. */
export const CHECK_TIMEOUT_MS = 10_000;

export type IssueStatus = "field" | "off" | "locked";

/**
 * An issue as the sheet row shows it. For "field": `paths` are every field it reaches, in page order, and `path` is the
 * first of them, the one Go to field focuses.
 */
export interface ResolvedIssue {
  message: string;
  status: IssueStatus;
  path?: string;
  paths?: string[];
}

const KEYED = (key: string) => `[_key=${key}]`;

/**
 * The paths a zod issue path may be written as in `data-edit-field`, longest first: each prefix of the issue path,
 * in the keyed form (`team[_key=ana].photo`) and the index form (`team.0.photo`). The nearest field above an issue
 * is the first one that matches.
 */
export function candidatePaths(path: readonly (string | number)[], payload: unknown): string[][] {
  const out: string[][] = [];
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

/** Which page field, if any, each issue of `key` reaches: markup decides, never layout. */
export function resolveIssues(
  key: string,
  issues: readonly Issue[],
  fields: readonly FieldRecord[],
  payload: unknown,
  canEdit: boolean,
): ResolvedIssue[] {
  const mine = fields.filter((record) => record.info.key === key && !inHiddenSubtree(record.element));
  return issues.map((issue) => {
    if (!canEdit) return { message: issue.message, status: "locked" };
    for (const forms of candidatePaths(issue.path, payload)) {
      const hit = mine.find((record) => forms.includes(record.info.path));
      if (hit) return { message: issue.message, status: "field", path: hit.info.path, paths: [hit.info.path] };
    }
    return { message: issue.message, status: "off" };
  });
}

/** One mark per field, with every message that reaches it (two issues on one field give one marker). */
export function marksOf(resolved: readonly ResolvedIssue[]): Mark[] {
  const marks = new Map<string, Mark>();
  for (const issue of resolved) {
    if (issue.status !== "field" || issue.path === undefined) continue;
    const mark = marks.get(issue.path) ?? { path: issue.path, messages: [] };
    mark.messages.push(issue.message);
    marks.set(issue.path, mark);
  }
  return [...marks.values()];
}

export interface ReadinessHost {
  client: Pick<ContentClient, "publishCheck">;
  strings: Strings;
  /** Where marker badges live: the chrome root. */
  container: HTMLElement;
  fields(): readonly FieldRecord[];
  /** The document's draft payload as the session knows it, for index-to-key path matching. */
  payload(key: string): unknown;
  canEdit(key: string): boolean;
  /** Resolves once none of the document's writes is queued or on the wire. */
  settled(key: string): Promise<void>;
  announce(text: string): void;
  /** Writes the field's save state again, as `showField` does, once a marker leaves it. */
  restate(record: FieldRecord): void;
  /** The check answered 403: the publisher lost access to this document. */
  forbidden(key: string): void;
  timeoutMs?: number;
}

export interface Readiness {
  state(): ReadinessState;
  dispatch(event: ReadinessEvent): void;
  subscribe(listener: () => void): () => void;
  /** The document's issues as the row shows them, with the console warning once per document. */
  resolve(key: string, issues: readonly Issue[]): ResolvedIssue[];
  /** Re-matches every standing marker against the page's fields: after a scan, a swap or a dressing. */
  sync(): void;
  /** Writes `unready` on a marked field whose save state is idle (the caller just wrote its state). */
  restateMarked(record: FieldRecord): void;
  isMarked(record: FieldRecord): boolean;
  destroy(): void;
}

interface Running {
  ticket: number;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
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
  /** Per document key, the elements dressed as unready. */
  const applied = new Map<HTMLElement, Applied>();
  const warned = new Set<string>();
  let watching = false;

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
    clearTimeout(run.timer);
    run.controller.abort();
    if (running.get(key) === run) running.delete(key);
  }

  function start(key: string, ticket: number): void {
    const controller = new AbortController();
    const run: Running = {
      ticket,
      controller,
      timer: setTimeout(() => dispatch({ type: "timedOut", key, ticket }), host.timeoutMs ?? CHECK_TIMEOUT_MS),
    };
    running.set(key, run);
    void (async () => {
      try {
        await Promise.race([host.settled(key), rejectOnAbort(controller.signal)]);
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
    clearTimeout(run.timer);
    if (running.get(key) === run) running.delete(key);
  }

  function dispatch(event: ReadinessEvent): void {
    if (destroyed && event.type !== "destroy") return;
    const step = stepReadiness(state, event);
    state = step.state;
    for (const effect of step.effects) carryOut(effect);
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
      const resolved = resolveIssues(key, issues, host.fields(), host.payload(key), host.canEdit(key));
      const off = resolved.find((issue) => issue.status === "off");
      const declared = host.fields().some((record) => record.info.key === key);
      if (off && declared && !warned.has(key)) {
        warned.add(key);
        const named = issues[resolved.indexOf(off)]?.path.join(".") ?? "";
        console.warn(
          `[@yl/editor] publish check names "${named}" for ${key}, but no editable field on this page matches it.`,
        );
      }
      return resolved;
    },
    sync,
    restateMarked: (record) => {
      if (applied.has(record.element)) markState(record);
    },
    isMarked: (record) => applied.has(record.element),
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
