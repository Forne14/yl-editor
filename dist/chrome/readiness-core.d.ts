import type { PublishCheckIssue } from "../http/wire-types.ts";
/** At most this many documents are asked about at once; the rest wait their turn. */
export declare const MAX_IN_FLIGHT = 4;
/**
 * One missing thing, as the host's rule worded it: the wire shape of `publish-check`. `field` may be absent: a server
 * from before it, or a refusal body without it, falls back to matching `path` (review round 4).
 */
export type Issue = Omit<PublishCheckIssue, "field"> & {
    field?: string;
};
export type Phase = "none" | "checking" | "ready" | "notReady" | "failed" | "stale";
export interface DocReadiness {
    phase: Phase;
    /** `queued` waits for one of MAX_IN_FLIGHT places; `running` has had its `ask` effect. Idle means neither. */
    request: "idle" | "queued" | "running";
    /** The newest ticket issued for this document. */
    ticket: number;
    /** The last answer's issues: shown in `notReady`, shown muted while `stale`, empty otherwise. */
    issues: Issue[];
}
/** One missing thing drawn on one page field (#102). */
export interface Mark {
    /** The field it is drawn on, as the page writes its path. A write clears the mark by this path (rule 8). */
    path: string;
    /** The path of the issue it came from, keyed where the item has a key: what a list write asks about (rule 9). */
    issue: string;
    /** The host's words, as sent. */
    message: string;
}
export interface ReadinessState {
    sheet: boolean;
    /** The chrome is in edit mode: Go to field exists only then (review round 2). */
    editing: boolean;
    docs: Record<string, DocReadiness>;
    /** The field markers, per document that has any (#102). Apart from `docs`: the sheet and its rows never touch them. */
    marks: Record<string, Mark[]>;
    /** Keys with a queued request, oldest first. */
    queue: string[];
    /** The highest ticket of a document that left `docs`: one that comes back starts above it, so a late answer can't match. */
    floor: number;
}
export type ReadinessEvent = 
/** The editor pressed Edit: the chrome dresses the page again. */
{
    type: "edit";
} | {
    type: "sheetOpened";
    keys: string[];
} | {
    type: "sheetClosed";
}
/** `result` null is a request that failed: the network, a 5xx. */
 | {
    type: "answered";
    key: string;
    ticket: number;
    result: {
        ready: true;
    } | {
        ready: false;
        issues: Issue[];
    } | null;
} | {
    type: "timedOut";
    key: string;
    ticket: number;
} | {
    type: "retry";
    key: string;
}
/** A publish answered 422 `rule: "publish"`: its issues replace whatever the row showed. */
 | {
    type: "refused";
    key: string;
    issues: Issue[];
}
/** A write of this session landed in the draft: a field save, or a list's move, add or remove. */
 | {
    type: "save";
    key: string;
} | {
    type: "catchUp";
    key: string;
}
/** `moved`: the refresh found a version other than the one the session held before it. */
 | {
    type: "refresh";
    key: string;
    moved: boolean;
}
/** The editor pressed Go to field on the field at `path`; `marks` is every field the document's issues reach now. */
 | {
    type: "goTo";
    key: string;
    path: string;
    marks: Mark[];
}
/** A field save or a panel's write landed. `paths`: each written path, in every form a field may write it. */
 | {
    type: "saved";
    key: string;
    paths: string[];
}
/** A write to the list at `path` landed: an item added, moved, removed, duplicated or put back. */
 | {
    type: "listWritten";
    key: string;
    path: string;
}
/** A Publish or Publish at landed, by any route. */
 | {
    type: "published";
    key: string;
}
/** The session took another editor's document. */
 | {
    type: "took";
    key: string;
} | {
    type: "editLost";
    key: string;
}
/** The document is gone: a Discard deleted it, or a refresh no longer finds it. */
 | {
    type: "gone";
    key: string;
}
/** A refresh read the document; `foreign`: it found another editor's version. */
 | {
    type: "refreshed";
    key: string;
    foreign: boolean;
} | {
    type: "discard";
    key: string;
} | {
    type: "restore";
    key: string;
}
/** The row's check ends: its publish access went (a refresh, a 403), or the row left the sheet. */
 | {
    type: "accessLost";
    key: string;
} | {
    type: "done";
} | {
    type: "destroy";
};
export type ReadinessEffect = {
    type: "ask";
    key: string;
    ticket: number;
} | {
    type: "abort";
    key: string;
    ticket: number;
} | {
    type: "announce";
    key: string;
    kind: "notReady";
    count: number;
} | {
    type: "announce";
    key: string;
    kind: "failed";
}
/** The document's marks changed: its dressed fields and the badge are drawn again. */
 | {
    type: "redraw";
    key: string;
} | {
    type: "focus";
    key: string;
    path: string;
};
export interface ReadinessStep {
    state: ReadinessState;
    effects: ReadinessEffect[];
}
/** The chrome mounts in edit mode, so a fresh core is editing. */
export declare const initialReadiness: () => ReadinessState;
/** Whether field path `path` is `root` or lies under it (`team` holds `team.0.name` and `team[_key=a].name`). */
export declare function within(path: string, root: string): boolean;
export declare function stepReadiness(previous: ReadinessState, event: ReadinessEvent): ReadinessStep;
/**
 * What a sheet row draws for a document: nothing, the checking line, the failed line with Retry, or the issue list
 * (muted while `stale`). A count is drawn only from a list that has issues (review round 3).
 */
export type RowView = {
    kind: "none";
} | {
    kind: "checking";
} | {
    kind: "failed";
} | {
    kind: "issues";
    stale: boolean;
    issues: Issue[];
};
export declare function rowView(doc: DocReadiness | undefined): RowView;
/** Documents with a running request: never more than MAX_IN_FLIGHT. */
export declare function inFlight(state: ReadinessState): number;
/** What Confirm does with the sheet's rows: wait for the unanswered ones, hold back the not ready, send the rest. */
export declare function confirmPlan(state: ReadinessState, keys: readonly string[]): {
    wait: string[];
    held: string[];
    go: string[];
};
//# sourceMappingURL=readiness-core.d.ts.map