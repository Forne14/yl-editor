type Segment = string | number | {
    key: string;
};
/** `parsePath` of path.ts without its zod, and without throwing: undefined for a path it refuses. */
export declare function segmentsOf(path: string): Segment[] | undefined;
/** Whether two paths are equal or one contains the other. */
export declare function overlaps(left: string, right: string): boolean;
/** Whether `outer` equals `inner` or contains it. */
export declare function covers(outer: string, inner: string): boolean;
/**
 * Whether a landed write to `written` surely replaced what is at `path`: a failed value there is dropped (5). Unlike
 * `overlaps`, an index and a key are not the same item here: when it isn't clear, the editor's text is kept.
 */
export declare function replaces(written: string, path: string): boolean;
/** Whether writing `path` replaces the list at `list`: it equals it, contains it, or is one whole item of it (7). */
export declare function writesList(path: string, list: string): boolean;
/** The path of the item of `list` that `path` sits in, as `path` writes it; undefined when it sits in none. */
export declare function itemPathIn(path: string, list: string): string | undefined;
/** A call's arguments, checked and copied. */
export interface PanelCall {
    key: string;
    entries: readonly {
        path: string;
        value: unknown;
    }[];
    basedOn?: number;
}
export type Refusal = {
    code: "bad_request" | "not_found" | "conflict";
    message: string;
};
/** Reads a call's arguments as the panel gave them (9): the call, its values copied, or why it is a bad one. */
export declare function readCall(method: string, key: unknown, entries: unknown, options: unknown): {
    call: PanelCall;
} | {
    refusal: Refusal;
};
/** Whose document the answer is: the session's own next version, or one that holds another editor's change too (6). */
export type AnswerAs = "own" | "foreign";
export interface QueuedCall {
    readonly id: number;
    readonly key: string;
    readonly paths: readonly string[];
    readonly basedOn?: number;
    /** Set once its request is on the wire. */
    readonly sent?: {
        readonly as: AnswerAs;
    };
}
export interface PanelState {
    /** The calls on a chain, in call order. */
    readonly calls: readonly QueuedCall[];
    readonly nextId: number;
    readonly destroyed: boolean;
}
export declare const initialPanel: PanelState;
interface Address {
    key: string;
    path: string;
}
/** What the page holds at the call, read by the shell. */
export interface PageFacts {
    /** The session has the document. */
    loaded: boolean;
    /** The paths of the document's lists on the page. */
    lists: readonly string[];
    /** The field whose widget is open. */
    open?: Address;
    /** The field whose widget is still reading its value. */
    opening?: Address;
}
export type PanelEvent = 
/** A panel called: `join` follows once the open widget it overlaps has committed. */
{
    type: "call";
    key: string;
    paths: readonly string[];
    page: PageFacts;
} | {
    type: "join";
    key: string;
    paths: readonly string[];
    basedOn?: number;
}
/** The call's turn on the chain; `document` is what the session holds, undefined when it has gone. */
 | {
    type: "turn";
    id: number;
    document: {
        version: number;
        foreign: number | undefined;
    } | undefined;
} | {
    type: "landed";
    id: number;
} | {
    type: "failed";
    id: number;
    conflict: boolean;
} | {
    type: "destroy";
};
export type PanelEffect = 
/** The promise rejects with this. `warn`: the developer hears why in the console (7). */
{
    kind: "reject";
    refusal: Refusal;
    warn: boolean;
} | {
    kind: "commitOpen";
} | {
    kind: "giveUpOpening";
} | {
    kind: "join";
} | {
    kind: "saving";
} | {
    kind: "enqueue";
    id: number;
} | {
    kind: "send";
    expected: number;
    as: AnswerAs;
} | {
    kind: "take";
    as: AnswerAs;
} | {
    kind: "count";
} | {
    kind: "dropFailed";
} | {
    kind: "listsLanded";
} | {
    kind: "askAgain";
}
/** `document`: every field and list of the document, as after a catch-up; `paths`: the overlapping fields. */
 | {
    kind: "repaint";
    what: "document" | "paths";
}
/** The page shows the document the session already holds: a conflict told without a request. */
 | {
    kind: "showHeld";
} | {
    kind: "dataOrder";
} | {
    kind: "saved";
} | {
    kind: "forgetUndo";
} | {
    kind: "toast";
    what: "failed" | "conflict";
}
/** Whatever waited on the document is checked again. */
 | {
    kind: "recheck";
};
export interface PanelStep {
    state: PanelState;
    effects: PanelEffect[];
}
/** Whether a panel write to `key` is on its way: with `path`, one that overlaps it. */
export declare function holds(state: PanelState, key: string, path?: string): boolean;
export declare function panelStep(state: PanelState, event: PanelEvent): PanelStep;
export {};
//# sourceMappingURL=panel-write-core.d.ts.map