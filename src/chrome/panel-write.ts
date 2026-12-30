// Panel writes (#98), the shell: `api.document`, `writeField` and `writeFields`. Every rule and invariant is in the
// core's header (panel-write-core.ts): this module holds its state, joins the write chain, sends the request and hands
// the page's effects to the mount (`PanelWriteHost`), in the order the core gave them.
//
// Invariants of the shell
// - P1: from the call to its place on the chain runs in one synchronous go (`write` awaits nothing before
//   `Session.run`), so writes go out in the order they were called.
// - The state is stored before any effect is carried out, so an effect that runs host code (a widget's commit, a
//   `cms:change` listener) that calls again steps from the newest state.
// - A call ends inside its own task, before the chain goes on: whoever waits on the chain finds its paths let go. If an
//   earlier task broke the chain and this one never ran, it ends as its promise rejects.
// - The promise is the task's result: it settles once, after the page shows the outcome.
import { ContentRequestError, type ContentClient } from "../http/client.ts";
import {
  holds,
  initialPanel,
  panelStep,
  readCall,
  type AnswerAs,
  type PageFacts,
  type PanelCall,
  type PanelEffect,
  type PanelEvent,
  type Refusal,
} from "./panel-write-core.ts";
import type { Session } from "./session.ts";
import type { EditorApi, WireDocument } from "./types.ts";

/** What the page does for a panel write, named as the core's effects are. */
export interface PanelWriteHost {
  client: Pick<ContentClient, "field" | "writeFields">;
  session: Session;
  page(key: string): PageFacts;
  commitOpen(): void;
  giveUpOpening(): void;
  saving(): void;
  /** The catch-up rule of every guarded write: a conflict is taken and the page repainted before it is rethrown. */
  guarded<Result>(key: string, task: () => Promise<Result>): () => Promise<Result>;
  dropFailed(key: string, paths: readonly string[]): void;
  repaint(what: "document" | "paths", key: string, paths: readonly string[], payload: unknown): void;
  listsLanded(key: string, paths: readonly string[]): void;
  askAgain(key: string): void;
  dataOrder(key: string, paths: readonly string[], payload: unknown): void;
  saved(): void;
  forgetUndo(key: string): void;
  toast(what: "failed" | "conflict", key: string, error: unknown): void;
  recheck(): void;
}

export interface PanelWrites extends Pick<EditorApi, "document" | "writeField" | "writeFields"> {
  /** Whether a panel write to the document is on its way: with `path`, one that overlaps it. */
  holds(key: string, path?: string): boolean;
  destroy(): void;
}

type Method = "writeField" | "writeFields";

const STATUS: Record<Refusal["code"], number> = { bad_request: 400, not_found: 404, conflict: 409 };

/** A refusal of the editor's own, as the server's would arrive. */
const errorOf = ({ code, message }: Refusal) => new ContentRequestError(STATUS[code], code, message);

/** How a call ended: its answer and the version it was sent with, or its error. */
interface Outcome {
  expected?: number;
  answer?: WireDocument;
  error?: unknown;
}

export function createPanelWrites(host: PanelWriteHost): PanelWrites {
  const { session, client } = host;
  let state = initialPanel;

  function step(event: PanelEvent): PanelEffect[] {
    const next = panelStep(state, event);
    state = next.state;
    return next.effects;
  }

  /** The error of a refusal the core decided on, said in the console when the developer should hear it. */
  function refusalIn(method: string, effects: readonly PanelEffect[]): ContentRequestError | undefined {
    const effect = effects.find((candidate) => candidate.kind === "reject");
    if (!effect) return undefined;
    if (effect.warn) console.warn(`[yl-editor] ${method}: ${effect.refusal.message}. See docs/chrome.md.`);
    return errorOf(effect.refusal);
  }

  function take(as: AnswerAs, { expected, answer }: Outcome): void {
    if (!answer || expected === undefined) return;
    if (as === "own") session.applyWrite(expected, answer);
    else session.applyForeignWrite(expected, answer);
  }

  /** Carries out what the core says of a call that has ended. */
  function tell(call: PanelCall, effects: readonly PanelEffect[], outcome: Outcome): void {
    const { key } = call;
    const paths = call.entries.map((entry) => entry.path);
    for (const effect of effects) {
      switch (effect.kind) {
        case "take":
          take(effect.as, outcome);
          break;
        case "count":
          session.touch(key, paths);
          break;
        case "dropFailed":
          host.dropFailed(key, paths);
          break;
        case "repaint":
          host.repaint(effect.what, key, paths, outcome.answer?.payload);
          break;
        case "showHeld": {
          const held = session.documents.get(key)?.payload;
          if (held !== undefined) host.repaint("document", key, paths, held);
          break;
        }
        case "listsLanded":
          host.listsLanded(key, paths);
          break;
        case "askAgain":
          host.askAgain(key);
          break;
        case "dataOrder":
          host.dataOrder(key, paths, outcome.answer?.payload);
          break;
        case "saved":
          host.saved();
          break;
        case "forgetUndo":
          host.forgetUndo(key);
          break;
        case "toast":
          host.toast(effect.what, key, outcome.error);
          break;
        case "recheck":
          host.recheck();
          break;
      }
    }
  }

  /** The call's turn on the chain: at most one request, and its ending, before the chain goes on. */
  async function turn(id: number, method: Method, call: PanelCall): Promise<void> {
    const { key, entries } = call;
    // An old text is about to be refused, and a `load` dropped the content the page must then show: one read, no retry.
    // Before the step, so the paths stay held meanwhile. A failed read leaves the page as it is. None after `destroy()`.
    const foreign = session.foreignVersion(key);
    const behind = !state.destroyed && call.basedOn !== undefined && foreign !== undefined && call.basedOn < foreign;
    if (behind && session.documents.get(key)?.payload === undefined) await session.document(key).catch(() => undefined);
    const known = session.documents.get(key);
    const effects = step({
      type: "turn",
      id,
      document: known && { version: known.version, foreign: session.foreignVersion(key) },
    });
    const refused = refusalIn(method, effects);
    if (refused) {
      tell(call, effects, { error: refused });
      throw refused;
    }
    const send = effects.find((effect) => effect.kind === "send");
    if (!send) return;
    const { expected } = send;
    const [first] = entries;
    let answer: WireDocument;
    try {
      answer = await host.guarded(key, () =>
        method === "writeField" && first
          ? client.field(key, first.path, first.value, { expectedVersion: expected })
          : client.writeFields(key, [...entries], { expectedVersion: expected }),
      )();
    } catch (error) {
      const conflict = error instanceof ContentRequestError && error.code === "conflict";
      tell(call, step({ type: "failed", id, conflict }), { error });
      throw error;
    }
    tell(call, step({ type: "landed", id }), { expected, answer });
  }

  async function write(method: Method, key: unknown, given: unknown, options: unknown): Promise<void> {
    const read = readCall(method, key, given, options);
    if ("refusal" in read) throw errorOf(read.refusal);
    const { call } = read;
    const paths = call.entries.map((entry) => entry.path);
    const effects = step({ type: "call", key: call.key, paths, page: host.page(call.key) });
    const refused = refusalIn(method, effects);
    if (refused) throw refused;
    // The page's own edit first, so its save is ahead on the chain. It runs host code, which may destroy the mount.
    if (effects.some((effect) => effect.kind === "commitOpen")) host.commitOpen();
    if (effects.some((effect) => effect.kind === "giveUpOpening")) host.giveUpOpening();
    const joined = step({
      type: "join",
      key: call.key,
      paths,
      ...(call.basedOn === undefined ? {} : { basedOn: call.basedOn }),
    });
    const late = refusalIn(method, joined);
    if (late) throw late;
    host.saving();
    const place = joined.find((effect) => effect.kind === "enqueue");
    if (!place) return;
    try {
      await session.run(call.key, () => turn(place.id, method, call));
    } catch (error) {
      // Nothing left to end, unless an earlier task broke the chain and this one never had its turn.
      tell(call, step({ type: "failed", id: place.id, conflict: false }), { error });
      throw error;
    }
  }

  async function read(key: unknown): Promise<WireDocument> {
    const bad = (message: string) => errorOf({ code: "bad_request", message });
    if (typeof key !== "string") throw bad("document: the document key is not a string");
    if (state.destroyed) throw bad("The editor has been destroyed");
    const loaded = () => {
      if (session.documents.has(key)) return;
      const message = `The page has not loaded a document ${key}`;
      console.warn(`[yl-editor] document: ${message}. See docs/chrome.md.`);
      throw errorOf({ code: "not_found", message });
    };
    loaded();
    await session.pending(key).catch(() => undefined);
    // A Discard queued before it may have deleted it.
    loaded();
    return structuredClone(await session.document(key));
  }

  return {
    document: read,
    writeField: (key, path, value, options) => write("writeField", key, [{ path, value }], options),
    writeFields: (key, entries, options) => write("writeFields", key, entries, options),
    holds: (key, path) => holds(state, key, path),
    destroy: () => void step({ type: "destroy" }),
  };
}
