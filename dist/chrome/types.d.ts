import type { EditFieldType } from "../editable.ts";
import type { DocumentForPublishResponse, DocumentSummary, ErrorCode, WireDocument, WireRevision } from "../http/wire-types.ts";
import type { Strings } from "./strings.ts";
export type { DocumentForPublishResponse, DocumentSummary, EditFieldType, ErrorCode, WireDocument, WireRevision };
/**
 * The chrome's view of one document: the summary, plus the draft payload once it has been fetched (`GET document`)
 * or a write has returned it.
 */
export interface DocumentState {
    key: string;
    type: string;
    version: number;
    isDraft: boolean;
    access: {
        edit: boolean;
        publish: boolean;
    };
    /** When the published version went live; null when nothing is published. */
    publishedAt: string | null;
    /** When a scheduled publish is due. Known once the document has been fetched or written; null otherwise. */
    scheduledAt: string | null;
    /** Present once the document body has been fetched or a write or conflict has handed it to us. */
    payload?: unknown;
    /** Whether this session has written to the document. */
    touched: boolean;
    /** Paths written this session. */
    touchedPaths: ReadonlySet<string>;
}
/**
 * What the chrome knows about one editable field, read from its `data-edit-*` attributes. `key` is the document key.
 */
export interface FieldInfo {
    key: string;
    path: string;
    type: EditFieldType;
    options?: string[];
    label?: string;
}
/**
 * What a background task shows while it runs: `running` (uploading or processing; `percent` 0..100 when known),
 * `failed` (failed or given up), with the message the field's toast shows and the action that recovers it (Retry,
 * Keep waiting), or `ready` once `done` has its value (the chrome still takes the value from `done`).
 */
export type BackgroundTaskState = {
    phase: "running";
    percent: number | null;
} | {
    phase: "failed";
    message: string;
    action?: {
        label: string;
        run(): void;
    };
} | {
    phase: "ready";
};
/**
 * Work a widget hands to the chrome when the editor leaves it before it is done, such as an upload (see
 * `WidgetContext.continueInBackground`). `done` resolves with the value to commit, or rejects once `abort()` stopped it.
 * `done` must be a native `Promise`: a task handed over with `done` already settled is then settled as part of the
 * hand-over (the widget leaving with it), which a thenable's extra turns can't promise. The exception: a sheet that
 * opens first (Done, Publish) settles the hand-over as not leaving, and the value waits as a ready entry it lists.
 */
export interface BackgroundTask<Value = unknown> {
    readonly done: Promise<Value>;
    /** Stops the work and writes nothing. Idempotent. */
    abort(): void;
    /** What the field shows. Without it the task counts as running until `done` settles. */
    readonly state?: BackgroundTaskState;
    /** Called once by the chrome; `listener` runs after every change of `state`. Returns a function that stops it. */
    subscribe?(listener: () => void): () => void;
}
/** What the chrome hands a widget when it opens: the field's element, its value, and the calls that finish the edit. */
export interface WidgetContext {
    /** The host element carrying `data-edit-field`. */
    element: HTMLElement;
    field: FieldInfo;
    /** The newest value the editor has committed for this path, else the stored value. */
    value: unknown;
    /**
     * True while `value` failed to save. Leaving the widget should then commit it, even unchanged, so reopening a field
     * and leaving it resends; Esc still cancels. Committing an unchanged value sends nothing otherwise.
     */
    readonly unsaved: boolean;
    /** Hand the new value to the field's save queue. Resolves once the widget may close. */
    commit(next: unknown): Promise<void>;
    /** Abandon the edit; the chrome restores the field and returns focus to it. */
    cancel(): void;
    /** Say something through the polite live region. */
    announce(message: string): void;
    /**
     * Leave, letting `task` finish without the widget: the chrome closes it as `commit` or `cancel` would, keeps the
     * task for this field (one per field: a different one aborts the old). When `done` resolves the value is held, never
     * saved by itself: the field shows it ready, and the editor's Save (or Done in the widget opened again) commits it
     * through the same path as `commit`. A ready task handed back here is leaving with it, which commits it.
     */
    continueInBackground(task: BackgroundTask): void;
    /** The field's task, running or ready, when the widget opens: show its state and take it over. */
    readonly background: BackgroundTask | undefined;
}
/** What a widget gives back from `mount`. The chrome calls `destroy` when the widget closes. */
export interface WidgetHandle {
    destroy(): void;
    focus?(): void;
    /** Commit whatever the widget holds now, as if the user had finished. Called before the chrome tears it down. */
    commit?(): void;
}
/**
 * An editor for one field type. Register yours under that type in `mountEditor({ widgets })`. It owns the DOM it adds
 * and puts it back in `destroy`.
 *
 * @see docs/chrome.md → Widgets
 */
export interface Widget {
    mount(ctx: WidgetContext): WidgetHandle;
}
/** The tone of a status message in the bar: `info`, `saving`, `saved` or `error`. */
export type StatusKind = "info" | "saving" | "saved" | "error";
/** Options of `EditorApi.writeField` and `writeFields`. */
export interface PanelWriteOptions {
    /**
     * The version the panel's values came from (`version` of what `document(key)` gave). If the page has taken another
     * editor's document since, the write is refused as a `conflict` and nothing is sent. Without it only the version the
     * page holds is checked, so text read before another editor's change can overwrite that change.
     */
    basedOn?: number;
}
/**
 * What the chrome lets a panel or the host do: read and write documents, publish, discard, unpublish, restore, refresh
 * and say something in the bar.
 */
export interface EditorApi {
    documents(): ReadonlyMap<string, DocumentState>;
    /**
     * A copy of the draft as the page holds it, after every write already queued for it. Its `version` is what `basedOn`
     * takes. Rejects with `not_found` for a document the page hasn't loaded.
     */
    document(key: string): Promise<WireDocument>;
    /**
     * Writes one field of a document the page has loaded into its draft, through the page's own save queue: it counts as
     * a change, the page shows it, and the bar says so. Resolves once it is stored and shown. Otherwise nothing was
     * written and it rejects, with a `ContentRequestError` or with what `fetch` threw; the panel keeps its text and saves
     * again if the editor asks. A list on the page, or a whole item of one, is refused (`bad_request`); a field inside an
     * item is fine. See docs/chrome.md.
     */
    writeField(key: string, path: string, value: unknown, options?: PanelWriteOptions): Promise<void>;
    /**
     * `writeField` for several paths in one step, all or nothing. A store without `writeFields` rejects with
     * `route_not_found`.
     */
    writeFields(key: string, entries: {
        path: string;
        value: unknown;
    }[], options?: PanelWriteOptions): Promise<void>;
    /**
     * Publishes now, or with `at` (an ISO datetime with offset) schedules the draft. Works whatever `scheduling` says.
     * Sends the version this session knows; rejects with a `conflict` if the document has moved on, and publishes nothing.
     */
    publish(key: string, options?: {
        at?: string;
    }): Promise<void>;
    discard(key: string): Promise<void>;
    /** Takes the document off the live site; its content stays as a draft. */
    unpublish(key: string): Promise<void>;
    /** Copies a revision's payload into the draft and repaints the page's fields from it. */
    restoreRevision(key: string, revisionId: number): Promise<void>;
    refresh(): Promise<void>;
    status(message: string, kind?: StatusKind): void;
}
/** A surface the host adds to the bar. It becomes a button that opens `mount`'s root in the shared sheet. */
export interface Panel {
    id: string;
    label: string;
    mount(root: HTMLElement, api: EditorApi): {
        destroy(): void;
    };
}
/** How the chrome adds to one keyed list (see docs/chrome.md, "Lists"). */
export interface ListOptions {
    /** The new item's starting value. The chrome adds a `_key` when it has none. Without it the list offers no Add. */
    newItem?: () => Record<string, unknown>;
    /** The field name, relative to the item, to open after Add or Duplicate. Default: the item's first field. */
    focusField?: string;
}
/**
 * Options of `mountEditor`. All are optional.
 *
 * @see docs/chrome.md → Options
 */
export interface EditorOptions {
    /** Where the content API lives. Default `/api/content`. */
    base?: string;
    /** Element scanned for `[data-edit-field]`. Default `document.body`. */
    root?: HTMLElement;
    widgets?: Partial<Record<EditFieldType, Widget>>;
    panels?: Panel[];
    /** Shown in the bar, e.g. "Editing as Maya (Editor)". */
    actorLabel?: string;
    strings?: Partial<Strings>;
    /**
     * Shows "Publish at" in the publish sheet. Default false, because a scheduled draft goes live only when the host runs
     * `publish-due`: turn it on only if something does, and read `failed` from its response. See docs/chrome.md.
     */
    scheduling?: boolean;
    /** Per keyed list, by its `data-edit-list` address (`"<docKey>:<path>"`). */
    lists?: Record<string, ListOptions>;
    /**
     * Media fields. `jobTimeoutMs`: how long after a `202` an upload's job is polled before giving up (default 600 000,
     * ten minutes); anything but a positive finite number is the default, with a warning.
     */
    media?: {
        jobTimeoutMs?: number;
    };
    /** Called when Done has finished: after the Finish editing sheet when uploads were still going. */
    onExit?: () => void;
}
/** What `mountEditor` returns: the `api`, a `ready` promise, and `destroy` to give the page back as found. */
export interface EditorHandle {
    api: EditorApi;
    /** Resolves once the first `GET documents` has settled and the highlights are attached. */
    ready: Promise<void>;
    destroy(): void;
}
//# sourceMappingURL=types.d.ts.map