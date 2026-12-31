import { type ContentClient } from "../http/client.ts";
import type { FieldRecord } from "./fields.ts";
import { type Issue, type Mark, type ReadinessEvent, type ReadinessState } from "./readiness-core.ts";
import { type Strings } from "./strings.ts";
/** How long a check may take before the row says it failed. */
export declare const CHECK_TIMEOUT_MS = 10000;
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
/**
 * The paths an issue may be written as in `data-edit-field`, longest first: each prefix of the issue, with every item by
 * its key or by its index (`everyForm`), the wholly keyed one first. The nearest field above an issue is the first one
 * that matches. With the server's `field` (review round 4), the keys are its own, and the indexes come from the issue's
 * path when the two have as many steps; no payload is read. Without it, the keys are read from `payload`, the session's
 * draft as it knows it.
 */
export declare function candidatePaths(path: readonly (string | number)[], payload: unknown, field?: string): string[][];
/**
 * The field Go to field focuses for a resolved issue: the first reachable copy at exactly `path`, in page order (M12 of
 * #102). One resolution, shared with the mount, which shows that field's stacked item first (P17, #83 review round 3).
 */
export declare const focusTarget: (fields: readonly FieldRecord[], key: string, path: string) => FieldRecord | undefined;
/**
 * What Go to field marks (#102, rule 1): every field each issue reaches, one mark per issue and field path (a field shown
 * twice has one, drawn on both). `issue` is the issue's own path, keyed where the item has a key.
 */
export declare function marksOf(key: string, issues: readonly Issue[], fields: readonly FieldRecord[], payload: unknown): Mark[];
/** The messages of one field's marks, as the badge and the description show them (rule 7); "" when none is left. */
export declare function messagesOf(marks: readonly Mark[]): string;
/**
 * A written path in every form a field may write it: each item on the way by its key or by its index, step by step
 * (`everyForm`, which has the bound), read from the payload that landed (rule 8). The core then compares paths exactly.
 */
export declare function writtenPaths(path: string, payload: unknown): string[];
/**
 * Which page field, if any, each issue of `key` reaches: markup decides, never layout. An empty path reaches none
 * (`document`), and nothing does while not editing (`notEditing`). Else the field at the issue's path or the nearest
 * above it; else the first field under the issue's path in page order (an issue on `cover` reaches `cover.desktop`
 * before `cover.phone`). Only dressed fields count: they are the ones Go to field can focus. "off" only when none.
 */
export declare function resolveIssues(key: string, issues: readonly Issue[], fields: readonly FieldRecord[], payload: unknown, canEdit: boolean, editing: boolean): ResolvedIssue[];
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
export declare function createReadiness(host: ReadinessHost): Readiness;
//# sourceMappingURL=readiness.d.ts.map