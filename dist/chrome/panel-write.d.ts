import { type ContentClient } from "../http/client.ts";
import { type PageFacts } from "./panel-write-core.ts";
import type { Session } from "./session.ts";
import type { EditorApi } from "./types.ts";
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
export declare function createPanelWrites(host: PanelWriteHost): PanelWrites;
//# sourceMappingURL=panel-write.d.ts.map