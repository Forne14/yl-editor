import { type ContentClient } from "../http/client.ts";
import type { DocumentForPublishResponse, DocumentState, WireDocument } from "./types.ts";
export type SaveState = "idle" | "saving" | "saved" | "failed";
export interface SaveSlot {
    readonly id: string;
    readonly key: string;
    readonly path: string;
    state: SaveState;
    /** The value that failed to save, kept for Retry and Keep mine. */
    failedValue?: unknown;
    /** Set when the last failure was a version conflict. Set and cleared only through `Session.setConflict`. */
    conflict?: WireDocument;
    /**
     * Whether `conflict` is a document the session took (`holdConflict`, re-pointed by `take`) rather than a 409's
     * `current` held by a field save: only the first is never taken again when it is not newer (see `heldToTake`).
     */
    conflictCaughtUp?: boolean;
    pending?: {
        value: unknown;
    };
    /** The value of the request on the wire now. */
    sending?: {
        value: unknown;
    };
    scheduled?: Promise<void>;
}
/**
 * The publish sheet's look at one document. `version` is what a publish from that sheet sends as `expectedVersion`:
 * the version whose diff the sheet showed, moved forward by the editor's own writes (see `applyWrite`). Unset until the
 * diff has loaded.
 */
export interface Review {
    version?: number;
}
export interface SessionEvents {
    stateChanged(slot: SaveSlot): void;
    saved(slot: SaveSlot, value: unknown, document: WireDocument): void;
    /** `error` is a `ContentRequestError`, or whatever `fetch` threw when the server was unreachable. */
    failed(slot: SaveSlot, error: unknown): void;
    conflicted(slot: SaveSlot, current: WireDocument): void; /**
     * The session took another editor's document as the latest (see `Session.take`): a catch-up, or Keep mine or Take
     * theirs adopting a held one. Every conflict held for its key already stands against it.
     */
    took(document: WireDocument): void;
}
interface MutableDocument extends DocumentState {
    touched: boolean;
    touchedPaths: Set<string>;
}
/** The publish sheet has nothing it can honestly compare: writes kept landing, or the published payload is unreadable. */
export declare class ChangesUnavailableError extends Error {
    readonly reason: "moving" | "unreadable";
    constructor(reason: "moving" | "unreadable");
}
export declare class Session {
    private readonly client;
    private readonly events;
    private readonly panelWriting;
    readonly documents: Map<string, MutableDocument>;
    private readonly slots;
    private readonly chains;
    /** One `GET document` per key per session, plus `documentForPublish`; replaced by every write's returned document. */
    private readonly fetched;
    private readonly reviews;
    /** Bumped per key whenever the session takes a document as the latest, so a read can tell one landed meanwhile. */
    private readonly writes;
    /** The newest `documentForPublish` per key: an older one still in flight touches nothing. */
    private readonly reads;
    /**
     * Per document, the version of the last one that holds another editor's change, for a panel write's `basedOn` (#98):
     * the first load, a newer version found by `load`, a document taken from a 409, a summary taken without one, and the
     * version this session wrote on top of without having held it (`tookForeign`). This session's own writes never move
     * it. `load` can read an own write before its answer lands: `over` is what stood before a `load` recorded, and the
     * answer to an own write of that version, or an older one, puts it back (`adopt`). Bound: one per document, gone with it.
     */
    private readonly foreign;
    private readonly storageKey;
    /** `panelWriting`: whether a panel write to the document is on its way (panel-write.ts owns that). */
    constructor(client: ContentClient, events: SessionEvents, base: string, panelWriting?: (key: string) => boolean);
    /**
     * Reads the summaries after every write already queued for these documents. A write can still land during the read,
     * so a summary older than what the session holds changes only `access`. Once `signal` aborts, the load rejects with
     * its reason and takes nothing, even from an answer that arrives later.
     */
    load(keys: readonly string[], signal?: AbortSignal): Promise<void>;
    /**
     * The document's draft view, fetched once per session and replaced by whatever each write returns. A failed fetch
     * is not cached, so the next call retries.
     */
    document(key: string): Promise<WireDocument>;
    /**
     * A fresh read for the publish sheet, past the cache and after the document's queued writes. The document and
     * `published` it returns always come from one response: if a write lands during the read, it reads again, up
     * to `MAX_PUBLISH_READS` times, then rejects. The version it returns becomes the version of the document's open review,
     * if it has one, and refreshes the cached document. A rejection, or a newer read of the same document, does neither.
     */
    documentForPublish(key: string): Promise<DocumentForPublishResponse>;
    /**
     * Runs a lifecycle write (publish, discard, unpublish, restore a revision) or a panel write on the document's chain, after
     * every field write queued before it. `task` applies its own result before it returns, because the chain releases when
     * it settles: a field save queued behind it reads `version` the moment it does. A failure is the caller's; it does not
     * stall the chain.
     */
    run<Result>(key: string, task: () => Promise<Result>): Promise<Result>;
    /**
     * Marks a document as changed this session, for writes that are not field saves. `paths` may be empty: an unpublish
     * changes no path, and a restore may leave the draft as it was, but either still leaves something to publish.
     */
    touch(key: string, paths?: readonly string[]): void;
    /** Opens the document's review, replacing any earlier one. */
    startReview(key: string): Review;
    endReview(key: string, review: Review): void;
    /**
     * What a publish sends: the review's version, else the version this session knows. A publish from a sheet passes its
     * own review, because that sheet may have closed and another opened by the time the publish reaches the chain.
     */
    publishVersion(key: string, review?: Review | undefined): number | undefined;
    /**
     * The newest value the editor has committed for a path that is not yet in the stored document: queued, on the wire,
     * or failed. A widget starts from this, because the cached payload does not have it yet.
     */
    committedValue(key: string, path: string): {
        value: unknown;
    } | undefined;
    /**
     * The document's content was just replaced, at the paths `only` accepts, so its failed saves there are gone: nothing
     * to retry or resend. One already queued again (Retry, Keep mine) is no longer failed, and stays. Returns the ids of
     * the slots it cleared.
     */
    clearFailed(key: string, only?: (path: string) => boolean): string[];
    /**
     * Drops the values at the paths `only` accepts, because each path now names something else: a failed value, and a
     * save queued but not yet sent (one already on the wire went out before the change and is left alone).
     */
    dropSaves(key: string, only: (path: string) => boolean): string[];
    slot(key: string, path: string): SaveSlot;
    /**
     * A slot holding a conflict never sends from here: the new value is held in its place against the same document, the
     * hold's origin unchanged, and the conflict is raised again (see `holdConflict`).
     */
    save(key: string, path: string, value: unknown): Promise<void>;
    /**
     * Resends a failed value. A button still showing for a value since dropped (see `dropSaves`) does nothing, and so
     * does one for a value since held as a conflict: only Keep mine sends that.
     */
    retry(slot: SaveSlot): Promise<void>;
    /**
     * Holds `value` as a conflict with `current`, a document a catch-up took, without sending it, as a save answered with
     * a 409 is. Every hold raises the conflict, the same value again included: its toast may be gone, and only that toast
     * offers Keep mine.
     */
    holdConflict(key: string, path: string, value: unknown, current: WireDocument): void;
    private hold;
    /** A catch-up took `document` (a lifecycle or list write's 409) as the latest. */
    catchUp(document: WireDocument): void;
    /**
     * A lifecycle or list write's 409 came without `current`, which the server sends only to a caller `canEdit` allows.
     * Re-reads the document's summary and, when it says this caller may not edit, takes its version, lifecycle fields and
     * access, so the next write is sent on the server's version. Its cached draft goes when the version moved, as in
     * `load`. Called from the write's own task on the document's chain, so it never waits on `pending` (that would wait
     * on itself), and no write of this session lands during the read. Bound: one `GET documents` naming this one key per
     * call, no retry. A failed read, a summary that omits the key, or one that says the caller may edit changes nothing
     * and never throws: an editor is owed `current`, and its next try's 409 carries it. Returns whether it took the summary.
     */
    catchUpWithoutCurrent(key: string): Promise<boolean>;
    /**
     * Overwrite: adopt the server's version so the next write is accepted, then resend our value. The value is queued
     * before the document is taken, so the chrome sees this slot's save on its way and leaves a widget open on it
     * unmarked; the save itself reads the version only once the chain runs it, after the take.
     */
    keepMine(slot: SaveSlot): Promise<void>;
    /**
     * Accept the other edit. Returns the payload the session stands on now, so the caller can repaint the field from it:
     * the held document's when it is taken, else that of this session's own later write.
     */
    takeTheirs(slot: SaveSlot): unknown;
    /**
     * The slot's held document, if Keep mine or Take theirs must take it. A 409's `current` held by a field save is the
     * server's latest and is always taken, older or not: a document deleted and recreated starts again at version 1. A
     * hold made by a catch-up is a document the session already took, and the session's own writes since may have moved
     * past it, so it is taken only when newer: taking it again would send the next write on a version the server has left
     * behind.
     */
    private heldToTake;
    /**
     * The one step for every document the session takes from another editor (`catchUp`, `keepMine`, `takeTheirs`): adopt
     * it, re-point every conflict held for its key to it, then tell the chrome (`took`), which marks the widget open on
     * that key. A held 409's `current` newer than `document` is the server's later word, not yet taken: it stays.
     */
    private take;
    /** The one place a slot's conflict changes, so its origin never outlives it. */
    private setConflict;
    /** Publish or discard finished: the document is no longer this session's change. */
    settle(key: string, document: WireDocument | null): void;
    /** Takes a document the server returned as the latest: version, payload, lifecycle dates and the fetch cache. */
    adopt(document: WireDocument): void;
    /**
     * Takes the result of a write this session sent with `expected`. The server accepted that version, so nothing else
     * landed between it and the result: a review standing at `expected` moves forward with it. A write from any other
     * version leaves the review behind, and the publish then conflicts, because something unreviewed lies between them.
     */
    applyWrite(expected: number | undefined, document: WireDocument): void;
    private advanceReview;
    /**
     * As `applyWrite`, for a write sent with `expected`, a version newer than the session held (a panel's `basedOn`): the
     * answer holds another editor's change too, so it is taken as theirs is. Their last version is `expected`, not the
     * answer's: what lies between is this write alone.
     */
    applyForeignWrite(expected: number, document: WireDocument): void;
    /** The document as of `version` holds another editor's change, and the session stands on it, or past it, now. */
    tookForeign(key: string, version: number): void;
    /** The version of the last document taken from another editor (see `foreign`). */
    foreignVersion(key: string): number | undefined;
    /**
     * Whether a field save or a panel write of the document is queued or on the wire. Its document may not be `touched`
     * yet. Never true with nothing on the document's chain, so a loop of `pending` while it holds ends.
     */
    isSaving(key: string): boolean;
    /** Resolves once every write queued so far for the document has finished. */
    pending(key: string): Promise<void>;
    private noteWrite;
    private enqueue;
    private flush;
    private markTouched;
    private setState;
    private readTouched;
    private writeTouched;
}
export {};
//# sourceMappingURL=session.d.ts.map