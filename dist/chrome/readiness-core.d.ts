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
export interface ReadinessState {
    sheet: boolean;
    /** The chrome is in edit mode: Go to field exists only then (review round 2). */
    editing: boolean;
    docs: Record<string, DocReadiness>;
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
/** The editor pressed Go to field on the field at `path`. */
 | {
    type: "goTo";
    key: string;
    path: string;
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